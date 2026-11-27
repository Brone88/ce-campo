import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, newIdempotencyKey } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { addDays, formatLongDay, formatMonthDay, localParts } from "./time";

type Range = { from: string; to: string };

/** Giorni interi: un giorno solo prende il giorno per esteso, più giorni di fila si riuniscono in un intervallo. */
export interface WholeDay extends Range {
  date: string;
}

const MAX_BOOKINGS = 5;
/** Limiti del server (domain/closure.ts): intervalli per chiusura e giorni dal primo inizio all'ultima fine. */
export const CLOSURE_MAX_RANGES = 31;
export const CLOSURE_MAX_SPAN_DAYS = 62;

/** Quale limite supera la richiesta (la durata prevale sul numero); null se rientra. */
export function closureLimit(ranges: Range[]): "ranges" | "span" | null {
  if (ranges.length === 0) return null;
  const start = Math.min(...ranges.map((r) => new Date(r.from).getTime()));
  const end = Math.max(...ranges.map((r) => new Date(r.to).getTime()));
  if (end - start > CLOSURE_MAX_SPAN_DAYS * 86_400_000) return "span";
  return ranges.length > CLOSURE_MAX_RANGES ? "ranges" : null;
}
const withHash = (code: string) => (code.startsWith("#") ? code : `#${code}`);

type Entry = { key: string; sort: string; title: string; subtitle: string };

/** Titolo e sottotitolo di uno o più giorni interi consecutivi. */
function useDaysRow() {
  const t = useCopy();
  return (first: string, last: string): Pick<Entry, "title" | "subtitle"> =>
    first === last
      ? { title: formatLongDay(first), subtitle: t("gestore.closure.allDay") }
      : { title: `${formatMonthDay(first)} – ${formatMonthDay(last)}`, subtitle: t("gestore.closure.daysAllDay", { n: dayCount(first, last) }) };
}

const dayCount = (first: string, last: string) => {
  let n = 1;
  for (let d = first; d !== last && n < 400; d = addDays(d, 1)) n++;
  return n;
};

/** Riga di un intervallo orario: giorno per esteso e «14:00–23:00». */
const timeRow = (r: Range, tz: string): Pick<Entry, "title" | "subtitle"> => {
  const a = localParts(r.from, tz);
  const b = localParts(r.to, tz);
  return { title: formatLongDay(a.date), subtitle: `${a.time}–${b.time}` };
};

interface ClosureDialogProps {
  structureId: string;
  /** Presente solo se il gestore ha più strutture. */
  structureName?: string;
  tz: string;
  /** Giorni interi selezionati e fasce di slot (già unite, fuori dai giorni interi). */
  days: WholeDay[];
  slotRanges: Range[];
  onClose: () => void;
  onDone: () => void;
}

/** Trello #82: «Segna chiuso» — chiude tutti i campi della struttura negli intervalli scelti. */
export function ClosureDialog({ structureId, structureName, tz, days, slotRanges, onClose, onDone }: ClosureDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const daysRow = useDaysRow();
  const [note, setNote] = useState("");
  const [idempotencyKey] = useState(newIdempotencyKey);

  const sortedDays = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const ranges: Range[] = [...sortedDays.map((d) => ({ from: d.from, to: d.to })), ...slotRanges].sort((a, b) => a.from.localeCompare(b.from));

  // righe in ordine cronologico: i giorni di fila diventano una riga sola
  const entries: Entry[] = [];
  for (let i = 0; i < sortedDays.length; ) {
    let j = i;
    while (j + 1 < sortedDays.length && addDays(sortedDays[j]!.date, 1) === sortedDays[j + 1]!.date) j++;
    entries.push({ key: `d${sortedDays[i]!.date}`, sort: sortedDays[i]!.from, ...daysRow(sortedDays[i]!.date, sortedDays[j]!.date) });
    i = j + 1;
  }
  for (const r of slotRanges) entries.push({ key: `s${r.from}`, sort: r.from, ...timeRow(r, tz) });
  entries.sort((a, b) => a.sort.localeCompare(b.sort));

  // l'anteprima non dipende dal motivo: non si rilegge a ogni tasto
  const preview = useQuery({
    queryKey: ["closure-preview", structureId, ranges],
    queryFn: () => api.gestore.previewClosure({ structureId, ranges }),
    retry: false,
  });

  const close = useMutation({
    mutationFn: () => api.gestore.closeStructure({ structureId, ranges, note: note.trim() }, idempotencyKey),
    onSuccess: (r) => {
      const n = r.conflictBookingIds.length;
      toast(n === 0 ? t("gestore.closure.done") : n === 1 ? t("gestore.closure.doneCancelledOne") : t("gestore.closure.doneCancelled", { n }));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      onDone();
    },
    onError: () => toast(t("err.generic")),
  });

  const bookings = preview.data?.bookings ?? [];
  const shown = bookings.slice(0, MAX_BOOKINGS);
  const more = bookings.length - shown.length;

  return (
    <Dialog
      open
      title={t("gestore.closure.title")}
      onClose={onClose}
      locked={close.isPending}
      actions={
        <>
          <ActionButton disabled={!preview.isSuccess || preview.isFetching || close.isPending} onClick={() => close.mutate()}>
            {t("action.conferma-chiusura")}
          </ActionButton>
          <ActionButton variant="tertiary" onClick={onClose}>
            {t("action.annulla")}
          </ActionButton>
        </>
      }
    >
      <div className={g.stack}>
        {entries.map((e) => (
          <Row key={e.key} indicator={t("calendar.legend.closed").split(" ")[0] ?? ""} title={e.title} subtitle={e.subtitle} />
        ))}
        <InfoNote>{structureName ? t("gestore.closure.allFieldsNamed", { name: structureName }) : t("gestore.closure.allFields")}</InfoNote>
        <FieldBox label={t("gestore.closure.noteLabel")}>
          {(id) => <FieldTextarea id={id} maxLength={300} placeholder={t("gestore.closure.notePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />}
        </FieldBox>
        <h2 className={g.heading}>{t("gestore.closure.previewTitle")}</h2>
        {preview.isPending || preview.isFetching ? (
          <p className={page.lede} role="status">
            {t("common.loading")}
          </p>
        ) : preview.isError ? (
          <p className={page.lede}>{t("gestore.closure.previewError")}</p>
        ) : bookings.length === 0 ? (
          <p className={page.lede}>{t("gestore.closure.previewEmpty")}</p>
        ) : (
          <>
            {shown.map((b) => {
              const a = localParts(b.startAt, tz);
              const e = localParts(b.endAt, tz);
              return <Row key={b.id} indicator={a.time} title={`${withHash(b.code)} · ${b.fieldName}`} subtitle={`${formatLongDay(a.date)} · ${a.time}–${e.time}`} />;
            })}
            {more > 0 && <p className={g.small}>{more === 1 ? t("gestore.closure.moreOne") : t("gestore.closure.more", { n: more })}</p>}
            <InfoNote>{bookings.length === 1 ? t("gestore.closure.warningOne") : t("gestore.closure.warning")}</InfoNote>
          </>
        )}
      </div>
    </Dialog>
  );
}

interface ReopenDialogProps {
  structureId: string;
  event: { startAt: string; endAt: string; note: string | null; wholeDay: boolean };
  tz: string;
  onClose: () => void;
  /** Dopo la riapertura (di default chiude il dialogo). */
  onDone?: () => void;
}

/** Trello #82: «Riapri la struttura» — toglie la chiusura di tutti i campi nell'intervallo dell'evento. */
export function ReopenDialog({ structureId, event, tz, onClose, onDone }: ReopenDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const daysRow = useDaysRow();

  const a = localParts(event.startAt, tz);
  const b = localParts(event.endAt, tz);
  // la fine di un giorno intero è l'ultima fascia: un minuto prima cade sempre nello stesso giorno locale
  const last = localParts(new Date(new Date(event.endAt).getTime() - 60_000), tz).date;
  const row = event.wholeDay ? daysRow(a.date, last) : { title: formatLongDay(a.date), subtitle: `${a.time}–${b.time}` };

  const reopen = useMutation({
    mutationFn: () => api.gestore.reopenClosure({ structureId, from: event.startAt, to: event.endAt }),
    onSuccess: () => {
      toast(t("gestore.reopen.done"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      (onDone ?? onClose)();
    },
    onError: () => toast(t("err.generic")),
  });

  return (
    <Dialog
      open
      title={t("gestore.reopen.title")}
      onClose={onClose}
      locked={reopen.isPending}
      actions={
        <>
          <ActionButton disabled={reopen.isPending} onClick={() => reopen.mutate()}>
            {t("action.riapri-la-struttura")}
          </ActionButton>
          <ActionButton variant="tertiary" onClick={onClose}>
            {t("action.annulla")}
          </ActionButton>
        </>
      }
    >
      <div className={g.stack}>
        <Row indicator={t("calendar.legend.closed").split(" ")[0] ?? ""} title={row.title} subtitle={row.subtitle} />
        {event.note && <FieldBox label={t("conflict.reasonLabel")} value={event.note} />}
        <InfoNote>{t("gestore.reopen.info")}</InfoNote>
      </div>
    </Dialog>
  );
}
