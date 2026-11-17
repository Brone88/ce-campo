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
import { DelegationDialog, RevokeDialog } from "./Delegations";
import g from "./Gestore.module.css";
import { GK, useAllStructures } from "./hooks";
import { NotificationDetail, type DetailTarget } from "./NotificationDetail";
import { addDays, dayNumber, formatLongDay, formatMonthDay, localParts, mondayOf, weekdayOf } from "./time";

type Slot = CalendarResponse["slots"][number];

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
    const columns = days.map((d) => ({ id: d, label: week ? `${t(WEEKDAY_KEYS[weekdayOf(d) - 1]!)} ${dayNumber(d)}` : (field?.name ?? d) }));
    const rows = [...times].sort().map((x) => ({ id: x, label: x }));
    return { slotByKey, states, columns, rows };
  }, [cal.data, tz, week, from, anchor, field?.name, t]);

  // la selezione appartiene alla vista corrente
  useEffect(() => setSelected(new Set()), [field?.id, from, to]);

  const selectedSlots = [...selected].flatMap((k) => (grid.slotByKey.has(k) ? [grid.slotByKey.get(k)!] : [])).sort((a, b) => a.startAt.localeCompare(b.startAt));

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
    if (state === "external") {
      const ev = slot.externalEventIds[0];
      if (ev) navigate(`/gestore/eventi/${ev}?campo=${field.id}&giorno=${localParts(slot.startAt, tz).date}`);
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
          <ActionButton variant="secondary" aria-label={t("gestore.prevLabel")} onClick={() => update({ giorno: addDays(anchor, -step) })}>
            <span className={g.navIcon}><Icon name="chevron-left" /></span>
          </ActionButton>
          <p className={g.navLabel}>{rangeLabel}</p>
          <ActionButton variant="secondary" aria-label={t("gestore.nextLabel")} onClick={() => update({ giorno: addDays(anchor, step) })}>
            <span className={g.navIcon}><Icon name="chevron-right" /></span>
          </ActionButton>
        </div>
        <ActionButton variant="secondary" onClick={() => update({ giorno: null })}>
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
          <CalendarGrid columns={grid.columns} rows={grid.rows} states={grid.states} selected={selected} onSelectionChange={setSelected} onOpen={onOpen} />
        )}
      </div>

      <div className={g.stack}>
        <p className={page.lede}>{t("calendar.selected", { n: selected.size })}</p>
        <p className={page.lede}>{t("calendar.hint")}</p>
        <ActionButton disabled={selectedSlots.length === 0} onClick={delegate}>
          {t(selectedSlots.length > 1 ? "action.affida-selezione-a-agentname" : "action.affida-a-agentname")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={selectedSlots.length === 0} onClick={() => setExternal(true)}>
          {t("action.registra-occupazione-esterna")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>
          {t("action.annulla-selezione")}
        </ActionButton>
        <ActionButton variant="secondary" to="/gestore/calendario/ricorrenza">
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
                <ActionButton variant="secondary" onClick={() => setRevoking({ id: d.id, slots: d.includedSlots })}>
                  {t("action.riprendi-controllo")}
                </ActionButton>
              }
            />
          ))}
        </section>
      )}

      {delegating && <DelegationDialog key={JSON.stringify(delegating)} spec={delegating} tz={tz} fieldName={field?.name} onClose={() => { setDelegating(null); setSelected(new Set()); }} />}
      {external && field && <ExternalDialog slots={selectedSlots} fieldId={field.id} tz={tz} onClose={() => setExternal(false)} onDone={() => { setExternal(false); setSelected(new Set()); }} />}
      {revoking && <RevokeDialog key={revoking.id} delegationId={revoking.id} slots={revoking.slots} onClose={() => setRevoking(null)} />}
    </GestoreFrame>
  );
}
