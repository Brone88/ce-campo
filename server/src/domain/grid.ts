/**
 * Griglia ancorata (Trello #117): per campo e per giorno locale la griglia non parte piu' dall'apertura ma dalle «ancore» del
 * giorno (prenotazioni e occupazioni): gli slot da 90' si costruiscono all'indietro prima della prima ancora e in avanti dopo
 * ogni ancora. Modulo puro piu' il caricamento delle ancore; importa solo time, config, schema e i tipi di tx (niente cicli).
 */
import { and, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema } from "../db/client";
import { SLOT_MINUTES } from "./config";
import { addDays, addMinutes, localEndToUtc, localToUtc, parseHHMM, utcToLocal, ymd } from "./time";
import type { Tx } from "./tx";

const { bookings, externalEvents, changeRequests, fields, structures } = schema;

/** Qualunque cosa con `.select`: il client `db` o una `Tx`. */
type Q = Pick<Tx, "select">;
type YMD = { year: number; month: number; day: number };

/** Stati di una prenotazione viva (stesso valore di `ACTIVE_BOOKING` in slots.ts, senza importarlo). */
const ACTIVE_BOOKING_STATUSES = ["BOOKED", "CONFLICT_REPORTED"] as const;
/** `external_events.source` del blocco di una richiesta di spostamento (stesso valore di external.ts, senza importarlo). */
const HOLD_SOURCE = "move_hold";
const DAY_MS = 24 * 3600_000;
const MARGIN_MS = 26 * 3600_000;

export interface GridTimes {
  openingTime: string;
  closingTime: string;
  timezone: string;
}

/** Un'ancora: un intervallo occupato, con il periodo in cui la si conosceva (`knownFrom` incluso, `knownUntil` escluso). */
export interface Anchor {
  start: Date;
  end: Date;
  knownFrom: Date;
  knownUntil: Date | null;
  bookingId?: string;
  eventIds: string[];
}

/** Uno slot della griglia del giorno: `remnant` = avanzo piu' corto di 90' (non e' uno slot di griglia); `anchor` se e' un'ancora. */
export interface DaySlot {
  start: Date;
  end: Date;
  remnant: boolean;
  anchor?: { bookingId?: string; eventIds: string[] };
}

/** Orari di gioco e fuso della struttura del campo. */
export async function gridTimesOf(q: Q, fieldId: string): Promise<GridTimes> {
  const [st] = await q
    .select({ openingTime: structures.openingTime, closingTime: structures.closingTime, timezone: structures.timezone })
    .from(fields)
    .innerJoin(structures, eq(structures.id, fields.structureId))
    .where(eq(fields.id, fieldId));
  if (!st) throw new Error("field not found");
  return st;
}

/** Apertura e chiusura del giorno locale in UTC; null se la chiusura non e' dopo l'apertura (nessuna griglia). */
export function dayBounds(day: YMD, t: GridTimes): { open: Date; close: Date } | null {
  const o = parseHHMM(t.openingTime);
  const open = localToUtc(day.year, day.month, day.day, o.hour, o.minute, t.timezone);
  // chiusura "00:00" = mezzanotte di fine giornata (le 00:00 del giorno dopo)
  const close = localEndToUtc(day, t.closingTime, t.timezone);
  return close > open ? { open, close } : null;
}

/**
 * Fine dell'ultimo slot della vecchia griglia semplice (da 90' dall'apertura, senza ancore) del giorno: serve solo a riconoscere
 * le chiusure «giorno intero» salvate prima della griglia ancorata, che finivano li' e non alla chiusura.
 */
export function legacyGridEnd(day: YMD, t: GridTimes): Date | null {
  // con chiusura 00:00 (Trello #122) prima non c'era griglia: nessuna chiusura salvata puo' finire li'
  if (t.closingTime === "00:00") return null;
  const b = dayBounds(day, t);
  if (!b) return null;
  const n = Math.floor((+b.close - +b.open) / (SLOT_MINUTES * 60_000));
  return n > 0 ? addMinutes(b.open, n * SLOT_MINUTES) : null;
}

const strictOverlap = (aS: Date, aE: Date, bS: Date, bE: Date) => aS < bE && bS < aE;

/**
 * Slot di [floor, close) dati le ancore attive: le ancore che si sovrappongono (strettamente) fanno un solo slot, quelle che si
 * toccano restano separate. Prima della prima ancora gli slot da 90' si contano all'indietro, fra due ancore e dopo l'ultima in
 * avanti; l'avanzo (< 90') diventa uno slot `remnant`. Senza ancore si parte in avanti da `floor`.
 */
export function segment(floor: Date, close: Date, anchors: Anchor[]): DaySlot[] {
  const clipped = anchors
    .map((a) => ({ a, start: a.start < floor ? floor : a.start, end: a.end > close ? close : a.end }))
    .filter((x) => x.start < x.end)
    .sort((x, y) => +x.start - +y.start || +x.end - +y.end);

  const clusters: Array<{ start: Date; end: Date; bookingId?: string; eventIds: string[] }> = [];
  for (const x of clipped) {
    const cur = clusters[clusters.length - 1];
    if (cur && x.start < cur.end) {
      if (x.end > cur.end) cur.end = x.end;
      cur.bookingId ??= x.a.bookingId;
      cur.eventIds.push(...x.a.eventIds);
    } else {
      clusters.push({ start: x.start, end: x.end, bookingId: x.a.bookingId, eventIds: [...x.a.eventIds] });
    }
  }

  /** Slot da 90' in avanti da `from` fino a `to`; l'avanzo chiude come remnant. */
  const forward = (from: Date, to: Date): DaySlot[] => {
    const out: DaySlot[] = [];
    let t = from;
    while (addMinutes(t, SLOT_MINUTES) <= to) {
      const e = addMinutes(t, SLOT_MINUTES);
      out.push({ start: t, end: e, remnant: false });
      t = e;
    }
    if (t < to) out.push({ start: t, end: to, remnant: true });
    return out;
  };
  /** Slot da 90' all'indietro da `to` fino a `from`; l'avanzo apre come remnant. */
  const backward = (from: Date, to: Date): DaySlot[] => {
    const out: DaySlot[] = [];
    let t = to;
    while (addMinutes(t, -SLOT_MINUTES) >= from) {
      const s = addMinutes(t, -SLOT_MINUTES);
      out.push({ start: s, end: t, remnant: false });
      t = s;
    }
    if (t > from) out.push({ start: from, end: t, remnant: true });
    return out.reverse();
  };

  if (clusters.length === 0) return forward(floor, close);
  const out: DaySlot[] = [...backward(floor, clusters[0]!.start)];
  clusters.forEach((c, i) => {
    out.push({ start: c.start, end: c.end, remnant: false, anchor: { ...(c.bookingId ? { bookingId: c.bookingId } : {}), eventIds: c.eventIds } });
    const next = clusters[i + 1];
    // fra due ancore l'avanzo sta subito prima della successiva (e' l'ultimo di `forward`)
    out.push(...forward(c.end, next ? next.start : close));
  });
  return out;
}

/**
 * `createdAt` e' il `now()` del DB, `now` della griglia l'orologio dell'applicazione: se il DB e' avanti di qualche decina di
 * millisecondi (o secondi) una prenotazione appena scritta ha `knownFrom` dopo `now` e, finche' l'orologio non la raggiunge,
 * la griglia la ignorerebbe. Un'ancora che esiste non puo' essere nel futuro della sua creazione: uno scarto entro questa
 * tolleranza si riporta a `now` (arriva «adesso»: gli slot gia' iniziati restano dove sono).
 */
const CLOCK_SKEW_MS = 10_000;

const knownAt = (a: Anchor, t: Date) => a.knownFrom <= t && (a.knownUntil === null || a.knownUntil > t);

/**
 * Griglia del giorno nel tempo, come un replay: gli slot gia' iniziati non si muovono. Si parte dalla griglia con le ancore note
 * all'apertura; a ogni istante in cui un'ancora entra o esce (da `open` a `now`) si tengono gli slot gia' iniziati e il resto si
 * ricostruisce con le ancore note in quell'istante. Un'ancora che entra in quell'istante e si sovrappone a uno slot gia' iniziato
 * vince: il prefisso si taglia da quello slot, ma solo se non e' ancora finito (uno slot passato resta com'e').
 * Alla fine l'informazione d'ancora si riprende dalle sole ancore attive adesso.
 */
export function anchoredGridForDay(day: YMD, t: GridTimes, anchors: Anchor[], now: Date): DaySlot[] {
  const b = dayBounds(day, t);
  if (!b) return [];
  const { open, close } = b;
  const mine = anchors
    .filter((a) => strictOverlap(a.start, a.end, open, close))
    .map((a) => (a.knownFrom > now && +a.knownFrom - +now <= CLOCK_SKEW_MS ? { ...a, knownFrom: now } : a));
  const base = now < open ? now : open;
  let grid = segment(open, close, mine.filter((a) => knownAt(a, base)));

  const instants = new Set<number>();
  for (const a of mine) {
    for (const d of [a.knownFrom, a.knownUntil]) if (d && d > open && d <= now) instants.add(+d);
  }
  for (const ms of [...instants].sort((x, y) => x - y)) {
    const at = new Date(ms);
    const arrived = mine.filter((a) => +a.knownFrom === ms && knownAt(a, at));
    const kept: DaySlot[] = [];
    for (const s of grid) {
      // uno slot gia' finito non si taglia: e' passato, l'occupazione si vede sopra di lui come evento
      if (s.start > at || (s.end > at && arrived.some((a) => strictOverlap(s.start, s.end, a.start, a.end)))) break;
      kept.push(s);
    }
    const from = kept.length ? kept[kept.length - 1]!.end : open;
    grid = kept.concat(segment(from, close, mine.filter((a) => knownAt(a, at))));
  }

  // uno slot tenuto non porta un'ancora che non esiste piu': l'informazione viene dalle ancore attive adesso
  const active = mine.filter((a) => knownAt(a, now));
  return grid.map((s) => {
    if (!s.anchor) return s;
    const here = active.filter((a) => strictOverlap(s.start, s.end, a.start, a.end));
    if (here.length === 0) return { start: s.start, end: s.end, remnant: +s.end - +s.start !== SLOT_MINUTES * 60_000 };
    const bookingId = here.find((a) => a.bookingId)?.bookingId;
    return { start: s.start, end: s.end, remnant: false, anchor: { ...(bookingId ? { bookingId } : {}), eventIds: here.flatMap((a) => a.eventIds) } };
  });
}

/** [s,e) e' esattamente uno slot di griglia (non un avanzo). */
export const onGrid = (g: DaySlot[], s: Date, e: Date) => g.some((x) => !x.remnant && +x.start === +s && +x.end === +e);

type BookingRow = typeof bookings.$inferSelect;
type Position = { fieldId: string; start: Date; end: Date; knownFrom: Date; knownUntil: Date | null };

/**
 * Gli orari vengono da due orologi: `createdAt` e' il `now()` del DB, tutto il resto (`cancelledAt`, `releasedAt`, `resolvedAt`)
 * l'orologio dell'applicazione. Fra le due c'e' un possibile scarto di millisecondi, irrilevante per la griglia.
 *
 * Ancore del campo che toccano [from, to): prenotazioni vive o annullate dopo `from`, occupazioni esterne (non le chiusure, non i
 * blocchi `move_hold`) vive o liberate dopo `from`. Una prenotazione spostata (riga aggiornata sul posto all'accettazione, con
 * `change_requests.resolved_at`) vive in piu' posizioni, ognuna nota dal suo `resolvedAt` al successivo.
 */
export async function loadAnchors(q: Q, fieldId: string, from: Date, to: Date): Promise<Anchor[]> {
  const out: Anchor[] = [];
  const touches = (s: Date, e: Date) => s < to && e > from;

  // prenotazioni candidate: sul campo adesso, o con uno spostamento accettato che parte o arriva su questo campo
  const liveWindow = or(
    inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
    and(eq(bookings.status, "CANCELLED"), sql`coalesce(${bookings.cancelledAt}, ${bookings.updatedAt}) >= ${from}`),
  );
  const moved = await q
    .select({ bookingId: changeRequests.bookingId })
    .from(changeRequests)
    .where(
      and(
        eq(changeRequests.status, "accepted"),
        or(
          and(eq(changeRequests.fromFieldId, fieldId), lt(changeRequests.fromStartAt, to), gt(changeRequests.fromEndAt, from)),
          and(eq(changeRequests.toFieldId, fieldId), lt(changeRequests.toStartAt, to), gt(changeRequests.toEndAt, from)),
        ),
      ),
    );
  const movedIds = [...new Set(moved.map((m) => m.bookingId))];
  const rows: BookingRow[] = await q
    .select()
    .from(bookings)
    .where(
      and(
        liveWindow,
        or(and(eq(bookings.fieldId, fieldId), lt(bookings.startAt, to), gt(bookings.endAt, from)), movedIds.length ? inArray(bookings.id, movedIds) : sql`false`),
      ),
    );
  const ids = rows.map((r) => r.id);
  const reqs = ids.length
    ? await q
        .select()
        .from(changeRequests)
        .where(and(inArray(changeRequests.bookingId, ids), eq(changeRequests.status, "accepted")))
    : [];

  for (const b of rows) {
    const endsAt = b.status === "CANCELLED" ? (b.cancelledAt ?? b.updatedAt) : null;
    const mv = reqs
      .filter((r) => r.bookingId === b.id && r.resolvedAt)
      .sort((x, y) => +x.resolvedAt! - +y.resolvedAt!);
    const pos: Position[] = [];
    if (mv.length === 0) pos.push({ fieldId: b.fieldId, start: b.startAt, end: b.endAt, knownFrom: b.createdAt, knownUntil: endsAt });
    else {
      const f = mv[0]!;
      pos.push({ fieldId: f.fromFieldId, start: f.fromStartAt, end: f.fromEndAt, knownFrom: b.createdAt, knownUntil: f.resolvedAt });
      mv.forEach((m, i) =>
        pos.push({ fieldId: m.toFieldId, start: m.toStartAt, end: m.toEndAt, knownFrom: m.resolvedAt!, knownUntil: mv[i + 1]?.resolvedAt ?? endsAt }),
      );
    }
    for (const p of pos) {
      if (p.fieldId !== fieldId || !touches(p.start, p.end)) continue;
      if (p.knownUntil && p.knownUntil < from) continue;
      out.push({ start: p.start, end: p.end, knownFrom: p.knownFrom, knownUntil: p.knownUntil, bookingId: b.id, eventIds: [] });
    }
  }

  const events = await q
    .select()
    .from(externalEvents)
    .where(
      and(
        eq(externalEvents.fieldId, fieldId),
        eq(externalEvents.kind, "busy"),
        or(isNull(externalEvents.source), ne(externalEvents.source, HOLD_SOURCE)),
        lt(externalEvents.startAt, to),
        gt(externalEvents.endAt, from),
        or(isNull(externalEvents.releasedAt), sql`${externalEvents.releasedAt} >= ${from}`),
      ),
    );
  for (const e of events) {
    out.push({ start: e.startAt, end: e.endAt, knownFrom: e.createdAt, knownUntil: e.releasedAt, eventIds: [e.id] });
  }
  return out;
}

/**
 * Slot della griglia ancorata del campo che toccano [from, to). `exceptBookingId` toglie le ancore di una prenotazione (per
 * ricalcolare la griglia come se non ci fosse, p.es. nello spostamento).
 */
export async function fieldGrid(
  q: Q,
  fieldId: string,
  from: Date,
  to: Date,
  o: { now?: Date; times?: GridTimes; anchors?: Anchor[]; exceptBookingId?: string } = {},
): Promise<DaySlot[]> {
  const times = o.times ?? (await gridTimesOf(q, fieldId));
  // margine di 26 ore: un giorno locale puo' durare 25 ore e le ancore a cavallo del giorno devono esserci
  const loaded = o.anchors ?? (await loadAnchors(q, fieldId, new Date(+from - MARGIN_MS), new Date(+to + MARGIN_MS)));
  const now = o.now ?? new Date();
  // togliere una prenotazione non riscrive il passato: le sue ancore finiscono adesso
  const anchors = o.exceptBookingId
    ? loaded.map((a) => (a.bookingId === o.exceptBookingId ? { ...a, knownUntil: a.knownUntil && a.knownUntil < now ? a.knownUntil : now } : a))
    : loaded;
  const out: DaySlot[] = [];
  const f = utcToLocal(from, times.timezone);
  let day: YMD = { year: f.year, month: f.month, day: f.day };
  const lastKey = ymd(utcToLocal(new Date(+to - 1), times.timezone));
  const maxDays = Math.ceil((+to - +from) / DAY_MS) + 2;
  for (let n = 0; ymd(day) <= lastKey; n++) {
    if (n > maxDays) throw new Error("fieldGrid: window too long");
    for (const s of anchoredGridForDay(day, times, anchors, now)) if (s.start < to && s.end > from) out.push(s);
    day = addDays(day, 1);
  }
  return out;
}
