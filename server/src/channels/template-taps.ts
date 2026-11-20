/**
 * Bottoni dei template WhatsApp del giocatore (`pop:`, `pcf:`, `pex:`): il payload è risolto qui, lato server e con
 * controllo di proprietà, in un `TapInput` per l'agente. Gli avvisi non sono rispecchiati in chat, quindi non c'è
 * un'azione salvata da recuperare: il tocco stesso è la conferma del comando.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { TapInput } from "../agent/orchestrator";
import { CONFLICT_NO_LABEL, CONFLICT_YES_LABEL, formatSlot } from "./templates";

const UUID = "[0-9a-f-]{36}";

export const STALE_TAP_TEXT = "Questa proposta non è più attiva.";

export type TemplateTap = { kind: "tap"; tap: TapInput } | { kind: "stale" };

/** null se il payload non è di un template del giocatore. `messageId` dà la chiave di idempotenza `wa:btn:<messageId>`. */
export async function resolvePlayerTap(buttonId: string, userId: string, messageId: string): Promise<TemplateTap | null> {
  const idempotencyKey = `wa:btn:${messageId}`;
  let m: RegExpExecArray | null;

  if ((m = new RegExp(`^pop:(${UUID}):([yn])$`).exec(buttonId))) {
    const [row] = await db
      .select({ searchId: schema.searchOptions.searchId, ownerId: schema.searches.userId })
      .from(schema.searchOptions)
      .innerJoin(schema.searches, eq(schema.searches.id, schema.searchOptions.searchId))
      .where(eq(schema.searchOptions.id, m[1]!))
      .limit(1);
    if (!row || row.ownerId !== userId) return { kind: "stale" };
    const args = { searchId: row.searchId, optionId: m[1]! };
    return m[2] === "y"
      ? { kind: "tap", tap: { label: "Sì, prenota", command: "option_accept", args, idempotencyKey } }
      : { kind: "tap", tap: { label: "No, continua", command: "option_decline", args, idempotencyKey } };
  }

  if ((m = new RegExp(`^pcf:(${UUID}):([yn])$`).exec(buttonId))) {
    const [b] = await db
      .select({ id: schema.bookings.id, code: schema.bookings.code })
      .from(schema.bookings)
      .where(and(eq(schema.bookings.id, m[1]!), eq(schema.bookings.userId, userId)))
      .limit(1);
    if (!b) return { kind: "stale" };
    if (m[2] === "y") return { kind: "tap", tap: { label: CONFLICT_YES_LABEL, command: "alt_request", args: { bookingId: b.id }, idempotencyKey } };
    return {
      kind: "tap",
      tap: {
        label: CONFLICT_NO_LABEL,
        context: `(Risposta all'avviso «Problema sulla prenotazione» #${b.code.replace(/^#/, "")}: la struttura ha segnalato un problema e il giocatore non vuole un'alternativa.)`,
        idempotencyKey,
      },
    };
  }

  if ((m = new RegExp(`^pex:(${UUID})$`).exec(buttonId))) {
    const [s] = await db
      .select({ startAt: schema.searches.startAt })
      .from(schema.searches)
      .where(and(eq(schema.searches.id, m[1]!), eq(schema.searches.userId, userId)))
      .limit(1);
    if (!s) return { kind: "stale" };
    return {
      kind: "tap",
      tap: {
        label: "Sì, riproviamo",
        context: `(Risposta all'avviso «Nessuna disponibilità»: la ricerca per ${formatSlot(s.startAt)} si è chiusa senza disponibilità e il giocatore vuole riprovare con un altro orario, con le stesse strutture: draft_search con alternatives «none».)`,
        idempotencyKey,
      },
    };
  }
  return null;
}
