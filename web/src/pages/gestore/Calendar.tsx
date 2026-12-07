import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CalendarResponse, DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CalendarAxis, hhmm, slotKey, type AxisBlock } from "../../components/CalendarAxis/CalendarAxis";
import { slotCellState, type CellState } from "../../components/CalendarGrid/CalendarGrid";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Icon } from "../../components/Icon/Icon";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { SHELL_QUERY, useMediaQuery } from "../../lib/useMediaQuery";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { ClosureDialog, type WholeDay } from "./Closure";
import g from "./Gestore.module.css";
import { eventHref } from "./eventNav";
import { GK, useAllStructures } from "./hooks";
import { NotificationDetail, type DetailTarget } from "./NotificationDetail";
import { isOpenPreviewKey, OpenSlotsDialog, useOpenedToastText } from "./OpenSlots";
import { addDays, dayNumber, formatLongDay, formatMonthDay, localParts, mondayOf, weekdayOf } from "./time";

type Slot = CalendarResponse["slots"][number];
type Range = { from: string; to: string; /** Ritaglio (#117): sta nel giorno, ma non si apre né si conta. */ remnant?: true };
interface ClosingSnapshot {
  structureId: string;
  structureName?: string;
  fieldId: string;
  fieldName: string;
  /** Campi attivi della struttura: con uno solo il dialogo non chiede che cosa chiudere. */
  fieldCount: number;
  tz: string;
  days: WholeDay[];
  slotRanges: Range[];
}
/** Giorno intero scelto dall'intestazione: l'intervallo e cosa c'è dentro, fissati al momento del tocco. */
type DayPick = Range & {
  /** Tra le fasce rimaste (non escluse, non finite) c'è una chiusura. */
  hasClosed: boolean;
  /** Ogni fascia rimasta è già chiusa per tutta la struttura (e ce n'è almeno una). */
  wideClosed: boolean;
  /** Fasce tolte dal giorno (giorno parziale): sopravvivono al cambio di settimana e di campo. */
  excluded: Range[];
  /** Le fasce del giorno (confini), per ricostruire le fasce rimaste anche quando il giorno è fuori vista. */
  slots: Range[];
};

const OPEN_BUTTON_ID = "segna-aperto";

const overlaps = (a: Range, b: Range) => a.from < b.to && a.to > b.from;

/** Fasce rimaste (né escluse né finite), unite se contigue: sempre sui confini delle fasce, una fascia in corso resta intera. */
function dayBands(slots: Range[], excluded: Range[], nowMs: number): Range[] {
  const out: Range[] = [];
  for (const sl of [...slots].sort((a, b) => a.from.localeCompare(b.from))) {
    if (new Date(sl.to).getTime() <= nowMs || excluded.some((e) => overlaps(e, sl))) continue;
    const last = out[out.length - 1];
    if (last && last.to === sl.from) last.to = sl.to;
    else out.push({ ...sl });
  }
  return out;
}

export const WEEKDAY_KEYS: CopyKey[] = [
  "gestore.channels.lun",
  "gestore.channels.mar",
  "gestore.channels.mer",
  "gestore.channels.gio",
  "gestore.channels.ven",
  "gestore.channels.sab",
  "gestore.channels.dom",
];

/** Unisce gli slot contigui dello stesso campo in intervalli (un evento esterno per intervallo). */
export function mergeSlots(slots: Slot[]): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (const s of [...slots].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const last = out[out.length - 1];
    if (last && new Date(last.to).getTime() === new Date(s.startAt).getTime()) last.to = s.endAt;
    else out.push({ from: s.startAt, to: s.endAt });
  }
  return out;
}

/**
 * Indirizzo del dettaglio dello slot per «Visualizza» (o `null` se non ne ha): chiusura di un campo, blocco esterno o prenotazione.
 * I blocchi di una richiesta di spostamento (`move_hold`) non contano, tranne come ultima scelta per l'esterno.
 * `events` sono gli eventi del calendario caricato; `day` è il giorno locale dello slot.
 */
export function detailHref(slot: Slot, state: CellState, events: CalendarResponse["externalEvents"], ctx: { fieldId: string; day: string }): string | null {
  const own = slot.externalEventIds.flatMap((id) => events.find((e) => e.id === id) ?? []);
  const to = (id: string | undefined) => (id ? eventHref({ id, campo: ctx.fieldId, giorno: ctx.day }) : null);
  // la chiusura di tutta la struttura si riapre dal suo dettaglio; quella di un campo ha il suo dettaglio
  if (state === "closed") return to(own.find((e) => e.kind === "closed" && e.source !== "move_hold")?.id);
  if (state === "external") return to(own.find((e) => e.source !== "move_hold")?.id ?? slot.externalEventIds[0]);
  // il blocco di uno spostamento porta alla prenotazione che si sta spostando
  if (state === "move" && slot.moveHold) return `/gestore/prenotazioni/${slot.moveHold.bookingId}`;
  if ((state === "service" || state === "conflict") && slot.bookingId) return `/gestore/prenotazioni/${slot.bookingId}`;
  return null;
}

/** UC18 «Registra occupazione esterna» da uno o più slot selezionati. */
function ExternalDialog({ slots, fieldId, tz, onClose, onDone }: { slots: Slot[]; fieldId: string; tz: string; onClose: () => void; onDone: () => void }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const ranges = mergeSlots(slots);
  // una sola operazione, una sola chiave: un invio ripetuto non registra due volte
  const [idempotencyKey] = useState(newIdempotencyKey);
  const create = useMutation({
    mutationFn: () => api.gestore.createExternalEvents({ fieldId, ranges: ranges.map((r) => ({ from: r.from, to: r.to })), ifUnbooked: true }, idempotencyKey),
    onSuccess: () => {
      toast(t("gestore.no.calendario-aggiornato"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      onDone();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && e.code === "slot_booked") {
        // uno slot e' stato prenotato nel frattempo: nulla e' stato salvato, il calendario si rilegge e la selezione resta
        toast(t("gestore.external.uno-slot-e-stato-appena-prenotato"));
        void qc.invalidateQueries({ queryKey: ["gestore"] });
        onClose();
        return;
      }
      toast(t("err.generic"));
    },
  });
  return (
    <Dialog
      open
      title={t("action.registra-occupazione-esterna")}
      onClose={onClose}
      actions={
        <ActionButton disabled={create.isPending} onClick={() => create.mutate()}>
          {t("action.conferma-occupazione-esterna")}
        </ActionButton>
      }
    >
      <div className={g.stack}>
        {ranges.map((r) => {
          const from = localParts(r.from, tz);
          const to = localParts(r.to, tz);
          return <Row key={r.from} indicator={from.time} title={`${from.time}–${to.time}`} subtitle={formatLongDay(from.date)} />;
        })}
      </div>
    </Dialog>
  );
}

/** UC18 / UC31 / UC32 / UC36 / UC28: calendario per campo e settimana (lun–dom). */
export function GestoreCalendar() {
  const t = useCopy();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const structures = useAllStructures();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [external, setExternal] = useState<Slot[] | null>(null);
  // giorni interi selezionati (chiusura della struttura): vivono oltre la settimana, per questa struttura
  const [selectedDays, setSelectedDays] = useState<ReadonlyMap<string, DayPick>>(new Map());
  // i dialoghi di chiusura e apertura lavorano su una copia fissata al tocco: dati, ora, campo e settimana non la cambiano
  const [closing, setClosing] = useState<ClosingSnapshot | null>(null);
  // «Segna disponibile» con prenotazioni da annullare: selezione e anteprima del tocco, in attesa della conferma
  const [confirmOpen, setConfirmOpen] = useState<{ spec: DelegationSpecInput; preview: DelegationPreviewResponse } | null>(null);
  // dopo un tocco a vuoto la pagina si ridisegna: i pulsanti tornano allo stato di adesso
  const [, redraw] = useState(0);

  const fields = structures.data.flatMap((s) => s.fields.map((f) => ({ ...f, structureName: s.structure.name, tz: s.structure.timezone })));
  const multiStructure = structures.data.length > 1;
  const field = fields.find((f) => f.id === params.get("campo")) ?? fields[0];
  const today = localParts(new Date(), field?.tz ?? "Europe/Rome").date;
  const anchor = params.get("giorno") ?? today;
  const from = mondayOf(anchor);
  const to = addDays(from, 6);

  const cal = useQuery({
    queryKey: [...GK.calendar, field?.id, from, to],
    queryFn: () => api.gestore.calendar({ fieldId: field!.id, structureId: field!.structureId, from, to }),
    enabled: !!field,
  });

  const tz = cal.data?.timezone ?? field?.tz ?? "Europe/Rome";
  const grid = useMemo(() => {
    const events = cal.data?.externalEvents ?? [];
    // ogni slot con le sue misure: minuti dalla mezzanotte locale di inizio e di fine (la durata è quella vera dello slot)
    const items = (cal.data?.slots ?? []).map((s) => {
      const p = localParts(s.startAt, tz);
      const start = Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3, 5));
      const end = start + Math.round((new Date(s.endAt).getTime() - new Date(s.startAt).getTime()) / 60_000);
      const state = slotCellState(s);
      const own = s.externalEventIds.flatMap((id) => events.find((e) => e.id === id) ?? []);
      // l'evento è quello che apre «Visualizza»; ogni occorrenza di una ricorrenza è un evento a sé
      const group =
        (state === "service" || state === "conflict") && s.bookingId ? `b:${s.bookingId}`
        : state === "closed" ? (own.find((e) => e.kind === "closed" && e.source !== "move_hold")?.id ?? null)
        : state === "external" ? (own.find((e) => e.source !== "move_hold")?.id ?? s.externalEventIds[0] ?? null)
        : state === "move" && s.moveHold ? `m:${s.moveHold.bookingId}`
        : null;
      return { key: slotKey(p.date, p.time, hhmm(end)), slot: s, date: p.date, start, end, state, group, own, remnant: s.remnant === true };
    });
    const slotByKey = new Map<string, Slot>();
    const states: Record<string, CellState> = {};
    // le celle di uno stesso evento si scelgono insieme: prenotazione, occupazione esterna, chiusura, spostamento in attesa; i ritagli non si scelgono
    const groupKeys = new Map<string, string[]>();
    const groupOf = new Map<string, string>();
    for (const it of items) {
      if (it.remnant) continue;
      slotByKey.set(it.key, it.slot);
      states[it.key] = it.state;
      if (it.group) {
        groupKeys.set(it.group, [...(groupKeys.get(it.group) ?? []), it.key]);
        groupOf.set(it.key, it.group);
      }
    }
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    const columns = days.map((d) => ({ id: d, label: `${t(WEEKDAY_KEYS[weekdayOf(d) - 1]!)} ${dayNumber(d)}`, name: formatLongDay(d) }));

    // estensione: apertura e chiusura della struttura, allargate agli slot che ne escono (i campi mancano in un vecchio server)
    const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    const opening = cal.data?.openingTime ? toMin(cal.data.openingTime) : undefined;
    // una chiusura a mezzanotte è la fine del giorno
    const closing = cal.data?.closingTime ? toMin(cal.data.closingTime) || 1440 : undefined;
    const lows = [...items.map((i) => i.start), ...(opening !== undefined ? [opening] : [])];
    const highs = [...items.map((i) => i.end), ...(closing !== undefined ? [closing] : [])];
    const extent = { from: lows.length > 0 ? Math.min(...lows) : 8 * 60, to: highs.length > 0 ? Math.max(...highs) : 22 * 60 };

    const now = Date.now();
    // blocchi: ogni slot è un blocco; le fasce contigue dello stesso giorno di una stessa chiusura o di uno stesso blocco di spostamento sono uno solo
    const blocks: AxisBlock[] = [];
    for (const d of days) {
      const day = items.filter((i) => i.date === d).sort((a, b) => a.start - b.start);
      let run: typeof day = [];
      const flush = () => {
        if (run.length === 0) return;
        const first = run[0]!;
        const last = run[run.length - 1]!;
        // la chiave è quella di una fascia non finita: una run in corso non si disegna finita e si può escludere da un giorno intero
        const main = run.find((i) => !i.remnant && new Date(i.slot.endAt).getTime() > now) ?? run.find((i) => !i.remnant);
        if (!main) {
          blocks.push({ key: first.key, day: d, start: first.start, end: last.end, state: first.state, remnant: true });
        } else {
          const s = main.slot;
          const ev = main.state === "closed" ? events.find((e) => e.id === main.group) : main.state === "move" ? main.own.find((e) => e.source === "move_hold") : undefined;
          let real: AxisBlock["real"];
          if (ev && !ev.wholeDay) {
            // l'evento può essere più lungo o più corto della griglia: la sua barra e i suoi orari sono quelli veri
            const mid = new Date(first.slot.startAt).getTime() - first.start * 60_000;
            const evStart = Math.max(extent.from, Math.round((new Date(ev.startAt).getTime() - mid) / 60_000));
            const evEnd = Math.min(extent.to, Math.round((new Date(ev.endAt).getTime() - mid) / 60_000));
            if (evStart !== first.start || evEnd !== last.end) real = { start: evStart, end: evEnd };
          }
          blocks.push({
            key: main.key,
            day: d,
            start: first.start,
            end: last.end,
            state: main.state,
            ...((main.state === "service" || main.state === "conflict") && s.bookingCode ? { code: s.bookingCode } : {}),
            ...(s.movePending && s.state === "BOOKED" ? { moveBy: s.movePending } : {}),
            ...(real ? { real } : {}),
          });
        }
        run = [];
      };
      for (const it of day) {
        const prev = run[run.length - 1];
        const joins = prev && it.group && prev.group === it.group && prev.end === it.start && (it.state === "closed" || it.state === "move") && prev.state === it.state;
        if (!joins) flush();
        run.push(it);
      }
      flush();
    }

    // da prima a ultima fascia di ogni giorno (ritagli compresi): è l'intervallo di un giorno intero; hasClosed guarda solo le fasce non ancora finite
    const dayInfo = new Map<string, DayPick>();
    const wideKeys = new Set<string>();
    const ended = new Set<string>();
    const liveCount = new Map<string, number>();
    const daySlots = new Map<string, Range[]>();
    const wideCount = new Map<string, number>();
    for (const it of items) {
      const s = it.slot;
      const d = it.date;
      const r = dayInfo.get(d);
      const live = new Date(s.endAt).getTime() > now;
      if (!live) ended.add(it.key);
      dayInfo.set(d, {
        from: r && r.from < s.startAt ? r.from : s.startAt,
        to: r && r.to > s.endAt ? r.to : s.endAt,
        hasClosed: (r?.hasClosed ?? false) || (live && s.state === "CLOSED"),
        wideClosed: false,
        excluded: [],
        slots: [],
      });
      daySlots.set(d, [...(daySlots.get(d) ?? []), { from: s.startAt, to: s.endAt, ...(it.remnant ? { remnant: true as const } : {}) }]);
      if (it.remnant) continue;
      if (live) liveCount.set(d, (liveCount.get(d) ?? 0) + 1);
      // chiuso per tutta la struttura e non ancora finito: entra nella selezione per essere riaperto
      if (live && s.state === "CLOSED" && s.externalEventIds.some((id) => events.some((e) => e.id === id && e.kind === "closed" && e.source !== "move_hold" && e.structureWide))) {
        wideKeys.add(it.key);
        wideCount.set(d, (wideCount.get(d) ?? 0) + 1);
      }
    }
    for (const [d, info] of dayInfo) info.slots = (daySlots.get(d) ?? []).sort((a, b) => a.from.localeCompare(b.from));
    for (const [d, info] of dayInfo) info.wideClosed = (liveCount.get(d) ?? 0) > 0 && liveCount.get(d) === (wideCount.get(d) ?? 0);
    return { slotByKey, states, groupKeys, groupOf, columns, blocks, extent, dayInfo, ended, wideKeys };
  }, [cal.data, tz, from, t]);

  // scegliere o togliere una cella di un evento (prenotazione, occupazione, chiusura, spostamento) sceglie o toglie tutte le sue celle
  // la selezione che si vede: ogni evento con una cella scelta è scelto per intero, anche dopo un aggiornamento dei dati; i giorni interi non tengono celle proprie
  const selectedFull = useMemo(() => {
    const out = new Set(selected);
    for (const keys of grid.groupKeys.values()) if (keys.some((k) => selected.has(k))) keys.forEach((k) => out.add(k));
    for (const k of out) if (selectedDays.has(k.split("|")[0]!)) out.delete(k);
    return out;
  }, [selected, grid, selectedDays]);
  const changeSelection = (next: ReadonlySet<string>) => {
    const out = new Set(next);
    for (const keys of grid.groupKeys.values()) {
      if (keys.some((k) => selectedFull.has(k) && !next.has(k))) keys.forEach((k) => out.delete(k));
      else if (keys.some((k) => !selectedFull.has(k) && next.has(k))) keys.filter((k) => !selectedDays.has(k.split("|")[0]!)).forEach((k) => out.add(k));
    }
    setSelected(out);
  };
  // la selezione appartiene alla vista corrente
  useEffect(() => setSelected(new Set()), [field?.id, from, to]);
  // i giorni interi appartengono alla struttura, non alla settimana
  useEffect(() => setSelectedDays(new Map()), [field?.structureId]);

  const dayKeys = useMemo(() => new Set(selectedDays.keys()), [selectedDays]);
  // un giorno senza fasce non ancora finite non si sceglie (a meno che sia già scelto, per poterlo togliere)
  const nowMs = Date.now();
  const pastDays = new Set(
    grid.columns
      .filter((c) => {
        const info = grid.dayInfo.get(c.id);
        return c.id < today || (!selectedDays.has(c.id) && (!info || new Date(info.to).getTime() <= nowMs));
      })
      .map((c) => c.id),
  );
  // celle di un giorno nella vista che restano dentro il giorno: né escluse né già finite
  const remainingOf = (d: string, excluded: Range[], now = nowMs) => {
    let count = 0;
    let wide = 0;
    let hasClosed = false;
    for (const [k, s] of grid.slotByKey) {
      if (!k.startsWith(`${d}|`) || new Date(s.endAt).getTime() <= now || excluded.some((e) => overlaps(e, { from: s.startAt, to: s.endAt }))) continue;
      count++;
      if (s.state === "CLOSED") hasClosed = true;
      if (grid.wideKeys.has(k)) wide++;
    }
    return { count, hasClosed, wideClosed: count > 0 && count === wide };
  };
  const inView = (d: string) => d >= from && d <= to && grid.dayInfo.has(d);
  // le esclusioni di fasce ormai finite non contano più: si tolgono una volta sola, e da qui derivano tutto il resto
  const picks = useMemo(() => {
    const now = Date.now();
    return new Map([...selectedDays].map(([d, r]) => [d, { ...r, excluded: r.excluded.filter((e) => new Date(e.to).getTime() > now) }] as const));
  }, [selectedDays]);
  const excludedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const [d, pick] of picks) {
      if (pick.excluded.length === 0) continue;
      for (const [k, s] of grid.slotByKey) if (k.startsWith(`${d}|`) && pick.excluded.some((e) => overlaps(e, { from: s.startAt, to: s.endAt }))) keys.add(k);
    }
    return keys;
  }, [picks, grid]);
  // dentro un giorno selezionato un tocco su una cella la toglie dal giorno o la rimette
  const toggleCell = (key: string) => {
    const slot = grid.slotByKey.get(key);
    const d = key.split("|")[0]!;
    const pick = picks.get(d);
    if (!slot || !pick || grid.ended.has(key)) return;
    // un evento si esclude o si rimette per intero, nelle sue celle di quel giorno ancora in corso
    const group = (grid.groupKeys.get(grid.groupOf.get(key) ?? "") ?? [key]).filter((k) => k.startsWith(`${d}|`) && !grid.ended.has(k));
    const cells = group.map((k) => grid.slotByKey.get(k)!).map((s) => ({ from: s.startAt, to: s.endAt }));
    const excluded = pick.excluded.some((e) => cells.some((c) => overlaps(e, c)))
      ? pick.excluded.filter((e) => !cells.some((c) => overlaps(e, c)))
      : [...pick.excluded, ...cells];
    const rest = remainingOf(d, excluded);
    const next = new Map(selectedDays);
    // senza più fasce dentro il giorno non c'è più niente da chiudere: il giorno esce dalla selezione
    if (rest.count === 0) next.delete(d);
    else next.set(d, { ...pick, excluded, hasClosed: rest.hasClosed, wideClosed: rest.wideClosed });
    setSelectedDays(next);
  };
  const toggleDay = (d: string) => {
    const info = grid.dayInfo.get(d);
    // dati del giorno non ancora arrivati: il tocco non fa niente
    if (!info) return;
    const next = new Map(selectedDays);
    const cur = picks.get(d);
    // un giorno parziale si riseleziona per intero (senza esclusioni); il tocco successivo lo toglie
    if (cur && cur.excluded.length > 0) next.set(d, { ...info });
    else if (cur) next.delete(d);
    else {
      next.set(d, info!);
      // gli slot di quel giorno sono già dentro il giorno intero
      setSelected((cur) => new Set([...cur].filter((k) => !k.startsWith(`${d}|`))));
    }
    setSelectedDays(next);
  };
  const clearAll = () => {
    setSelected(new Set());
    setSelectedDays(new Map());
  };
  // un aggiornamento dall'esterno (calendar.updated) può cambiare la griglia: restano scelti solo gli slot con gli stessi orari e non diventati ritagli
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const viewRef = useRef(`${field?.id}|${from}`);
  useEffect(() => {
    // il flag vale per un solo arrivo di dati
    const own = ownRefetch.current;
    ownRefetch.current = false;
    const view = `${field?.id}|${from}`;
    // cambio di campo o di settimana: la selezione è già stata svuotata, non è un cambio della griglia
    if (viewRef.current !== view) {
      viewRef.current = view;
      return;
    }
    if (!cal.data) return;
    const lost = [...selectedRef.current].filter((k) => !grid.slotByKey.has(k));
    if (lost.length === 0) return;
    setSelected(new Set([...selectedRef.current].filter((k) => grid.slotByKey.has(k))));
    if (!own) toast(lost.length === 1 ? t("calendar.droppedOne") : t("calendar.dropped", { n: lost.length }));
  }, [cal.data, cal.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const excludedTotal = [...picks.values()].reduce((n, r) => n + r.excluded.length, 0);
  const anyDayInView = [...selectedDays.keys()].some((d) => d >= from && d <= to);
  // giorni tutti interi: si contano i giorni; se uno ha slot esclusi si contano solo gli slot (quelli rimasti nei giorni più quelli scelti a parte)
  const wholeDaysOnly = selectedDays.size > 0 && excludedTotal === 0;
  const daySlots = wholeDaysOnly
    ? 0
    : [...picks.values()].reduce((n, r) => n + r.slots.filter((sl) => !sl.remnant && new Date(sl.to).getTime() > nowMs && !r.excluded.some((e) => overlaps(e, sl))).length, 0);

  const selectedPicks = [...selectedFull]
    .flatMap((k) => (grid.slotByKey.has(k) ? [{ key: k, slot: grid.slotByKey.get(k)!, state: grid.states[k] ?? "unknown" }] : []))
    .sort((a, b) => a.slot.startAt.localeCompare(b.slot.startAt));
  // «Registra occupazione esterna» agisce solo sulle fasce da verificare o aperte
  const selectedSlots = selectedPicks.filter((p) => p.state === "unknown" || p.state === "open").map((p) => p.slot);
  type Pick = (typeof selectedPicks)[number];
  const outsideDays = (p: Pick) => !selectedDays.has(localParts(p.slot.startAt, tz).date);

  // Ciò che «Segna chiuso» invia a un dato istante: lo stesso calcolo per i pulsanti (render) e per il tocco, così una fascia
  // finita nel frattempo non entra mai in un intervallo. Giorni interi, parziali e fuori vista compresi.
  const closureAt = (now: number) => {
    const live = (r: Range) => new Date(r.to).getTime() > now;
    const notEnded = (p: Pick) => live({ from: p.slot.startAt, to: p.slot.endAt });
    // giorni interi (non finiti) e fasce fuori da quei giorni: sono gli intervalli che i dialoghi invieranno
    const asDays = (list: Array<[string, DayPick]>): WholeDay[] => list.map(([date, r]) => ({ date, from: r.from, to: r.to }));
    // le esclusioni di fasce già finite non contano
    const livePicks = [...selectedDays]
      .filter(([, r]) => live(r))
      .map(([d, r]) => [d, { ...r, excluded: r.excluded.filter(live) }] as [string, DayPick]);
    // «Segna chiuso» vale per ogni giorno scelto non finito: il server unisce e dice `duplicate` se non cambia nulla
    // un giorno già chiuso per tutta la struttura non cambia nulla: in vista conta il valore vivo, fuori vista quello salvato
    const eff = (d: string, r: DayPick) => (inView(d) ? remainingOf(d, r.excluded, now) : r);
    const wholePicks = livePicks.filter(([, r]) => r.excluded.length === 0);
    const partialPicks = livePicks.filter(([, r]) => r.excluded.length > 0);
    // un giorno parziale non è un giorno intero: entra nei dialoghi come le sue fasce rimaste
    // in vista le fasce vengono dal calendario caricato, fuori vista da quelle salvate col giorno
    const bandsOf = (list: Array<[string, DayPick]>) =>
      list.flatMap(([d, r]) =>
        dayBands(
          inView(d) ? (grid.dayInfo.get(d)?.slots ?? []) : r.slots,
          r.excluded,
          now,
        ),
      );
    const closeDays = asDays(wholePicks.filter(([d, r]) => !eff(d, r).wideClosed));
    const closePartialBands = bandsOf(partialPicks.filter(([d, r]) => !eff(d, r).wideClosed));
    // ogni fascia scelta tranne le chiusure di tutta la struttura, fuori dai giorni scelti e mai finita (una fascia finita non si chiude), unite in intervalli
    const closeSlotRanges = [
      ...mergeSlots(selectedPicks.filter((p) => (p.state !== "closed" || !grid.wideKeys.has(p.key)) && outsideDays(p) && notEnded(p)).map((p) => p.slot)),
      ...closePartialBands,
    ];
    return { closeDays, closeSlotRanges, canClose: closeDays.length > 0 || closeSlotRanges.length > 0 };
  };
  const { canClose } = closureAt(nowMs);

  // Gli slot che «Segna disponibile» invia a un dato istante: lo stesso calcolo per il pulsante (render) e per il tocco. Sempre il campo in vista,
  // qualunque sia lo stato dello slot (chiuso, occupato, da verificare, prenotato); mai uno slot in corso o finito (il server lo escluderebbe).
  const openingAt = (now: number) => {
    const future = (startAt: string) => new Date(startAt).getTime() > now;
    // ogni slot con inizio e fine: il server apre solo uno slot della griglia ancorata, con gli stessi orari; i ritagli non si aprono
    const slots = new Map<string, { startAt: string; endAt?: string }>();
    let canOpen = false;
    for (const p of selectedPicks) {
      if (!outsideDays(p) || !future(p.slot.startAt)) continue;
      slots.set(p.slot.startAt, { startAt: p.slot.startAt, endAt: p.slot.endAt });
      if (p.state !== "open") canOpen = true;
    }
    // giorni interi e parziali: in vista gli slot vengono dal calendario caricato, fuori vista da quelli salvati col giorno (stato ignoto, vale come non aperto)
    for (const [d, r] of selectedDays) {
      const inside = (sl: Range) => !sl.remnant && future(sl.from) && !r.excluded.some((e) => overlaps(e, sl));
      if (inView(d)) {
        for (const [k, sl] of grid.slotByKey) {
          if (!k.startsWith(`${d}|`) || !inside({ from: sl.startAt, to: sl.endAt })) continue;
          slots.set(sl.startAt, { startAt: sl.startAt, endAt: sl.endAt });
          if (grid.states[k] !== "open") canOpen = true;
        }
      } else {
        for (const sl of r.slots) {
          if (!inside(sl)) continue;
          // fuori vista il server risolve lo slot dall'inizio
          slots.set(sl.from, { startAt: sl.from });
          canOpen = true;
        }
      }
    }
    return { slots: [...slots.values()].sort((a, b) => a.startAt.localeCompare(b.startAt)), canOpen };
  };
  const { canOpen } = openingAt(nowMs);
  // «Visualizza»: nessun giorno intero e slot scelti (ancora nei dati) che portano tutti alla stessa pagina: una prenotazione o un evento su più slot è una sola;
  // slot di cose diverse (o uno aperto) non hanno una pagina. L'indirizzo si ricalcola dai dati attuali; «giorno» è solo il ritorno, uguale per tutti
  const viewDay = selectedPicks[0] ? localParts(selectedPicks[0].slot.startAt, tz).date : "";
  const hrefs = field && selectedDays.size === 0 ? selectedPicks.map((p) => detailHref(p.slot, p.state, cal.data?.externalEvents ?? [], { fieldId: field.id, day: viewDay })) : [];
  const viewHref = hrefs.length > 0 && hrefs.every((h) => h === hrefs[0]) ? hrefs[0]! : null;
  // al tocco si ricalcola con l'ora di adesso: se non resta niente, il dialogo non si apre
  const openClosing = () => {
    const c = closureAt(Date.now());
    if (!field || !c.canClose) return redraw((n) => n + 1);
    setClosing({ structureId: field.structureId, structureName: multiStructure ? field.structureName : undefined, fieldId: field.id, fieldName: field.name, fieldCount: field.status !== "active" ? 1 : fields.filter((f) => f.structureId === field.structureId && f.status === "active").length, tz, days: c.closeDays, slotRanges: c.closeSlotRanges });
  };
  const openedText = useOpenedToastText();
  // il pulsante è spento mentre l'anteprima viaggia e perde il focus: a fine operazione o a dialogo chiuso il focus gli torna
  const focusOpen = () => setTimeout(() => document.getElementById(OPEN_BUTTON_ID)?.focus(), 0);
  // dopo l'apertura la selezione si svuota e «Segna disponibile» si disattiva: il focus va al titolo, il toast annuncia l'esito
  const focusTitle = () => setTimeout(() => titleRef.current?.focus(), 0);
  const qc = useQueryClient();
  // stessa chiave a un nuovo tocco dopo un errore di rete (il server rende il risultato salvato); si butta dopo ogni altra risposta
  const openKey = useRef<{ sig: string; key: string } | null>(null);
  // il prossimo aggiornamento dei dati è effetto di un'azione del gestore (non un cambio dall'esterno): niente avviso se la selezione perde slot
  const ownRefetch = useRef(false);
  // «Segna disponibile»: prima l'anteprima. Senza prenotazioni da annullare apre subito (nessun dialogo); con prenotazioni chiede conferma
  const opener = useMutation({
    mutationFn: async (spec: DelegationSpecInput) => {
      const preview = await api.gestore.previewDelegation(spec);
      if (preview.included === 0) return { kind: "none" as const };
      if ((preview.bookings ?? 0) > 0) return { kind: "confirm" as const, spec, preview };
      const sig = JSON.stringify(spec);
      if (openKey.current?.sig !== sig) openKey.current = { sig, key: newIdempotencyKey() };
      const created = await api.gestore.createDelegation({ ...spec, ...(preview.previewToken ? { previewToken: preview.previewToken } : {}) }, openKey.current.key);
      return { kind: "done" as const, created };
    },
    onSuccess: (r) => {
      if (r.kind === "confirm") return setConfirmOpen({ spec: r.spec, preview: r.preview });
      if (r.kind === "none") {
        toast(t("gestore.open.none"));
        ownRefetch.current = true;
        void qc.invalidateQueries({ queryKey: GK.calendar });
        return focusOpen();
      }
      openKey.current = null;
      toast(openedText(r.created));
      ownRefetch.current = true;
      void qc.invalidateQueries({ queryKey: ["gestore"], predicate: (q) => !isOpenPreviewKey(q.queryKey) });
      clearAll();
      focusTitle();
    },
    onError: (e) => {
      // la chiave si butta solo dopo una risposta 4xx: con un errore di rete o un 5xx il server rende il risultato salvato
      if (e instanceof ApiError && e.status < 500) openKey.current = null;
      const code = e instanceof ApiError ? e.code : undefined;
      if (e instanceof ApiError && e.status === 409 && (code === "preview_changed" || code === "preview_required")) toast(t("gestore.open.previewChanged"));
      else if (e instanceof ApiError && e.status === 422 && code === "nothing_to_open") toast(t("gestore.open.none"));
      else toast(t("err.generic"));
      void qc.invalidateQueries({ queryKey: GK.calendar });
      focusOpen();
    },
  });
  // al tocco si ricalcola con l'ora di adesso: senza slot da aprire non parte nulla; oltre 500 si chiede di sceglierne meno
  const openOpening = () => {
    const o = openingAt(Date.now());
    if (!field || !o.canOpen) return redraw((n) => n + 1);
    if (o.slots.length > 500) return toast(t("gestore.open.tooMany"));
    opener.mutate({ kind: "multi", structureId: field.structureId, slots: o.slots.map(({ startAt, endAt }) => ({ fieldId: field.id, startAt, ...(endAt ? { endAt } : {}) })), overwrite: true });
  };
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    // `vista` dei vecchi link (D47): si ignora e al primo cambio sparisce
    next.delete("vista");
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  // dettaglio di una notifica: appena caricato, il calendario si àncora al suo campo e al suo giorno (una sola volta)
  const verifica = params.get("verifica");
  const [target, setTarget] = useState<DetailTarget | null>(null);
  const anchored = useRef<string | null>(null);
  const detailOpen = !!verifica;
  // chiuso il dettaglio, il calendario non si sposta più; riaprendo la stessa notifica si àncora di nuovo
  useEffect(() => {
    if (detailOpen) return;
    anchored.current = null;
    setTarget(null);
  }, [detailOpen]);
  useEffect(() => {
    if (!detailOpen || !target || anchored.current === target.id) return;
    const f = fields.find((x) => x.id === target.fieldId);
    if (!f) return;
    anchored.current = target.id;
    const day = localParts(target.startAt, f.tz).date;
    if (params.get("campo") !== f.id || params.get("giorno") !== day) update({ campo: f.id, giorno: day });
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // da 1024px il dettaglio sta in un dialog; sotto, nella card. Una sola istanza alla volta
  const desktop = useMediaQuery(SHELL_QUERY);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // lo smontaggio può far partire l'evento `close` del dialog: se la pagina sta cambiando non deve toccare l'URL
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const closedByUser = useRef(false);
  /** Messaggio dopo una risposta dal dialog: sta in attesa che il dialog sia chiuso. */
  const pendingToast = useRef<string | null>(null);
  const finishDetail = (message: string) => {
    if (!alive.current) return;
    closedByUser.current = true;
    pendingToast.current = message;
    update({ verifica: null });
  };
  const closeDetail = () => {
    if (!alive.current || !params.has("verifica")) return;
    closedByUser.current = true;
    update({ verifica: null });
  };
  // dopo X o Esc il focus va sul titolo: non quando si supera la soglia o si cambia pagina
  const dialogShown = desktop && detailOpen;
  const wasShown = useRef(dialogShown);
  useEffect(() => {
    if (wasShown.current && !dialogShown && closedByUser.current) titleRef.current?.focus();
    if (!dialogShown && pendingToast.current) {
      toast(pendingToast.current);
      pendingToast.current = null;
    }
    if (!dialogShown) closedByUser.current = false;
    wasShown.current = dialogShown;
  }, [dialogShown]);

  // vecchi link (push già consegnate): la prenotazione si apre nella sua pagina, per ogni stato, senza leggerla prima
  const prenotazione = params.get("prenotazione");
  if (prenotazione) return <Navigate to={`/gestore/prenotazioni/${encodeURIComponent(prenotazione)}`} replace />;

  // da uno a tre blocchi scelti: una riga ciascuno («Gio 12 · 18:00–19:30») sopra il conteggio; da quattro, solo il conteggio
  const pickedBlocks = grid.blocks.filter((b) => !b.remnant && selectedFull.has(b.key));
  const readout =
    pickedBlocks.length >= 1 && pickedBlocks.length <= 3
      ? pickedBlocks.map((b) => `${grid.columns.find((c) => c.id === b.day)?.label ?? b.day} · ${hhmm((b.real ?? b).start)}–${hhmm((b.real ?? b).end)}`)
      : [];

  const rangeLabel = `${formatMonthDay(from)} – ${formatMonthDay(to)}`;

  return (
    <GestoreFrame composer="default" width="wide">
      <div className={g.calendar}>
        <section className={g.calHead}>
          <h1 ref={titleRef} tabIndex={-1} className={page.title}>{t("gestore.calendar.title")}</h1>
          <p className={page.lede}>{t("gestore.calendar.lede")}</p>
        </section>

        {verifica && !desktop && (
          <div className={g.calDetail}>
            <NotificationDetail verifica={verifica} onTarget={setTarget} />
          </div>
        )}

        <div className={g.calMain}>
          <div className={g.toolbar}>
            {fields.length > 0 && (
              <FieldBox label={t("delegation.single.campo")}>
                {(id) => (
                  <FieldSelect id={id} value={field?.id ?? ""} onChange={(e) => update({ campo: e.target.value })}>
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {multiStructure ? `${f.structureName} · ${f.name}` : f.name}
                      </option>
                    ))}
                  </FieldSelect>
                )}
              </FieldBox>
            )}
            <div className={g.nav}>
              <ActionButton variant="tertiary" aria-label={t("gestore.prevLabel")} onClick={() => update({ giorno: addDays(anchor, -7) })}>
                <span className={g.navIcon}><Icon name="chevron-left" /></span>
              </ActionButton>
              <p className={g.navLabel}>{rangeLabel}</p>
              <ActionButton variant="tertiary" aria-label={t("gestore.nextLabel")} onClick={() => update({ giorno: addDays(anchor, 7) })}>
                <span className={g.navIcon}><Icon name="chevron-right" /></span>
              </ActionButton>
            </div>
            <ActionButton variant="tertiary" block={false} onClick={() => update({ giorno: null })}>
              {t("gestore.today")}
            </ActionButton>
          </div>

          <div>
            {structures.pending ? (
              <p className={page.lede} role="status">
                {t("common.loading")}
              </p>
            ) : fields.length === 0 ? (
              <p className={page.lede}>{t("gestore.noFields")}</p>
            ) : cal.isError && !cal.data ? (
              <p className={page.lede} role="alert">
                {t("err.generic")}
              </p>
            ) : (
              <CalendarAxis
                columns={grid.columns}
                blocks={grid.blocks}
                extent={grid.extent}
                selected={selectedFull}
                onSelectionChange={changeSelection}
                selectedColumns={dayKeys}
                onColumnToggle={toggleDay}
                disabledColumns={pastDays}
                excludedKeys={excludedKeys}
                endedKeys={grid.ended}
                onColumnCellToggle={toggleCell}
              />
            )}
          </div>
        </div>

        <div className={g.calSide}>
          <div className={g.stack}>
            {/* aperti o chiusi, sono tutti slot selezionati; con soli giorni interi la riga compare solo se ci sono anche slot scelti a parte */}
            {readout.map((line) => (
              <p key={line} className={page.lede}>{line}</p>
            ))}
            {(selectedPicks.length + daySlots > 0 || !wholeDaysOnly) && <p className={page.lede}>{t("calendar.selected", { n: selectedPicks.length + daySlots })}</p>}
            {wholeDaysOnly && <p className={page.lede}>{selectedDays.size === 1 ? t("calendar.selectedDaysOne") : t("calendar.selectedDays", { n: selectedDays.size })}</p>}
            <p className={page.lede}>{t(anyDayInView ? "calendar.hintExclude" : "calendar.hintWeek")}</p>
            <ActionButton id={OPEN_BUTTON_ID} disabled={!canOpen || opener.isPending} onClick={openOpening}>
              {t("action.segna-aperto")}
            </ActionButton>
            <ActionButton variant="secondary" disabled={selectedSlots.length === 0} onClick={() => setExternal(selectedSlots)}>
              {t("action.registra-occupazione-esterna")}
            </ActionButton>
            <ActionButton variant="secondary" disabled={!canClose} onClick={openClosing}>
              {t("action.segna-chiuso")}
            </ActionButton>
            {viewHref && (
              <ActionButton variant="secondary" to={viewHref}>
                {t("action.visualizza")}
              </ActionButton>
            )}
            <ActionButton variant="tertiary" disabled={selectedFull.size === 0 && selectedDays.size === 0} onClick={clearAll}>
              {t("action.annulla-selezione")}
            </ActionButton>
            <ActionButton variant="tertiary" to="/gestore/calendario/ricorrenza">
              {t("action.nuova-ricorrenza")}
            </ActionButton>
          </div>
        </div>
      </div>

      {verifica && desktop && <NotificationDetail dialog verifica={verifica} onTarget={setTarget} onClose={closeDetail} onFinish={finishDetail} />}
      {confirmOpen && (
        <OpenSlotsDialog
          key={JSON.stringify(confirmOpen.spec)}
          spec={confirmOpen.spec}
          initialPreview={confirmOpen.preview}
          onClose={() => { setConfirmOpen(null); focusOpen(); }}
          onDone={() => { setConfirmOpen(null); clearAll(); focusTitle(); }}
        />
      )}
      {external && field && <ExternalDialog slots={external} fieldId={field.id} tz={tz} onClose={() => setExternal(null)} onDone={() => { setExternal(null); setSelected(new Set()); }} />}
      {closing && (
        <ClosureDialog
          structureId={closing.structureId}
          structureName={closing.structureName}
          fieldId={closing.fieldId}
          fieldName={closing.fieldName}
          fieldCount={closing.fieldCount}
          tz={closing.tz}
          days={closing.days}
          slotRanges={closing.slotRanges}
          onClose={() => setClosing(null)}
          onDone={() => { setClosing(null); clearAll(); }}
        />
      )}
    </GestoreFrame>
  );
}
