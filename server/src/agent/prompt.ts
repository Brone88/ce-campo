/** Istruzioni di sistema del turno: ruolo, data/ora, contesto utente e conferme appena date. */
import { getActiveSearch, getRecentNoAvailability, verificationMissing } from "../domain";
import { systemPrompt } from "./copy";
import { publicDraft } from "./draft";
import { calendarHint, euro, nowLabel, slotLabel } from "./format";
import { gestoreFields, pendingChecks, playerContext } from "./queries";
import type { TurnCtx } from "./turn";

async function playerBlock(t: TurnCtx): Promise<string> {
  const { user, prefs } = await playerContext(t.user.id);
  const missing = await verificationMissing(t.user.id);
  const canBook = Array.isArray(missing) && missing.length === 0;
  const lines = [`Utente: ${user?.name ?? t.user.name}. Può prenotare: ${canBook ? "sì" : `no (mancano: ${Array.isArray(missing) ? missing.join(", ") : "?"})`}.`];
  if (prefs) {
    lines.push(
      `Preferenze: sport ${prefs.footballType ? `calcio a ${prefs.footballType}` : "non impostato"}, raggio ${prefs.radiusKm} km, ambiente ${prefs.environment ?? "qualsiasi"}, budget ${prefs.maxPriceCents != null ? `max ${euro(prefs.maxPriceCents)}` : "nessun limite"}, prenotazione ${prefs.automaticBookingDefault ? "automatica" : "manuale"}, posizione ${prefs.homeLat != null ? (prefs.homeLabel ?? "impostata") : "non impostata"}, ${prefs.orderedStructureIds.length} strutture in ordine di preferenza, ${prefs.excludedStructureIds.length} escluse.`,
    );
  } else {
    lines.push("Preferenze: nessuna ancora impostata.");
  }
  const active = await getActiveSearch(t.user.id);
  if (active) {
    lines.push(`Ricerca attiva: ${slotLabel(active.startAt, active.endAt)}, modalità ${active.mode}, stato ${active.status}, ${active.options.length} strutture.`);
  } else {
    lines.push("Nessuna ricerca attiva.");
    const last = await getRecentNoAvailability(t.user.id);
    if (last) {
      lines.push(`L'ultima ricerca (${slotLabel(last.startAt, last.endAt)}, ${last.footballType ? `calcio a ${last.footballType}, ` : ""}strutture: ${last.structures.join(", ") || "nessuna"}) si è chiusa senza disponibilità; se il giocatore vuole riprovare, proponi un altro orario con le stesse strutture.`);
    }
  }
  const s = t.conv.scope;
  if (s.draft) lines.push(`Bozza di ricerca: ${JSON.stringify(publicDraft(s.draft))}.`);
  if (s.draft?.alternatives === "asked") lines.push("Hai appena chiesto «Vuoi valutare anche queste alternative?»: il messaggio attuale può essere la risposta (sì → draft_search alternatives «all»; no → «none»; un elenco → structures), poi preview_search.");
  if (s.recap) lines.push("Conferma già mostrata e in attesa della risposta del giocatore.");
  return lines.join("\n");
}

async function gestoreBlock(t: TurnCtx): Promise<string> {
  const fs = await gestoreFields(t.user.structureIds);
  const checks = await pendingChecks(t.user.structureIds);
  const lines = [t.user.name ? `Gestore: ${t.user.name}.` : "Gestore: il nome non è stato dato (non inventarne uno).", "Campi (usa questi identificativi negli strumenti):"];
  for (const f of fs) lines.push(`- ${f.structureName} / ${f.name} (calcio a ${f.footballType}, ${f.environment}) id=${f.id}`);
  lines.push(checks.length ? `Verifiche in attesa: ${checks.length}.` : "Nessuna verifica in attesa.");
  const proposals = Object.values(t.conv.scope.proposals);
  if (proposals.length) lines.push(`Proposte in attesa di conferma: ${proposals.map((p) => `${p.kind} id=${p.id}`).join("; ")}.`);
  return lines.join("\n");
}

function confirmationBlock(t: TurnCtx): string {
  const parts: string[] = [];
  if (t.conv.scope.notes.length) parts.push(`Eventi dall'ultimo messaggio (azioni dell'utente già eseguite): ${t.conv.scope.notes.join(" ")}`);
  if (t.authorized.size > 0) {
    parts.push(
      `CONFERMA ESPLICITA ricevuta in questo messaggio per: ${[...t.authorized].join(", ")}. Puoi quindi eseguire lo strumento di conferma corrispondente. Senza questa riga, non eseguire mai conferme.`,
    );
  } else {
    parts.push("In questo messaggio NON c'è alcuna conferma esplicita: non avviare ricerche, non registrare, non confermare deleghe.");
  }
  return parts.join("\n");
}

export async function buildInstructions(t: TurnCtx): Promise<string> {
  return systemPrompt(t.brand, t.user.role, {
    nowLabel: nowLabel(t.now),
    calendarHint: calendarHint(t.now),
    userBlock: t.user.role === "player" ? await playerBlock(t) : await gestoreBlock(t),
    confirmationBlock: confirmationBlock(t),
    channel: t.channel,
  });
}
