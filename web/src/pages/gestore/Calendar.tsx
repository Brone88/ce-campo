import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CalendarResponse, DelegationSpecInput } from "@cecampo/shared";
import { RadioChoice, RadioChoiceGroup } from "../../components/RadioChoice/RadioChoice";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CalendarGrid, cellKey, SLOT_CELL_STATE, type CellState } from "../../components/CalendarGrid/CalendarGrid";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Icon } from "../../components/Icon/Icon";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { ClosureDialog, ReopenDialog, type WholeDay } from "./Closure";
import { DelegationDialog, RevokeDialog } from "./Delegations";
import g from "./Gestore.module.css";
import { GK, useAllStructures } from "./hooks";
import { NotificationDetail, type DetailTarget } from "./NotificationDetail";
import { addDays, dayNumber, formatLongDay, formatMonthDay, localParts, mondayOf, weekdayOf } from "./time";

type Slot = CalendarResponse["slots"][number];
type Range = { from: string; to: string };
/** Giorno intero scelto dall'intestazione: l'intervallo e cosa c'è dentro, fissati al momento del tocco. */
type DayPick = Range & { hasClosed: boolean; /** Ogni fascia non ancora finita è già chiusa per tutta la struttura (e ce n'è almeno una). */ wideClosed: boolean };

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

/** UC18 «Registra occupazione esterna» da uno o più slot selezionati. */
function ExternalDialog({ slots, fieldId, tz, onClose, onDone }: { slots: Slot[]; fieldId: string; tz: string; onClose: () => void; onDone: () => void }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const ranges = mergeSlots(slots);
  const create = useMutation({
    mutationFn: () => Promise.all(ranges.map((r) => api.gestore.createExternalEvent({ fieldId, from: r.from, to: r.to }))),
    onSuccess: () => {
      toast(t("gestore.no.calendario-aggiornato"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      onDone();
    },
    onError: () => toast(t("err.generic")),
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

/** UC18 / UC31 / UC32 / UC36 / UC28: calendario per campo, giorno o settimana. */
export function GestoreCalendar() {
  const t = useCopy();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const structures = useAllStructures();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [delegating, setDelegating] = useState<DelegationSpecInput | null>(null);
  const [external, setExternal] = useState(false);
  // giorni interi selezionati (chiusura della struttura): vivono oltre la settimana e la vista, per questa struttura
  const [selectedDays, setSelectedDays] = useState<ReadonlyMap<string, DayPick>>(new Map());
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [revoking, setRevoking] = useState<{ id: string; slots: number } | null>(null);

  const fields = structures.data.flatMap((s) => s.fields.map((f) => ({ ...f, structureName: s.structure.name, tz: s.structure.timezone })));
  const multiStructure = structures.data.length > 1;
  const field = fields.find((f) => f.id === params.get("campo")) ?? fields[0];
  const week = params.get("vista") === "settimana";
  const today = localParts(new Date(), field?.tz ?? "Europe/Rome").date;
  const anchor = params.get("giorno") ?? today;
  const from = week ? mondayOf(anchor) : anchor;
  const to = week ? addDays(from, 6) : anchor;

  const cal = useQuery({
    queryKey: [...GK.calendar, field?.id, from, to],
    queryFn: () => api.gestore.calendar({ fieldId: field!.id, structureId: field!.structureId, from, to }),
    enabled: !!field,
  });
  const delegations = useQuery({ queryKey: GK.delegations, queryFn: async () => (await api.gestore.delegations()).delegations });

  const tz = cal.data?.timezone ?? field?.tz ?? "Europe/Rome";
  const grid = useMemo(() => {
    const slotByKey = new Map<string, Slot>();
    const times = new Set<string>();
    for (const s of cal.data?.slots ?? []) {
      const p = localParts(s.startAt, tz);
      slotByKey.set(cellKey(p.date, p.time), s);
      times.add(p.time);
    }
    const states: Record<string, CellState> = {};
    for (const [k, s] of slotByKey) states[k] = SLOT_CELL_STATE[s.state];
    const days = week ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [anchor];
    const columns = days.map((d) => ({ id: d, label: week ? `${t(WEEKDAY_KEYS[weekdayOf(d) - 1]!)} ${dayNumber(d)}` : (field?.name ?? d), headLabel: week ? undefined : t("gestore.closure.allDay"), name: formatLongDay(d) }));
    const rows = [...times].sort().map((x) => ({ id: x, label: x }));
    // da prima a ultima fascia di ogni giorno: è l'intervallo di un giorno intero; hasClosed guarda solo le fasce non ancora finite
    const now = Date.now();
    const dayInfo = new Map<string, DayPick>();
    const wideKeys = new Set<string>();
    const ended = new Set<string>();
    const liveCount = new Map<string, number>();
    const wideCount = new Map<string, number>();
    for (const [k, s] of slotByKey) {
      const d = localParts(s.startAt, tz).date;
      const r = dayInfo.get(d);
      const live = new Date(s.endAt).getTime() > now;
      if (!live) ended.add(k);
      dayInfo.set(d, {
        from: r && r.from < s.startAt ? r.from : s.startAt,
        to: r && r.to > s.endAt ? r.to : s.endAt,
        hasClosed: (r?.hasClosed ?? false) || (live && s.state === "CLOSED"),
        wideClosed: false,
      });
      if (live) liveCount.set(d, (liveCount.get(d) ?? 0) + 1);
      // chiuso per tutta la struttura e non ancora finito: entra nella selezione per essere riaperto
      if (live && s.state === "CLOSED" && s.externalEventIds.some((id) => cal.data?.externalEvents.some((e) => e.id === id && e.kind === "closed" && e.source !== "move_hold" && e.structureWide))) {
        wideKeys.add(k);
        wideCount.set(d, (wideCount.get(d) ?? 0) + 1);
      }
    }
    for (const [d, info] of dayInfo) info.wideClosed = (liveCount.get(d) ?? 0) > 0 && liveCount.get(d) === (wideCount.get(d) ?? 0);
    // anche le fasce affidate si scelgono, in vista giorno e settimana (solo per «Segna chiuso»)
    const selectableKeys = new Set(wideKeys);
    for (const [k, s] of slotByKey) if (s.state === "DELEGATED_FREE" && !ended.has(k)) selectableKeys.add(k);
    const hasClosedCells = Object.values(states).includes("closed");
    return { slotByKey, states, columns, rows, dayInfo, selectableKeys, hasClosedCells };
  }, [cal.data, tz, week, from, anchor, field?.name, t]);

  // la selezione appartiene alla vista corrente
  useEffect(() => setSelected(new Set()), [field?.id, from, to]);
  // i giorni interi appartengono alla struttura, non alla vista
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
  const toggleDay = (d: string) => {
    const info = grid.dayInfo.get(d);
    if (!info && !selectedDays.has(d)) return;
    const next = new Map(selectedDays);
    if (next.has(d)) next.delete(d);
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
  const daysOutside = [...selectedDays.keys()].filter((d) => d < from || d > to).length;

  const selectedPicks = [...selected]
    .flatMap((k) => (grid.slotByKey.has(k) ? [{ slot: grid.slotByKey.get(k)!, state: grid.states[k] ?? "unknown" }] : []))
    .sort((a, b) => a.slot.startAt.localeCompare(b.slot.startAt));
  // «Affida» e «Registra occupazione esterna» agiscono solo sulle fasce da verificare o verificate
  const selectedSlots = selectedPicks.filter((p) => p.state === "unknown" || p.state === "verified").map((p) => p.slot);
  const closedPicks = selectedPicks.filter((p) => p.state === "closed").length;
  type Pick = (typeof selectedPicks)[number];
  const outsideDays = (p: Pick) => !selectedDays.has(localParts(p.slot.startAt, tz).date);
  const notEnded = (p: Pick) => new Date(p.slot.endAt).getTime() > nowMs;

  // giorni interi (non finiti) e fasce fuori da quei giorni: sono gli intervalli che i dialoghi invieranno
  const asDays = (list: Array<[string, DayPick]>): WholeDay[] => list.map(([date, r]) => ({ date, from: r.from, to: r.to }));
  const dayPicks = [...selectedDays].filter(([, r]) => new Date(r.to).getTime() > nowMs);
  // «Segna chiuso» vale per ogni giorno scelto non finito: il server unisce e dice `duplicate` se non cambia nulla
  // un giorno già chiuso per tutta la struttura non cambia nulla: in vista conta il valore vivo, fuori vista quello salvato
  const isWideClosed = (d: string, r: DayPick) => (d >= from && d <= to && grid.dayInfo.has(d) ? grid.dayInfo.get(d)!.wideClosed : r.wideClosed);
  const closeDays = asDays(dayPicks.filter(([d, r]) => !isWideClosed(d, r)));
  // stessa regola in vista giorno e settimana: fasce da verificare, verificate o affidate, fuori dai giorni scelti e non finite, unite in intervalli
  const closeSlotRanges = mergeSlots(selectedPicks.filter((p) => (p.state === "unknown" || p.state === "verified" || p.state === "delegated") && outsideDays(p) && notEnded(p)).map((p) => p.slot));
  // «Riapri»: per i giorni nella vista conta il campo mostrato adesso (chiusure di tutta la struttura o di un campo); fuori vista, il valore salvato
  const reopenDays = asDays(dayPicks.filter(([d, r]) => (d >= from && d <= to && grid.dayInfo.has(d) ? grid.dayInfo.get(d)!.hasClosed : r.hasClosed)));
  const reopenSlotRanges = mergeSlots(selectedPicks.filter((p) => p.state === "closed" && outsideDays(p) && notEnded(p)).map((p) => p.slot));
  const canClose = closeDays.length > 0 || closeSlotRanges.length > 0;
  const canReopen = reopenDays.length > 0 || reopenSlotRanges.length > 0;
  // motivo delle chiusure di tutta la struttura che il dialogo riapre, dal calendario caricato
  const reopenReason = (() => {
    const ranges: Range[] = [...reopenDays, ...reopenSlotRanges];
    const notes = (cal.data?.externalEvents ?? [])
      .filter((e) => e.kind === "closed" && e.source !== "move_hold" && e.structureWide && !!e.note && ranges.some((r) => e.startAt < r.to && e.endAt > r.from))
      .map((e) => e.note!);
    return [...new Set(notes)].join(" · ") || undefined;
  })();
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const step = week ? 7 : 1;

  // dettaglio di una notifica: appena caricato, il calendario si àncora al suo campo e al suo giorno (una sola volta)
  const verifica = params.get("verifica");
  const prenotazione = params.get("prenotazione");
  const [target, setTarget] = useState<DetailTarget | null>(null);
  const anchored = useRef<string | null>(null);
  useEffect(() => {
    if (!target || anchored.current === target.id) return;
    const f = fields.find((x) => x.id === target.fieldId);
    if (!f) return;
    anchored.current = target.id;
    const day = localParts(target.startAt, f.tz).date;
    if (params.get("campo") !== f.id || params.get("giorno") !== day) update({ campo: f.id, giorno: day });
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const onOpen = (key: string, state: CellState) => {
    const slot = grid.slotByKey.get(key);
    if (!slot || !field) return;
    const day = localParts(slot.startAt, tz).date;
    const events = slot.externalEventIds.flatMap((id) => cal.data?.externalEvents.find((e) => e.id === id) ?? []);
    if (state === "closed") {
      // la chiusura di tutta la struttura si sceglie nella selezione (e si riapre da «Riapri»); quella di un campo ha il suo dettaglio
      const closed = events.filter((e) => e.kind === "closed" && e.source !== "move_hold");
      if (closed[0]) navigate(`/gestore/eventi/${closed[0].id}?campo=${field.id}&giorno=${day}`);
    } else if (state === "external") {
      const ev = (events.find((e) => e.source !== "move_hold")?.id ?? slot.externalEventIds[0]);
      if (ev) navigate(`/gestore/eventi/${ev}?campo=${field.id}&giorno=${day}`);
    } else if (slot.bookingId) navigate(`/gestore/prenotazioni/${slot.bookingId}`);
  };

  const delegate = () => {
    if (!field || selectedSlots.length === 0) return;
    const first = selectedSlots[0]!;
    setDelegating(
      selectedSlots.length === 1
        ? { kind: "single", structureId: field.structureId, fieldId: field.id, startAt: first.startAt }
        : { kind: "multi", structureId: field.structureId, slots: selectedSlots.map((s) => ({ fieldId: field.id, startAt: s.startAt })) },
    );
  };

  const activeDelegations = (delegations.data ?? []).filter((d) => d.status === "active");
  const kindLabel = { single: "gestore.delegation.single", multiple: "gestore.delegation.multiple", recurring: "gestore.delegation.recurring" } as const;
  const rangeLabel = week ? `${formatMonthDay(from)} – ${formatMonthDay(to)}` : formatLongDay(anchor);

  return (
    <GestoreFrame composer="default">
      <section>
        <h1 className={page.title}>{t("gestore.calendar.title")}</h1>
        <p className={page.lede}>{t("gestore.home.disponibilita-e-deleghe-dei-tuoi-cam")}</p>
      </section>

      {(verifica || prenotazione) && <NotificationDetail verifica={verifica} prenotazione={prenotazione} onTarget={setTarget} />}

      <div className={`${g.toolbar} ${g.legendShell}`}>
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
        <RadioChoiceGroup>
          <RadioChoice selected={!week} onClick={() => update({ vista: null })}>
            {t("calendar.view.day")}
          </RadioChoice>
          <RadioChoice selected={week} onClick={() => update({ vista: "settimana" })}>
            {t("calendar.view.week")}
          </RadioChoice>
        </RadioChoiceGroup>
        <div className={g.nav}>
          <ActionButton variant="tertiary" aria-label={t("gestore.prevLabel")} onClick={() => update({ giorno: addDays(anchor, -step) })}>
            <span className={g.navIcon}><Icon name="chevron-left" /></span>
          </ActionButton>
          <p className={g.navLabel}>{rangeLabel}</p>
          <ActionButton variant="tertiary" aria-label={t("gestore.nextLabel")} onClick={() => update({ giorno: addDays(anchor, step) })}>
            <span className={g.navIcon}><Icon name="chevron-right" /></span>
          </ActionButton>
        </div>
        <ActionButton variant="tertiary" onClick={() => update({ giorno: null })}>
          {t("gestore.today")}
        </ActionButton>
      </div>

      <div className={g.legendShell}>
        {structures.pending ? (
          <p className={page.lede} role="status">
            {t("common.loading")}
          </p>
        ) : fields.length === 0 ? (
          <p className={page.lede}>{t("gestore.noFields")}</p>
        ) : (
          <CalendarGrid
            columns={grid.columns}
            rows={grid.rows}
            states={grid.states}
            selected={selected}
            onSelectionChange={setSelected}
            onOpen={onOpen}
            selectedColumns={dayKeys}
            onColumnToggle={toggleDay}
            disabledColumns={pastDays}
            selectableKeys={grid.selectableKeys}
          />
        )}
      </div>

      <div className={g.stack}>
        {/* la riga degli slot compare se ci sono slot scelti, o se non c'è nient'altro di selezionato (giorni interi, slot chiusi) */}
        {(selectedPicks.length - closedPicks > 0 || (selectedDays.size === 0 && closedPicks === 0)) && <p className={page.lede}>{t("calendar.selected", { n: selectedPicks.length - closedPicks })}</p>}
        {closedPicks > 0 && <p className={page.lede}>{closedPicks === 1 ? t("calendar.selectedClosedOne") : t("calendar.selectedClosed", { n: closedPicks })}</p>}
        {selectedDays.size > 0 && (
          <p className={page.lede}>
            {selectedDays.size === 1 ? t("calendar.selectedDaysOne") : t("calendar.selectedDays", { n: selectedDays.size })}
            {daysOutside > 0 && ` · ${t("calendar.selectedDaysElsewhere", { n: daysOutside })}`}
          </p>
        )}
        <p className={page.lede}>{t(week ? "calendar.hintWeek" : "calendar.hintDayView")}</p>
        {grid.hasClosedCells && <p className={page.lede}>{t("calendar.hintReopen")}</p>}
        <ActionButton disabled={selectedSlots.length === 0} onClick={delegate}>
          {t(selectedSlots.length > 1 ? "action.affida-selezione-a-agentname" : "action.affida-a-agentname")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={selectedSlots.length === 0} onClick={() => setExternal(true)}>
          {t("action.registra-occupazione-esterna")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={!canClose} onClick={() => setClosing(true)}>
          {t("action.segna-chiuso")}
        </ActionButton>
        {canReopen && (
          <ActionButton variant="secondary" onClick={() => setReopening(true)}>
            {t("action.riapri")}
          </ActionButton>
        )}
        <ActionButton variant="tertiary" disabled={selected.size === 0 && selectedDays.size === 0} onClick={clearAll}>
          {t("action.annulla-selezione")}
        </ActionButton>
        <ActionButton variant="tertiary" to="/gestore/calendario/ricorrenza">
          {t("gestore.home.delega-una-fascia")}
        </ActionButton>
      </div>

      {activeDelegations.length > 0 && (
        <section className={g.section}>
          <h2 className={g.heading}>{t("gestore.delegation.active")}</h2>
          {activeDelegations.map((d) => (
            <Row
              key={d.id}
              indicator={t("calendar.legend.delegated").split(" ")[0] ?? ""}
              title={t(kindLabel[d.kind])}
              subtitle={t("gestore.slots", { n: d.includedSlots })}
              controls={
                <ActionButton variant="tertiary" onClick={() => setRevoking({ id: d.id, slots: d.includedSlots })}>
                  {t("action.riprendi-controllo")}
                </ActionButton>
              }
            />
          ))}
        </section>
      )}

      {delegating && <DelegationDialog key={JSON.stringify(delegating)} spec={delegating} tz={tz} fieldName={field?.name} onClose={() => { setDelegating(null); setSelected(new Set()); }} />}
      {external && field && <ExternalDialog slots={selectedSlots} fieldId={field.id} tz={tz} onClose={() => setExternal(false)} onDone={() => { setExternal(false); setSelected(new Set()); }} />}
      {closing && field && (
        <ClosureDialog
          structureId={field.structureId}
          structureName={multiStructure ? field.structureName : undefined}
          tz={tz}
          days={closeDays}
          slotRanges={closeSlotRanges}
          onClose={() => setClosing(false)}
          onDone={() => { setClosing(false); clearAll(); }}
        />
      )}
      {reopening && field && (
        <ReopenDialog
          structureId={field.structureId}
          days={reopenDays}
          slotRanges={reopenSlotRanges}
          reason={reopenReason}
          tz={tz}
          onClose={() => setReopening(false)}
          onDone={() => { setReopening(false); clearAll(); }}
        />
      )}
      {revoking && <RevokeDialog key={revoking.id} delegationId={revoking.id} slots={revoking.slots} onClose={() => setRevoking(null)} />}
    </GestoreFrame>
  );
}
