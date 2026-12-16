/**
 * Occupazioni e chiusure che il gestore puo' liberare (chat `remove_external_event` e tool vocale `release-events`, Trello #136):
 * la ricerca e' una sola, senza widget. Una chiusura di tutta la struttura e' una voce sola per serie.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { dayRange, eventFlags, groupRuns } from "../domain";
import { cleanEventNote } from "../domain/external";
import { activeExternalEvents } from "./queries";
import { localInstant } from "./format";

export type ReleaseEvent = Awaited<ReturnType<typeof activeExternalEvents>>[number];
export type ReleaseItem =
  | { kind: "closure"; ev: { structureId: string; startAt: Date; endAt: Date }; wholeDay: boolean; note: string | null; seriesId: string | null }
  | { kind: "event"; ev: ReleaseEvent };

export const releaseSeriesOf = (it: ReleaseItem) => (it.kind === "closure" ? it.seriesId : it.ev.seriesId);

/**
 * Le voci liberabili dal giorno `date` (default da adesso, 7 giorni; con `series: "from"` senza data fino a 400 giorni, una voce per ricorrenza),
 * in ordine di inizio. `fieldId` restringe gli eventi a un campo.
 */
export async function findReleaseItems(a: { structureIds: string[]; now: Date; date?: string; fieldId?: string; series?: "one" | "from" }): Promise<ReleaseItem[]> {
  const from = a.date ? (localInstant(a.date, "00:00") ?? a.now) : a.now;
  // «da questa in poi» senza data: la prossima occorrenza di ogni ricorrenza puo' stare oltre i 7 giorni (fino a 400, come la ricorrenza)
  const wideSeries = a.series === "from" && !a.date;
  const weekEnd = new Date(a.now.getTime() + 7 * 24 * 3600_000);
  const to = a.date ? new Date(from.getTime() + 24 * 3600_000) : wideSeries ? new Date(a.now.getTime() + 400 * 24 * 3600_000) : weekEnd;
  const events = (await activeExternalEvents(a.structureIds, from, to, wideSeries ? 5000 : 40)).filter((e) => !a.fieldId || e.fieldId === a.fieldId);
  if (events.length === 0) return [];
  // una chiusura di tutta la struttura (coperta su ogni campo attivo) e' una scheda sola per serie: gli eventi dei campi
  // si fondono (anche con estremi diversi dopo una somma o una riapertura parziale), i giorni interi consecutivi sono una serie
  const wide = new Map<string, { structureWide: boolean; wholeDay: boolean }>();
  const rows = new Map<string, typeof schema.structures.$inferSelect>();
  for (const sid of new Set(events.map((e) => e.structureId))) {
    const flags = await eventFlags(sid, events.filter((e) => e.structureId === sid));
    for (const [id, f] of flags) wide.set(id, f);
    const [row] = await db.select().from(schema.structures).where(eq(schema.structures.id, sid));
    if (row) rows.set(sid, row);
  }
  const items: ReleaseItem[] = [];
  for (const [sid, row] of rows) {
    const mine = events.filter((e) => e.structureId === sid && e.kind === "closed" && wide.get(e.id)?.structureWide);
    for (const run of groupRuns(mine.map((e) => ({ from: e.startAt, to: e.endAt })), row)) {
      const inRun = mine.filter((e) => e.startAt < run.to && e.endAt > run.from);
      const note = inRun.map((x) => cleanEventNote(x.source, x.note)).find(Boolean) ?? null;
      // con una data si propone di riaprire solo quel giorno (la serie ristretta alla data), senza data tutta la serie
      let range: { from: Date; to: Date } = { from: run.from, to: run.to };
      let whole = run.wholeDay;
      // una fascia sta dentro un solo giorno (invariante di closure.ts): si riapre com'e'; una serie di giorni interi si restringe al giorno
      if (a.date && run.wholeDay) {
        const day = dayRange(a.date, row);
        if (day) {
          const clamped = { from: new Date(Math.max(run.from.getTime(), day.from.getTime())), to: new Date(Math.min(run.to.getTime(), day.to.getTime())) };
          if (clamped.from < clamped.to) {
            range = clamped;
            whole = true;
          }
        }
      }
      const sids = new Set(inRun.map((x) => x.seriesId));
      const seriesId = sids.size === 1 ? ([...sids][0] ?? null) : null;
      items.push({ kind: "closure", ev: { structureId: sid, startAt: range.from, endAt: range.to }, wholeDay: whole, note, seriesId });
    }
  }
  for (const e of events) if (!(e.kind === "closed" && wide.get(e.id)?.structureWide)) items.push({ kind: "event", ev: e });
  items.sort((x, y) => x.ev.startAt.getTime() - y.ev.startAt.getTime());
  if (wideSeries) {
    // una scheda per ricorrenza (la prima occorrenza); le altre cose restano nei 7 giorni di sempre
    for (let i = items.length - 1; i >= 0; i--) {
      if (!releaseSeriesOf(items[i]!) && items[i]!.ev.startAt >= weekEnd) items.splice(i, 1);
    }
    const seen = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      const sid = releaseSeriesOf(items[i]!);
      if (!sid) continue;
      if (seen.has(sid)) {
        items.splice(i, 1);
        i--;
      } else seen.add(sid);
    }
  }
  return items;
}
