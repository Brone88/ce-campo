import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarGrid, cellKey, type CellState } from "../../components/CalendarGrid/CalendarGrid";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type AvailabilitySlot } from "../api";
import { formatDateTime, formatTime, isoDate } from "../format";
import { Card, LoadError, Loading, ui } from "../ui";

const STATE_MAP: Record<string, CellState> = {
  UNKNOWN: "unknown",
  CHECKING: "unknown",
  VERIFIED_FREE: "open",
  DELEGATED_FREE: "open",
  BOOKED: "service",
  EXTERNAL_BUSY: "external",
  CLOSED: "closed",
  CONFLICT_REPORTED: "conflict",
};
const ALL_STATES = ["UNKNOWN", "CHECKING", "VERIFIED_FREE", "EXTERNAL_BUSY", "MOVE_PENDING", "CLOSED", "BOOKED", "CONFLICT_REPORTED"] as const;
// DELEGATED_FREE può comparire ancora nei dati grezzi (osservazioni precedenti alla migrazione): si legge «Aperto»
const stateKey = (s: string) => `adm.av.${s === "DELEGATED_FREE" ? "VERIFIED_FREE" : s}` as CopyKey;

/** Un blocco di spostamento è EXTERNAL_BUSY con `moveHold`: ha il suo stato di cella e la sua voce. */
const slotState = (s: AvailabilitySlot) => (s.moveHold && s.state === "EXTERNAL_BUSY" ? "MOVE_PENDING" : s.state);

/** Tab «Disponibilità»: sola lettura dei `slot_states` (nessuna azione di scrittura). */
export function Availability({ structureId }: { structureId: string }) {
  const t = useCopy();
  const [date, setDate] = useState(() => isoDate(new Date()));
  const q = useQuery({ queryKey: ["admin", "availability", structureId, date], queryFn: () => adminApi.availability(structureId, date) });
  const data = q.data;
  const tz = data?.timezone ?? "Europe/Rome";

  const grid = useMemo(() => {
    if (!data) return null;
    const rows = new Map<string, string>();
    const states: Record<string, CellState> = {};
    for (const f of data.fields) {
      for (const s of f.slots) {
        rows.set(s.startAt, `${formatTime(s.startAt, tz)}–${formatTime(s.endAt, tz)}`);
        states[cellKey(f.fieldId, s.startAt)] = (slotState(s) === "MOVE_PENDING" ? "move" : STATE_MAP[s.state]) ?? "unknown";
      }
    }
    return {
      columns: data.fields.map((f) => ({ id: f.fieldId, label: t("adm.av.fieldLabel", { name: f.fieldName, n: f.footballType }) })),
      rows: [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, label]) => ({ id, label })),
      states,
    };
  }, [data, tz, t]);

  const empty = data ? data.latestObservations.length === 0 && data.fields.every((f) => f.slots.every((s) => s.state === "UNKNOWN")) : false;

  return (
    <div className={ui.stack}>
      <Card>
        <div className={ui.filterbar}>
          <FieldBox label={t("adm.av.date")}>{(id) => <FieldInput id={id} type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />}</FieldBox>
        </div>
        {q.isPending && <Loading />}
        {q.isError && <LoadError onRetry={() => void q.refetch()} />}
        {data && grid && (
          <>
            {empty && <p className={ui.empty}>{t("adm.av.empty")}</p>}
            <ul className={ui.legend}>
              {ALL_STATES.map((s) => (
                <li key={s} className={ui.legendItem}>
                  {t(stateKey(s))}
                </li>
              ))}
            </ul>
            {grid.columns.length > 0 && grid.rows.length > 0 && (
              <CalendarGrid columns={grid.columns} rows={grid.rows} states={grid.states} readOnly showLegend={false} label={t("adm.av.grid")} />
            )}
            <h3 className={ui.cardTitle}>{t("adm.av.detail")}</h3>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.av.colResource")}</th>
                    <th>{t("adm.av.colSlot")}</th>
                    <th>{t("adm.av.colData")}</th>
                    <th>{t("adm.av.colSource")}</th>
                    <th>{t("adm.av.colLast")}</th>
                    <th className={ui.num}>{t("adm.av.colVersion")}</th>
                    <th>{t("adm.av.colBooking")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.fields.flatMap((f) =>
                    f.slots.map((s) => (
                      <tr key={`${f.fieldId}${s.startAt}`}>
                        <td>{t("adm.av.fieldLabel", { name: f.fieldName, n: f.footballType })}</td>
                        <td>{`${formatTime(s.startAt, tz)}–${formatTime(s.endAt, tz)}`}</td>
                        <td>{t(stateKey(slotState(s)))}</td>
                        <td>{s.source === "booking" ? t("adm.av.sourceBooking") : s.source === "external_event" ? t("adm.av.sourceExternal") : (s.source ?? t("adm.none"))}</td>
                        <td>{s.declaredAt ? formatDateTime(s.declaredAt, tz) : t("adm.none")}</td>
                        <td className={ui.num}>{s.version ?? t("adm.none")}</td>
                        <td>{s.bookingCode ?? t("adm.none")}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
            <h3 className={ui.cardTitle}>{t("adm.av.latest")}</h3>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.av.colResource")}</th>
                    <th>{t("adm.av.colSource")}</th>
                    <th>{t("adm.av.colLast")}</th>
                    <th>{t("adm.av.colData")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.latestObservations.map((o, i) => (
                    <tr key={i}>
                      <td>{`${o.fieldName} · ${formatDateTime(o.startAt, tz)}`}</td>
                      <td>{o.source}</td>
                      <td>{formatDateTime(o.at, tz)}</td>
                      <td>{t(stateKey(o.state))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className={ui.small}>{t("adm.av.small")}</p>
      </Card>
      <InfoNote>
        <b>{t("adm.av.noteTitle")}</b> {t("adm.av.noteBody")}
      </InfoNote>
    </div>
  );
}
