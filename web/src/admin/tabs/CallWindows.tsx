import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CallWindowsInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type CallWindowsView } from "../api";
import { minutesToTime, timeToMinutes } from "../format";
import { Badge, Card, ErrorBox, ui } from "../ui";

interface Range {
  start: string;
  end: string;
}
interface Day {
  enabled: boolean;
  ranges: Range[];
}
interface Exception extends Range {
  date: string;
  /** Vero = apertura straordinaria (con orari), falso = chiusura straordinaria. */
  enabled: boolean;
  note: string;
}

const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const DEFAULT_RANGE: Range = { start: "09:00", end: "19:00" };
const NEW_EXCEPTION: Exception = { date: "", start: "09:00", end: "19:00", enabled: false, note: "" };
const dayKey = (d: number) => `adm.day.${d}` as CopyKey;

export function toEditor(view: CallWindowsView): { days: Record<number, Day>; exceptions: Exception[] } {
  const days: Record<number, Day> = {};
  for (const d of DAYS) {
    const ws = view.windows.filter((w) => w.dayOfWeek === d).sort((a, b) => a.startMinute - b.startMinute);
    days[d] = ws.length > 0 ? { enabled: true, ranges: ws.map((w) => ({ start: minutesToTime(w.startMinute), end: minutesToTime(w.endMinute) })) } : { enabled: false, ranges: [{ ...DEFAULT_RANGE }] };
  }
  return {
    days,
    exceptions: view.exceptions.map((e) => ({ date: e.date, start: minutesToTime(e.startMinute), end: minutesToTime(e.endMinute), enabled: e.enabled, note: e.note ?? "" })),
  };
}

type Parsed = { ok: true; value: CallWindowsInput } | { ok: false; error: "days" | "hours" };

/** Valida l'editor e lo converte nel corpo di PUT call-windows (al massimo due fasce al giorno, senza sovrapposizioni). */
export function fromEditor(days: Record<number, Day>, exceptions: Exception[]): Parsed {
  const windows: CallWindowsInput["windows"] = [];
  const enabled = DAYS.filter((d) => days[d]!.enabled);
  if (enabled.length === 0) return { ok: false, error: "days" };
  for (const d of enabled) {
    const rs = days[d]!.ranges.map((r) => ({ s: timeToMinutes(r.start), e: timeToMinutes(r.end) })).sort((a, b) => a.s - b.s);
    if (rs.length === 0 || rs.length > 2) return { ok: false, error: "hours" };
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i]!;
      if (!(r.s >= 0 && r.e > r.s && r.e <= 1440) || (i > 0 && r.s < rs[i - 1]!.e)) return { ok: false, error: "hours" };
      windows.push({ dayOfWeek: d, startMinute: r.s, endMinute: r.e });
    }
  }
  const ex: CallWindowsInput["exceptions"] = [];
  for (const e of exceptions) {
    const s = timeToMinutes(e.start);
    const en = timeToMinutes(e.end);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || !(s >= 0 && en > s)) return { ok: false, error: "hours" };
    ex.push({ date: e.date, startMinute: s, endMinute: en, enabled: e.enabled, note: e.note.trim() || null });
  }
  return { ok: true, value: { windows, exceptions: ex } };
}

/** Tab «Reperibilità»: fasce di chiamata del telefono fallback (Europe/Rome). */
export function CallWindows({ structureId, view }: { structureId: string; view: CallWindowsView }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const initial = toEditor(view);
  const [days, setDays] = useState(initial.days);
  const [exceptions, setExceptions] = useState(initial.exceptions);
  const [error, setError] = useState<"days" | "hours" | null>(null);
  /** Eccezione in modifica nel modale: indice, "new" per una nuova, null = chiuso. */
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Exception>(NEW_EXCEPTION);

  const save = useMutation({
    mutationFn: (body: CallWindowsInput) => adminApi.setCallWindows(structureId, body),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin"] });
      toast(t("adm.cw.saved"));
    },
  });

  const patchDay = (d: number, p: Partial<Day>) => setDays({ ...days, [d]: { ...days[d]!, ...p } });
  const setRange = (d: number, i: number, p: Partial<Range>) => patchDay(d, { ranges: days[d]!.ranges.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const copyMonday = () => setDays(Object.fromEntries(DAYS.map((d) => [d, d >= 2 && d <= 5 ? { enabled: days[1]!.enabled, ranges: days[1]!.ranges.map((r) => ({ ...r })) } : days[d]!])));

  const submit = () => {
    const parsed = fromEditor(days, exceptions);
    if (!parsed.ok) return setError(parsed.error);
    setError(null);
    save.mutate(parsed.value);
  };

  const openException = (i: number | "new") => {
    setEditing(i);
    setDraft(i === "new" ? { ...NEW_EXCEPTION } : { ...exceptions[i]! });
  };
  const draftValid = /^\d{4}-\d{2}-\d{2}$/.test(draft.date) && (!draft.enabled || (timeToMinutes(draft.start) >= 0 && timeToMinutes(draft.end) > timeToMinutes(draft.start)));
  const saveException = (e: FormEvent) => {
    e.preventDefault();
    if (!draftValid || editing === null) return;
    // la chiusura non ha orari propri: si conserva un intervallo valido per il vincolo del server
    const value = draft.enabled ? draft : { ...draft, start: NEW_EXCEPTION.start, end: NEW_EXCEPTION.end };
    setExceptions(editing === "new" ? [...exceptions, value] : exceptions.map((x, j) => (j === editing ? value : x)));
    setEditing(null);
  };

  return (
    <Card
      title={t("adm.cw.title")}
      info={
        <>
          {t("adm.cw.note")}
          <br />
          <br />
          {t("adm.cw.noteFallback")}
        </>
      }
    >
      <p>
        <Badge>{t("adm.cw.badge")}</Badge>
      </p>
      <FieldBox label={t("adm.cw.channel")}>
        {(id) => (
          <FieldSelect id={id} value="phone" onChange={() => undefined}>
            <option value="phone">{t("adm.cw.channelPhone")}</option>
          </FieldSelect>
        )}
      </FieldBox>
      <div className={ui.dayList}>
        {DAYS.map((d) => {
          const day = days[d]!;
          return (
            <div key={d} className={ui.dayRow}>
              <label className={ui.dayName}>
                <input type="checkbox" checked={day.enabled} onChange={(e) => patchDay(d, { enabled: e.target.checked })} /> {t(dayKey(d))}
              </label>
              {day.ranges.map((r, i) => (
                <span key={i} className={ui.dayRange}>
                  {i > 0 && (
                    <ActionButton variant="tertiary" size="xs" onClick={() => patchDay(d, { ranges: day.ranges.filter((_, j) => j !== i) })}>
                      {t("adm.cw.removeRange")}
                    </ActionButton>
                  )}
                  <FieldInput type="time" aria-label={t("adm.cw.start", { name: t(dayKey(d)) })} value={r.start} disabled={!day.enabled} onChange={(e) => setRange(d, i, { start: e.target.value })} />
                  <span aria-hidden="true">—</span>
                  <FieldInput type="time" aria-label={t("adm.cw.end", { name: t(dayKey(d)) })} value={r.end} disabled={!day.enabled} onChange={(e) => setRange(d, i, { end: e.target.value })} />
                </span>
              ))}
              {day.enabled && day.ranges.length < 2 && (
                <ActionButton variant="tertiary" size="xs" onClick={() => patchDay(d, { ranges: [...day.ranges, { start: "16:00", end: "19:00" }] })}>
                  {t("adm.cw.addRange")}
                </ActionButton>
              )}
            </div>
          );
        })}
      </div>
      {exceptions.length > 0 && (
        <ul className={ui.list}>
          {exceptions.map((e, i) => (
            <li key={`${e.date}-${i}`}>
              {[e.date, e.enabled ? `${t("adm.cw.exOpen")} ${e.start}–${e.end}` : t("adm.cw.exClosed"), e.note].filter((v) => v !== "").join(" · ")}{" "}
              <ActionButton variant="tertiary" size="xs" onClick={() => openException(i)}>
                {t("adm.edit")}
              </ActionButton>{" "}
              <ActionButton variant="tertiary" size="xs" onClick={() => setExceptions(exceptions.filter((_, j) => j !== i))}>
                {t("adm.cw.removeException")}
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
      {error && <ErrorBox>{error === "days" ? t("adm.cw.errDays") : t("adm.cw.errHours")}</ErrorBox>}
      <div className={ui.actions}>
        <ActionButton variant="tertiary" size="xs" onClick={copyMonday}>
          {t("adm.cw.copyMonday")}
        </ActionButton>
        <ActionButton variant="tertiary" size="xs" onClick={() => openException("new")}>
          {t("adm.cw.addException")}
        </ActionButton>
        <ActionButton size="sm" onClick={submit} disabled={save.isPending}>
          {t("adm.cw.save")}
        </ActionButton>
      </div>

      <Dialog
        open={editing !== null}
        title={t("adm.cw.exTitle")}
        onClose={() => setEditing(null)}
        actions={
          <ActionButton size="sm" block type="submit" form="admin-exception-form" disabled={!draftValid}>
            {t("adm.cw.exSave")}
          </ActionButton>
        }
      >
        <form id="admin-exception-form" onSubmit={saveException} className={ui.stack}>
          <FieldBox label={t("adm.cw.exDate")}>{(id) => <FieldInput id={id} type="date" required value={draft.date} onChange={(ev) => setDraft({ ...draft, date: ev.target.value })} />}</FieldBox>
          <FieldBox label={t("adm.cw.exType")}>
            {(id) => (
              <FieldSelect id={id} value={draft.enabled ? "open" : "closed"} onChange={(ev) => setDraft({ ...draft, enabled: ev.target.value === "open" })}>
                <option value="closed">{t("adm.cw.exClosed")}</option>
                <option value="open">{t("adm.cw.exOpen")}</option>
              </FieldSelect>
            )}
          </FieldBox>
          {draft.enabled && (
            <div className={ui.formGrid}>
              <FieldBox label={t("adm.wz.from")}>{(id) => <FieldInput id={id} type="time" value={draft.start} onChange={(ev) => setDraft({ ...draft, start: ev.target.value })} />}</FieldBox>
              <FieldBox label={t("adm.wz.to")}>{(id) => <FieldInput id={id} type="time" value={draft.end} onChange={(ev) => setDraft({ ...draft, end: ev.target.value })} />}</FieldBox>
            </div>
          )}
          <FieldBox label={t("adm.cw.exNote")}>{(id) => <FieldInput id={id} maxLength={200} value={draft.note} onChange={(ev) => setDraft({ ...draft, note: ev.target.value })} />}</FieldBox>
        </form>
      </Dialog>
    </Card>
  );
}
