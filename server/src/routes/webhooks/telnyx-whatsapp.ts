/**
 * POST /webhooks/telnyx-whatsapp. Firma Ed25519 sul body grezzo (401 se non valida), dedupe nel DB,
 * solo eventi `whatsapp.messages` (gli altri feed generano doppie risposte). Codici di linking
 * intercettati prima dell'agente; bottoni interattivi -> comandi di dominio; testo -> onInboundText.
 */
import express, { Router } from "express";
import { eq } from "drizzle-orm";
import { brand } from "../../config/env";
import { db, schema } from "../../db/client";
import { claimEvent, claimUnlinkedReply } from "../../channels/events";
import { onInboundText } from "../../channels/inbound";
import { completeWhatsAppLink, findUserByWhatsApp, normalizeWhatsAppCode, pendingWhatsAppCodeOwner } from "../../channels/linking";
import { touchWaInbound } from "../../channels/wa-window";
import { inConversation, inShortOperation } from "../../channels/ops";
import { countSessionMessage } from "../../agent/sessions";
import { normalizePhone } from "../../channels/phone";
import { deliverBookedReply } from "../../channels/booking-notice";
import { checkFieldChoice, checkFieldChoiceRows, ASK_CANCEL_REASON, CONFIRM_BY_REPLY, conflictConfirmText, conflictReportReply, WHAT_CHANGED } from "../../channels/templates";
import { resolveGestoreConfirmTap, resolveGestoreMoveTap, resolveGestoreOtherTap, resolvePlayerTap, STALE_TAP_TEXT } from "../../channels/template-taps";
import { verifyTelnyxRequest } from "../../channels/telnyx-signature";
import { answerTypedField } from "./field-reply";
import { maintenanceCopy, planCopy } from "../../agent/copy";
import { planBlockText, whatsappExcluded } from "../../domain/plans";
import { domainCommands, type Actor, type NeedsField } from "../../domain/commands";
import { isMaintenance } from "../../domain/maintenance";
import { recordWhatsAppInbound, sendWhatsAppButtons, sendWhatsAppList, sendWhatsAppText, whatsappFromNumber } from "../../metering/providers/telnyx";

export const telnyxWhatsappRouter: Router = Router();

type WaMessage = {
  id?: string;
  foreign_id?: string;
  from?: string;
  /** Secondi unix (Meta) o ISO, se il payload li porta. */
  timestamp?: string | number;
  type?: string;
  text?: string | { body?: string };
  interactive?: { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string } };
  button?: { payload?: string; text?: string };
};

const textOf = (m: WaMessage): string | null => {
  const v = m.text;
  if (typeof v === "string") return v.trim();
  if (typeof v?.body === "string") return v.body.trim();
  return null;
};
const buttonIdOf = (m: WaMessage): string | null =>
  m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id ?? m.button?.payload ?? null;

/** Istante del messaggio: il `timestamp` del payload (mai nel futuro), altrimenti ora. */
let warnedNoTimestamp = false;
function inboundAt(m: WaMessage): Date {
  const now = Date.now();
  const raw = m.timestamp;
  const ms = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) * 1000 : typeof raw === "string" ? Date.parse(raw) : NaN;
  if (!(Number.isFinite(ms) && ms > 0) && !warnedNoTimestamp) {
    // una volta per processo, solo i nomi dei campi (mai il contenuto): serve a verificare il campo vero di Telnyx
    warnedNoTimestamp = true;
    console.warn(`[whatsapp] message without a usable timestamp, payload keys: ${Object.keys(m).join(",")}`);
  }
  return new Date(Number.isFinite(ms) && ms > 0 ? Math.min(ms, now) : now);
}

/** Un messaggio ricevuto apre la finestra di 24h di Meta (D36). Un errore qui non ferma mai la gestione del messaggio. */
async function touchWindow(from: string, m: WaMessage): Promise<void> {
  try {
    await touchWaInbound(db, from, inboundAt(m));
  } catch (e) {
    console.error("[whatsapp] last_inbound_at not updated:", (e as Error).message);
  }
}

const LINK_REPLY: Record<string, () => string> = {
  ok: () => `Account WhatsApp collegato correttamente! Ora puoi usare ${brand.serviceName} da questa chat.`,
  already_linked: () => "Questo numero WhatsApp è già collegato a un altro account.",
  user_already_linked: () => "Il tuo account ha già un altro numero WhatsApp collegato.",
  invalid: () => `Codice non valido o scaduto. Generane uno nuovo dalla webapp ${brand.serviceName}.`,
};

// Evita elaborazioni AI sovrapposte dello stesso mittente (solo ordinamento: il dedupe e' nel DB).
const tails = new Map<string, Promise<unknown>>();
function enqueue(sender: string, task: () => Promise<void>) {
  const current = (tails.get(sender) ?? Promise.resolve()).catch(() => undefined).then(task);
  tails.set(sender, current);
  void current
    .catch((e) => console.error("[whatsapp] processing failed:", (e as Error).message))
    .finally(() => {
      if (tails.get(sender) === current) tails.delete(sender);
    });
}

async function roleOf(userId: string): Promise<"player" | "gestore"> {
  const [u] = await db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return u?.role === "gestore" ? "gestore" : "player";
}

const CONFLICT: Record<string, "already_busy" | "closure" | "other"> = { a: "already_busy", c: "closure", o: "other" };

/** Righe massime di una lista WhatsApp. */
const LIST_MAX_ROWS = 10;

/**
 * «Quale campo è libero?» dopo il sì del gestore: bottoni fino a 3 campi, lista fino a 10, oltre una domanda aperta
 * (testo di sessione, siamo dentro le 24 ore) a cui il gestore risponde scrivendo il nome.
 */
async function sendFieldChoice(to: string, nf: NeedsField): Promise<void> {
  const { text, buttons } = checkFieldChoice(nf);
  if (buttons.length <= 3) await sendWhatsAppButtons(to, text, buttons);
  else if (buttons.length <= LIST_MAX_ROWS) await sendWhatsAppList(to, text, "Scegli il campo", checkFieldChoiceRows(nf));
  else await sendWhatsAppText(to, `${text}\nScrivi il nome del campo: ${nf.choices.map((c) => c.name).join(", ")}`);
}

/**
 * The reply to a «sì» that booked the slot is the booking notice itself, without buttons (the gestore just
 * wrote, so the session window is open). Plain «Risposta registrata.» when there is no booking.
 */
async function sendRecorded(to: string, userId: string, booked?: { bookingId: string }): Promise<void> {
  // a reply that cannot be delivered queues the regular notice instead (the gestore must learn of the booking)
  if (booked && (await deliverBookedReply(booked.bookingId, (n) => sendWhatsAppText(to, n.text)))) {
    // la risposta è l'avviso della prenotazione: la chat lo registra, un «annullala» che segue sa di quale si parla
    const { recordNotice } = await import("../../agent");
    await recordNotice({ userId, role: "gestore", kind: "booking.notice", payload: { bookingId: booked.bookingId }, bookingId: booked.bookingId, deliveredOn: { channel: "whatsapp", externalKey: to } });
    return;
  }
  await sendWhatsAppText(to, "Risposta registrata.").catch((e) => {
    if (!booked) throw e;
  });
}

/** Nome del campo scritto a mano: risolto qui, prima dell'agente. True se il messaggio è stato gestito. */
async function handleTypedField(from: string, userId: string, messageId: string, text: string): Promise<boolean> {
  const actor: Actor = { userId, role: "gestore", channel: "whatsapp" };
  const r = await answerTypedField(userId, text, actor, `wa:txt:${messageId}`, { channel: "whatsapp", externalKey: from });
  if (r.kind === "none") return false;
  if (r.kind === "answered") await sendRecorded(from, userId, r.booked);
  else if (r.kind === "reask") await sendFieldChoice(from, r.needsField);
  else if (r.needsField) {
    await sendWhatsAppText(from, "Quel campo non è più disponibile.");
    await sendFieldChoice(from, r.needsField);
  } else await sendWhatsAppText(from, "Verifica non più attiva.");
  return true;
}

/**
 * Bottone di un template del giocatore (`pop:`, `pcf:`, `pex:`, `prt:`, `pmv:`): riparte la conversazione con l'agente, che esegue il
 * comando (dove c'è) o risponde. True se il payload era uno di questi.
 */
/** Payload dei template del giocatore: se non si risolvono (ruolo sbagliato, id malformato) la risposta è «non più attiva». */
const PLAYER_TAP_PAYLOAD = /^p(op|cf|ex|rt|mv):/;

async function handlePlayerTap(buttonId: string, from: string, userId: string, messageId: string, role: "player" | "gestore"): Promise<boolean> {
  try {
    const r = role === "player" ? await resolvePlayerTap(buttonId, userId, messageId) : null;
    if (!r && !PLAYER_TAP_PAYLOAD.test(buttonId)) return false;
    if (!r || r.kind === "stale") {
      await countSessionMessage("in");
      await sendWhatsAppText(from, STALE_TAP_TEXT);
      await countSessionMessage("out");
      return true;
    }
    const reply = await onInboundText({ channel: "whatsapp", user: { id: userId, role: "player" }, externalKey: from, text: r.tap.label, tap: r.tap });
    const out = reply && "text" in reply ? reply.text : null;
    if (out?.trim()) await sendWhatsAppText(from, out.trim());
  } catch (e) {
    console.error("[whatsapp] player tap failed:", (e as Error).message);
    await sendWhatsAppText(from, "Si è verificato un problema. Riprova tra poco.").catch(() => undefined);
  }
  return true;
}

/**
 * `gmv:` (gestore, richiesta di spostamento del giocatore): il tocco è la conferma, lo esegue l'agente come comando (stesso permesso sulla
 * struttura di `cfr:`). I messaggi li conta il turno dell'agente come per i tocchi del giocatore, quindi fuori da `handleButton`.
 * True se il payload era un `gmv:`.
 */
async function handleGestoreMoveTap(buttonId: string, from: string, userId: string, messageId: string, role: "player" | "gestore"): Promise<boolean> {
  if (!buttonId.startsWith("gmv:")) return false;
  try {
    const r = await resolveGestoreMoveTap(buttonId, userId, role, "whatsapp", messageId);
    if (!r || r.kind === "stale") {
      await countSessionMessage("in");
      await sendWhatsAppText(from, STALE_TAP_TEXT);
      await countSessionMessage("out");
      return true;
    }
    const reply = await onInboundText({ channel: "whatsapp", user: { id: userId, role: "gestore" }, externalKey: from, text: r.tap.label, tap: r.tap });
    const out = reply && "text" in reply ? reply.text : null;
    if (out?.trim()) await sendWhatsAppText(from, out.trim());
  } catch (e) {
    console.error("[whatsapp] gestore move tap failed:", (e as Error).message);
    await sendWhatsAppText(from, "Si è verificato un problema. Riprova tra poco.").catch(() => undefined);
  }
  return true;
}

async function handleButton(buttonId: string, from: string, userId: string, messageId: string): Promise<void> {
  const actor: Actor = { userId, role: await roleOf(userId), channel: "whatsapp" };
  const key = `wa:btn:${messageId}`;
  let m: RegExpExecArray | null;
  try {
    if ((m = /^chk:([0-9a-f-]{36}):([yn])$/.exec(buttonId))) {
      const res = await domainCommands.answerCheck({ checkId: m[1]!, answer: m[2] === "y" ? "yes" : "no", actor, idempotencyKey: key });
      if (res.needsField && res.status !== "stale" && res.status !== "rejected") await sendFieldChoice(from, res.needsField);
      else if (res.status === "stale" || res.status === "rejected") await sendWhatsAppText(from, "Verifica non più attiva.");
      else await sendRecorded(from, userId, res.booked);
    } else if ((m = /^chf:([0-9a-f-]{36}):(\d{1,2})$/.exec(buttonId))) {
      const res = await domainCommands.answerCheck({ checkId: m[1]!, answer: "yes", fieldOrd: Number(m[2]), actor, idempotencyKey: key });
      if (res.needsField && res.status === "stale") {
        await sendWhatsAppText(from, "Quel campo non è più disponibile.");
        await sendFieldChoice(from, res.needsField);
      } else if (res.needsField && res.status === "duplicate") await sendFieldChoice(from, res.needsField);
      else if (res.status === "stale" || res.status === "rejected") await sendWhatsAppText(from, "Verifica non più attiva.");
      else await sendRecorded(from, userId, res.booked);
    } else if ((m = /^cfl:([0-9a-f-]{36})$/.exec(buttonId))) {
      // niente bottoni dei motivi: si scrive all'agente, che sa di quale prenotazione si parla (`lastNotice`)
      const r = await resolveGestoreConfirmTap(m[1]!, userId, actor.role === "gestore" ? "gestore" : "player", "whatsapp");
      if (r.kind === "confirm") {
        const { recordGestoreVariationPrompt } = await import("../../agent");
        await recordGestoreVariationPrompt(userId, "whatsapp", from, { bookingId: m[1]!, code: r.code });
        await sendWhatsAppText(from, WHAT_CHANGED);
      } else await sendWhatsAppText(from, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    } else if ((m = /^cfr:([0-9a-f-]{36}):o$/.exec(buttonId))) {
      // «Altro»: niente segnalazione senza motivo. Domanda fissa al gestore e nota per il modello: il suo prossimo messaggio la trova
      const r = await resolveGestoreOtherTap(m[1]!, userId, actor.role === "gestore" ? "gestore" : "player", "whatsapp");
      if (r.kind === "ask") {
        const { recordGestoreNote } = await import("../../agent");
        await recordGestoreNote(userId, "whatsapp", from, r.note);
        await sendWhatsAppText(from, ASK_CANCEL_REASON);
      } else await sendWhatsAppText(from, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    } else if ((m = /^cfr:([0-9a-f-]{36}):([ac])$/.exec(buttonId))) {
      // il tocco non annulla (irreversibile): conferma con un «sì» scritto
      const reason = CONFLICT[m[2]!]!;
      const r = await resolveGestoreConfirmTap(m[1]!, userId, actor.role === "gestore" ? "gestore" : "player", "whatsapp");
      if (r.kind === "confirm") {
        const { armGestoreConflictConfirmation } = await import("../../agent");
        await armGestoreConflictConfirmation(userId, "whatsapp", from, { bookingId: m[1]!, code: r.code, reason });
        await sendWhatsAppText(from, `${conflictConfirmText(r.code, { reason })}. ${CONFIRM_BY_REPLY}`);
      } else await sendWhatsAppText(from, conflictReportReply({ status: r.kind === "duplicate" ? "duplicate" : "rejected", reason: "booking_not_active" }));
    }
  } catch (e) {
    console.error("[whatsapp] button failed:", (e as Error).message);
    await sendWhatsAppText(from, "Si è verificato un problema. Riprova tra poco.").catch(() => undefined);
  }
}

async function processMessage(message: WaMessage): Promise<void> {
  const from = normalizePhone(message.from);
  if (!from) return;
  if (from === normalizePhone(whatsappFromNumber())) return; // echo dal nostro numero
  const messageId = (message.id ?? message.foreign_id)!;
  const text = textOf(message);
  const buttonId = buttonIdOf(message);

  // Codice di linking: intercettato prima dell'agente, mai nei log.
  if (text && normalizeWhatsAppCode(text)) {
    await inShortOperation({ type: "linking", channel: "whatsapp" }, async () => {
      await recordWhatsAppInbound(messageId, "session");
      // piano senza WhatsApp (Trello #115): il numero non si collega
      const owner = await pendingWhatsAppCodeOwner(text);
      if (owner && (await whatsappExcluded(owner))) {
        if (await claimUnlinkedReply(from, "code")) await sendWhatsAppText(from, planCopy().waLinkExcluded);
        return { ok: false as const, reason: "invalid" as const };
      }
      const r = await completeWhatsAppLink(text, from);
      // il collegamento riuscito si conferma sempre; gli altri esiti solo entro il limite per mittente (Trello #155)
      if ((r.ok && !r.idempotent) || (await claimUnlinkedReply(from, "code"))) await sendWhatsAppText(from, (LINK_REPLY[r.ok ? "ok" : r.reason === "invalid_or_expired" ? "invalid" : r.reason] ?? LINK_REPLY.invalid!)());
      return r;
    }, (r) => r.ok);
    // il codice e' un messaggio ricevuto: a collegamento riuscito il link esiste e la finestra si apre
    await touchWindow(from, message);
    return;
  }

  const userId = await findUserByWhatsApp(from);
  if (userId) await touchWindow(from, message);
  if (!userId) {
    if (text || buttonId) {
      // mittente sconosciuto = giocatore (Trello #130): in manutenzione del giocatore il testo fisso al posto dell'invito a collegarsi
      const maintenance = isMaintenance("player");
      if (!(await claimUnlinkedReply(from, maintenance ? "maintenance" : "greeting"))) return;
      if (maintenance) {
        await sendWhatsAppText(from, maintenanceCopy().chat.player);
        return;
      }
      await sendWhatsAppText(
        from,
        `Ciao! Per utilizzare ${brand.serviceName} tramite WhatsApp, accedi alla webapp e collega il tuo account inviando qui il codice generato.`,
      );
    }
    return;
  }
  const role = await roleOf(userId);
  await inConversation({ userId, actorRole: role, channel: "whatsapp", externalKey: from, text: text ?? undefined }, async () => {
    await recordWhatsAppInbound(messageId, buttonId ? "button" : "session");
    // manutenzione del ruolo (Trello #130): prima di tocchi, campo scritto e agente, testo fisso
    if (isMaintenance(role)) {
      if (text || buttonId) await sendWhatsAppText(from, maintenanceCopy().chat[role]);
      return;
    }
    // piano senza WhatsApp o servizio sospeso (Trello #115): testo fisso, senza agente, tocchi compresi
    const planBlock = await planBlockText(userId, role);
    if (planBlock) {
      if (text || buttonId) await sendWhatsAppText(from, planBlock);
      return;
    }
    if (buttonId) {
      if ((role === "player" || PLAYER_TAP_PAYLOAD.test(buttonId)) && (await handlePlayerTap(buttonId, from, userId, messageId, role))) return;
      if (await handleGestoreMoveTap(buttonId, from, userId, messageId, role)) return;
      await countSessionMessage("in");
      await handleButton(buttonId, from, userId, messageId);
      return countSessionMessage("out");
    }
    if (!text) return;
    if (role === "gestore" && (await handleTypedField(from, userId, messageId, text))) {
      await countSessionMessage("in");
      return countSessionMessage("out");
    }
    const reply = await onInboundText({ channel: "whatsapp", user: { id: userId, role }, externalKey: from, text });
    const out = reply && "text" in reply ? reply.text : null;
    if (out?.trim()) await sendWhatsAppText(from, out.trim());
  });
}

telnyxWhatsappRouter.post("/", express.raw({ type: "application/json" }), (req, res) => {
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(500);
  if (!verifyTelnyxRequest(req)) return res.sendStatus(401);

  let event: { data?: { event_type?: string; id?: string; payload?: { messages?: WaMessage[] } } };
  try {
    event = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  if (event.data?.event_type !== "whatsapp.messages") return res.sendStatus(200);
  const messages = event.data.payload?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return res.sendStatus(200);
  res.sendStatus(200);

  for (const message of messages) {
    const id = message.id ?? message.foreign_id;
    const sender = normalizePhone(message.from);
    if (!id || !sender) continue;
    enqueue(sender, async () => {
      if (!(await claimEvent("telnyx-whatsapp", id, message.type))) return;
      await processMessage(message);
    });
  }
});
