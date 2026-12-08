import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CalendarResponse, DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CalendarCells, hhmm, slotKey, type CellBlock } from "../../components/CalendarCells/CalendarCells";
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
import { useFormatDuration } from "./duration";
import { isOpenPreviewKey, OpenSlotsDialog, useOpenedToastText } from "./OpenSlots";
import { SelectionBar } from "./SelectionBar";
import { addDays, dayNumber, formatLongDay, formatMonthDay, localParts, mondayOf, weekdayOf } from "./time";

type Slot = CalendarResponse["slots"][number];
type Range = { from: string; to: string };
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
  /** Le celle del giorno (confini), per ricostruire le celle rimaste anche quando il giorno è fuori vista. */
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

/** Unisce gli slot contigui dello stesso campo in intervalli (un evento esterno per intervallo), senza unire oltre la mezzanotte locale. */
export function mergeSlots(slots: Slot[], tz: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (const s of [...slots].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const last = out[out.length - 1];
    if (last && new Date(last.to).getTime() === new Date(s.startAt).getTime() && localParts(last.from, tz).date === localParts(s.startAt, tz).date) last.to = s.endAt;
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
  const ranges = mergeSlots(slots, tz);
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
  const fieldOption = (f: { name: string; footballType: number }) => t("gestore.fields.option", { name: f.name, n: f.footballType });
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
    // ogni cella da mezz'ora con le sue misure: minuti dalla mezzanotte locale di inizio e di fine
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
      return { key: slotKey(p.date, p.time), slot: s, date: p.date, start, end, state, group, own };
    });
    const slotByKey = new Map<string, Slot>();
    const states: Record<string, CellState> = {};
    // le celle di uno stesso evento si scelgono insieme: prenotazione, occupazione esterna, chiusura, spostamento in attesa
    const groupKeys = new Map<string, string[]>();
    const groupOf = new Map<string, string>();
    for (const it of items) {
      slotByKey.set(it.key, it.slot);
      states[it.key] = it.state;
      if (it.group) {
        groupKeys.set(it.group, [...(groupKeys.get(it.group) ?? []), it.key]);
        groupOf.set(it.key, it.group);
      }
    }
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    const columns = days.map((d) => ({ id: d, label: `${t(WEEKDAY_KEYS[weekdayOf(d) - 1]!)} ${dayNumber(d)}`, name: formatLongDay(d) }));

    // estensione: apertura floor e chiusura ceil alla mezz'ora, allargate alle celle che ne escono (i campi mancano in un vecchio server)
    const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    const opening = cal.data?.openingTime ? toMin(cal.data.openingTime) : undefined;
    // una chiusura a mezzanotte è la fine del giorno
    const closing = cal.data?.closingTime ? toMin(cal.data.closingTime) || 1440 : undefined;
    const lows = [...items.map((i) => i.start), ...(opening !== undefined ? [opening] : [])];
    const highs = [...items.map((i) => i.end), ...(closing !== undefined ? [closing] : [])];
    const extent = {
      from: Math.floor((lows.length > 0 ? Math.min(...lows) : 8 * 60) / 30) * 30,
      to: Math.ceil((highs.length > 0 ? Math.max(...highs) : 22 * 60) / 30) * 30,
    };

    const now = Date.now();
    // blocchi: ogni cella libera è un blocco; le celle contigue dello stesso giorno di uno stesso evento sono un blocco solo
    const blocks: CellBlock[] = [];
    for (const d of days) {
      const day = items.filter((i) => i.date === d).sort((a, b) => a.start - b.start);
      let run: typeof day = [];
      const flush = () => {
        if (run.length === 0) return;
        const first = run[0]!;
        const last = run[run.length - 1]!;
        // la chiave è quella di una cella non finita: un blocco in corso non si disegna finito e si può escludere da un giorno intero
        const main = run.find((i) => new Date(i.slot.endAt).getTime() > now) ?? first;
        const s = main.slot;
        // orari veri dell'evento, che può non essere allineato alle celle: sono quelli scritti e letti
        let real: { startAt: string; endAt: string } | undefined;
        if (main.state === "service" || main.state === "conflict") {
          if (s.bookingStartAt && s.bookingEndAt) real = { startAt: s.bookingStartAt, endAt: s.bookingEndAt };
        } else {
          const ev = main.state === "move" ? main.own.find((e) => e.source === "move_hold") : events.find((e) => e.id === main.group);
          if (ev && !ev.wholeDay) real = { startAt: ev.startAt, endAt: ev.endAt };
        }
        let times = { start: first.start, end: last.end };
        if (real) {
          const mid = new Date(first.slot.startAt).getTime() - first.start * 60_000;
          const rs = Math.max(first.start, Math.round((new Date(real.startAt).getTime() - mid) / 60_000));
          const re = Math.min(last.end, Math.round((new Date(real.endAt).getTime() - mid) / 60_000));
          if (re > rs) times = { start: rs, end: re };
        }
        blocks.push({
          key: main.key,
          day: d,
          row: Math.round((first.start - extent.from) / 30) + 1,
          rows: Math.max(1, Math.round((last.end - first.start) / 30)),
          state: main.state,
          ...((main.state === "service" || main.state === "conflict") && s.bookingCode ? { code: s.bookingCode } : {}),
          ...(s.movePending && s.state === "BOOKED" ? { moveBy: s.movePending } : {}),
          times,
        });
        run = [];
      };
      for (const it of day) {
        const prev = run[run.length - 1];
        const joins = prev && it.group && prev.group === it.group && prev.end === it.start && prev.state === it.state;
        if (!joins) flush();
        run.push(it);
      }
      flush();
    }

    // da prima a ultima cella di ogni giorno: è l'intervallo di un giorno intero; hasClosed guarda solo le celle non ancora finite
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
      daySlots.set(d, [...(daySlots.get(d) ?? []), { from: s.startAt, to: s.endAt }]);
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
  const excludedTotal = [...picks.values()].reduce((n, r) => n + r.excluded.length, 0);
  const formatDuration = useFormatDuration();
  const anyDayInView = [...selectedDays.keys()].some((d) => d >= from && d <= to);
  // giorni tutti interi: si contano i giorni; se uno ha slot esclusi si contano solo gli slot (quelli rimasti nei giorni più quelli scelti a parte)
  const wholeDaysOnly = selectedDays.size > 0 && excludedTotal === 0;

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
      ...mergeSlots(selectedPicks.filter((p) => (p.state !== "closed" || !grid.wideKeys.has(p.key)) && outsideDays(p) && notEnded(p)).map((p) => p.slot), tz),
      ...closePartialBands,
    ];
    return { closeDays, closeSlotRanges, canClose: closeDays.length > 0 || closeSlotRanges.length > 0 };
  };
  const { canClose } = closureAt(nowMs);

  // Gli intervalli che «Segna disponibile» invia a un dato istante: lo stesso calcolo per il pulsante (render) e per il tocco. Sempre il campo in vista,
  // qualunque sia lo stato della cella (chiusa, occupata, da verificare, prenotata); mai una cella in corso o finita (il server la escluderebbe).
  const openingAt = (now: number) => {
    const future = (startAt: string) => new Date(startAt).getTime() > now;
    // le celle da aprire, per giorno: poi le contigue diventano un intervallo solo
    const cells = new Map<string, { startAt: string; endAt: string; day: string }>();
    let canOpen = false;
    for (const p of selectedPicks) {
      if (!outsideDays(p) || !future(p.slot.startAt)) continue;
      cells.set(p.slot.startAt, { startAt: p.slot.startAt, endAt: p.slot.endAt, day: localParts(p.slot.startAt, tz).date });
      if (p.state !== "open") canOpen = true;
    }
    // giorni interi e parziali: in vista le celle vengono dal calendario caricato, fuori vista da quelle salvate col giorno (stato ignoto, vale come non aperto)
    for (const [d, r] of selectedDays) {
      const inside = (sl: Range) => future(sl.from) && !r.excluded.some((e) => overlaps(e, sl));
      if (inView(d)) {
        for (const [k, sl] of grid.slotByKey) {
          if (!k.startsWith(`${d}|`) || !inside({ from: sl.startAt, to: sl.endAt })) continue;
          cells.set(sl.startAt, { startAt: sl.startAt, endAt: sl.endAt, day: d });
          if (grid.states[k] !== "open") canOpen = true;
        }
      } else {
        for (const sl of r.slots) {
          if (!inside(sl)) continue;
          cells.set(sl.from, { startAt: sl.from, endAt: sl.to, day: d });
          canOpen = true;
        }
      }
    }
    const slots: Array<{ startAt: string; endAt: string }> = [];
    let last: { day: string; endMs: number } | null = null;
    for (const c of [...cells.values()].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
      if (last && last.day === c.day && last.endMs === new Date(c.startAt).getTime()) slots[slots.length - 1]!.endAt = c.endAt;
      else slots.push({ startAt: c.startAt, endAt: c.endAt });
      last = { day: c.day, endMs: new Date(c.endAt).getTime() };
    }
    return { slots, canOpen };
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
        void qc.invalidateQueries({ queryKey: GK.calendar });
        return focusOpen();
      }
      openKey.current = null;
      toast(openedText(r.created));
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
  // al tocco si ricalcola con l'ora di adesso: senza celle da aprire non parte nulla; oltre 500 intervalli si chiede di sceglierne meno
  const openOpening = () => {
    const o = openingAt(Date.now());
    if (!field || !o.canOpen) return redraw((n) => n + 1);
    if (o.slots.length > 500) return toast(t("gestore.open.tooMany"));
    opener.mutate({ kind: "multi", structureId: field.structureId, slots: o.slots.map(({ startAt, endAt }) => ({ fieldId: field.id, startAt, endAt })), overwrite: true });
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

  // riepilogo della selezione: giorni interi, un tratto continuo («Gio 12 · 18:00–19:30») o la durata complessiva
  const pickedBlocks = grid.blocks.filter((b) => selectedFull.has(b.key)).sort((a, b) => a.day.localeCompare(b.day) || a.row - b.row);
  const hasSelection = selectedPicks.length > 0 || selectedDays.size > 0;
  const readout: string[] = [];
  if (wholeDaysOnly) readout.push(selectedDays.size === 1 ? t("calendar.selectedDaysOne") : t("calendar.selectedDays", { n: selectedDays.size }));
  if (pickedBlocks.length > 0 || (selectedDays.size > 0 && !wholeDaysOnly)) {
    const first = pickedBlocks[0];
    const last = pickedBlocks[pickedBlocks.length - 1];
    const continuous = !!first && pickedBlocks.every((b, i) => b.day === first.day && (i === 0 || pickedBlocks[i - 1]!.row + pickedBlocks[i - 1]!.rows === b.row));
    if (selectedDays.size === 0 && first && last && continuous) {
      readout.push(t("calendar.selection.run", { day: grid.columns.find((c) => c.id === first.day)?.label ?? first.day, from: hhmm(first.times.start), to: hhmm(last.times.end) }));
    } else {
      // celle scelte (orari veri per gli eventi) più le celle rimaste dei giorni scelti
      const dayMinutes = [...picks.values()].reduce((n, r) => n + r.slots.filter((sl) => new Date(sl.to).getTime() > nowMs && !r.excluded.some((e) => overlaps(e, sl))).reduce((m, sl) => m + Math.round((new Date(sl.to).getTime() - new Date(sl.from).getTime()) / 60_000), 0), 0);
      const total = pickedBlocks.reduce((n, b) => n + b.times.end - b.times.start, 0) + dayMinutes;
      readout.push(t("calendar.selection.duration", { duration: formatDuration(total) }));
    }
  }

  const rangeLabel = `${formatMonthDay(from)} – ${formatMonthDay(to)}`;

  return (
    <GestoreFrame composer={hasSelection && !desktop ? false : "default"} width="wide">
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
                        {multiStructure ? `${f.structureName} · ${fieldOption(f)}` : fieldOption(f)}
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
              <CalendarCells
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

        <div className={g.calAside}>
          {hasSelection && (
            <SelectionBar
              lines={readout}
              openId={OPEN_BUTTON_ID}
              canOpen={canOpen}
              opening={opener.isPending}
              onOpen={openOpening}
              canClose={canClose}
              onClose={openClosing}
              canExternal={selectedSlots.length > 0}
              onExternal={() => setExternal(selectedSlots)}
              viewHref={viewHref}
              onClear={clearAll}
            />
          )}

          <div className={g.calSide}>
            <div className={g.stack}>
              <p className={page.lede}>{t(anyDayInView ? "calendar.hintExclude" : "calendar.hintWeek")}</p>
              <ActionButton variant="tertiary" to="/gestore/calendario/ricorrenza">
                {t("action.nuova-ricorrenza")}
              </ActionButton>
            </div>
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
