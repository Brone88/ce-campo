/**
 * A gestore who said «sì» and has to name the field may type the name instead of tapping a button (WhatsApp and
 * Telegram). Resolved here, deterministically, BEFORE the chat agent sees the message.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { domainCommands, type Actor, type NeedsField } from "../../domain/commands";
import { peekScope } from "../../agent/state";
import { checkPoolOf, norm, resolveNamedField } from "./telnyx-tools";

export type TypedFieldResult =
  | { kind: "none" }
  | { kind: "answered"; booked?: { bookingId: string } }
  | { kind: "stale"; needsField?: NeedsField }
  | { kind: "reask"; needsField: NeedsField };

const FILLER = new Set(["il", "lo", "la", "quello", "quella", "grazie", "per", "favore", "prego", "ok", "allora", "e"]);

/** The typed text without the politeness around the name: «il campo 1», «campo 1 grazie» -> «campo 1». */
const stripFiller = (text: string) =>
  norm(text)
    .split(" ")
    .filter((w) => w && !FILLER.has(w))
    .join(" ");

/** Parole di un comando o di una frase (non di un nome di campo): «sposta la prenotazione sul campo 2», «annulla quella delle 18». */
const COMMAND_STEM = /^(sposta|spost|annull|cancell|elimin|avvis|comunic|cambia|modific|prenotaz|giocator|orari|ore$|alle$|delle$|dalle$|domani|oggi|invece|pero|però|ma$|non$|no$|scusa)/;

/**
 * Il testo è «solo» il nome di un campo (o il suo numero), con al più dei convenevoli: breve, senza punteggiatura di frase e
 * senza parole di comando o di orario. Una frase come «sposta la prenotazione sul campo 2» o «annulla quella delle 18» non è mai
 * una risposta alla domanda sul campo: passa all'agente. `names` = i nomi dei campi della verifica: le loro parole non sono mai
 * parole di comando («Campo delle Rose») e fissano il tetto di lunghezza (il più lungo, più i convenevoli).
 */
export function looksLikeFieldReply(text: string, names: string[] = []): boolean {
  const raw = text.trim();
  if (!raw) return false;
  const nameWords = new Set(names.flatMap((n) => norm(n).split(" ")).filter(Boolean));
  const longest = names.reduce((m, n) => Math.max(m, n.trim().length), 0);
  const longestWords = names.reduce((m, n) => Math.max(m, norm(n).split(" ").filter(Boolean).length), 0);
  if (raw.length > Math.max(40, longest + 24) || /[?;:]/.test(raw.replace(/[.!]+$/, ""))) return false;
  const words = stripFiller(raw).split(" ").filter(Boolean);
  if (words.length === 0 || words.length > Math.max(4, longestWords)) return false;
  return !words.some((w) => COMMAND_STEM.test(w) && !nameWords.has(w));
}

export async function answerTypedField(
  userId: string,
  text: string,
  actor: Actor,
  key: string,
  conv: { channel: "telegram" | "whatsapp"; externalKey: string },
): Promise<TypedFieldResult> {
  const mine = await db.select({ id: schema.structures.id, name: schema.structures.name }).from(schema.structures).where(eq(schema.structures.managerUserId, userId));
  if (mine.length === 0) return { kind: "none" };
  const checks = await db
    .select({ id: schema.availabilityChecks.id, structureId: schema.availabilityChecks.structureId })
    .from(schema.availabilityChecks)
    .where(
      and(
        inArray(schema.availabilityChecks.structureId, mine.map((s) => s.id)),
        eq(schema.availabilityChecks.status, "CHECKING"),
        isNotNull(schema.availabilityChecks.yesAt),
      ),
    );
  const open: NonNullable<Awaited<ReturnType<typeof checkPoolOf>>>[] = [];
  for (const c of checks) {
    const o = await checkPoolOf(c.id);
    if (o && o.pool.length > 0) open.push(o);
  }
  if (open.length === 0) return { kind: "none" };

  const needsFieldOf = (o: (typeof open)[number]): NeedsField => ({
    checkId: o.check.id,
    structureName: mine.find((s) => s.id === o.check.structureId)?.name ?? "",
    footballType: o.check.footballType,
    startAt: o.check.startAt.toISOString(),
    endAt: o.check.endAt.toISOString(),
    choices: o.pool.map((p) => ({ ord: p.ord, fieldId: p.fieldId, name: p.name })),
  });

  const spoken = stripFiller(text);
  if (!spoken || !looksLikeFieldReply(text, open.flatMap((o) => o.pool.map((p) => p.name)))) return { kind: "none" };
  // a bare number or letter is a pick from the agent's numbered options, unless it is the whole name of a field
  const bare = /^\d{1,2}$/.test(spoken) || /^[a-z]$/.test(spoken);
  if (bare) {
    const last = (await peekScope(conv.channel, conv.externalKey, userId))?.last;
    // le azioni silenziose (sì/no a un avviso) non sono opzioni numerate: non fanno di «2» una scelta dell'agente
    if (last?.options.some((o) => !o.silent)) return { kind: "none" };
  }

  const resolved: Array<{ o: (typeof open)[number]; hit?: { fieldId: string }; named: number; outsider: boolean }> = [];
  for (const o of open) {
    const r = await resolveNamedField(o.check.structureId, o.pool, spoken);
    // a bare token only counts as the field's full name
    const full = !bare || r.named.some((n) => norm(n.name) === spoken);
    resolved.push({ o, hit: full ? r.hit : undefined, named: full ? r.named.length : 0, outsider: full && r.outsider });
  }
  const typedSomeField = resolved.some((r) => r.named > 0);
  if (!typedSomeField) return { kind: "none" }; // not a field name: «no scusa è occupato», «ok grazie», an emoji…
  const hits = resolved.filter((r) => r.hit);
  if (open.length === 1) {
    // several fields match, or a real field nobody wants: the choices again
    if (hits.length !== 1) return { kind: "reask", needsField: needsFieldOf(open[0]!) };
  } else if (hits.length !== 1) {
    return { kind: "none" }; // several checks wait: the chat agent knows how to ask which one
  }
  const o = hits[0]!.o;
  const fieldId = hits[0]!.hit!.fieldId;
  const res = await domainCommands.answerCheck({ checkId: o.check.id, answer: "yes", fieldId, actor, idempotencyKey: key });
  if (res.status === "applied" || res.status === "duplicate") return res.needsField ? { kind: "reask", needsField: res.needsField } : { kind: "answered", ...(res.booked ? { booked: res.booked } : {}) };
  return { kind: "stale", needsField: res.needsField?.choices.length ? res.needsField : undefined };
}
