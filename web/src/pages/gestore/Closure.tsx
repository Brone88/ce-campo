import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { addDays, dayNumber, formatDayBadge, formatLongDay, formatMonthDay, localParts } from "./time";

type Range = { from: string; to: string };

/** Giorni interi: un giorno solo prende il giorno per esteso, più giorni di fila si riuniscono in un intervallo. */
export interface WholeDay extends Range {
  date: string;
}

const MAX_BOOKINGS = 5;
const PREVIEW_KEY = ["gestore", "calendar", "closure-preview"] as const;
const withHash = (code: string) => (code.startsWith("#") ? code : `#${code}`);

type Entry = { key: string; sort: string; indicator: string; title: string; subtitle: string };

/** Titolo e sottotitolo di uno o più giorni interi consecutivi. */
function useDaysRow() {
  const t = useCopy();
  return (first: string, last: string): Pick<Entry, "indicator" | "title" | "subtitle"> => {
    if (first === last) return { indicator: formatDayBadge(first), title: formatLongDay(first), subtitle: t("gestore.closure.allDay") };
    // stesso mese: «27–29 NOV»; mesi diversi: «30 NOV – 2 DIC»
    const sameMonth = first.slice(0, 7) === last.slice(0, 7);
    const indicator = sameMonth ? `${dayNumber(first)}–${formatDayBadge(last)}` : `${formatDayBadge(first)} – ${formatDayBadge(last)}`;
    return { indicator, title: `${formatMonthDay(first)} – ${formatMonthDay(last)}`, subtitle: t("gestore.closure.daysAllDay", { n: dayCount(first, last) }) };
  };
}

export const dayCount = (first: string, last: string) => {
  // senza tetto: i giorni si contano dalle date, non scorrendoli
  const ms = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
  return Math.round((ms(last) - ms(first)) / 86_400_000) + 1;
};

/** Ultimo giorno locale di un intervallo di giorni interi: la fine è la chiusura, un minuto prima cade sempre nel giorno giusto. */
export const lastDayOf = (r: Range, tz: string) => localParts(new Date(new Date(r.to).getTime() - 60_000), tz).date;

/** Riga di un intervallo orario: giorno per esteso e «14:00–23:00». */
const timeRow = (r: Range, tz: string): Pick<Entry, "indicator" | "title" | "subtitle"> => {
  const a = localParts(r.from, tz);
  const b = localParts(r.to, tz);
  // un intervallo su più giorni che non è un giorno intero (dati vecchi): si dicono entrambi i giorni
  // la fine è esclusiva: 22:00–00:00 finisce a mezzanotte e resta nello stesso giorno
  if (a.date !== lastDayOf(r, tz)) return { indicator: a.time, title: `${formatMonthDay(a.date)} · ${a.time} – ${formatMonthDay(b.date)} · ${b.time}`, subtitle: "" };
  return { indicator: a.time, title: formatLongDay(a.date), subtitle: `${a.time}–${b.time}` };
};

/** Righe di un elenco di giorni interi e di fasce (condivise da «Chiudi» e «Riapri»): giorni di fila in una riga sola, ordine cronologico. */
function useEntries(tz: string) {
  const daysRow = useDaysRow();
  return (days: WholeDay[], slotRanges: Range[]): Entry[] => {
    const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
    const entries: Entry[] = [];
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      // un giorno intero può già coprire più giorni (evento di più giorni): conta dove finisce
      while (j + 1 < sorted.length && addDays(lastDayOf(sorted[j]!, tz), 1) === sorted[j + 1]!.date) j++;
      entries.push({ key: `d${sorted[i]!.date}`, sort: sorted[i]!.from, ...daysRow(sorted[i]!.date, lastDayOf(sorted[j]!, tz)) });
      i = j + 1;
    }
    for (const r of slotRanges) entries.push({ key: `s${r.from}`, sort: r.from, ...timeRow(r, tz) });
    return entries.sort((a, b) => a.sort.localeCompare(b.sort));
  };
}

interface ClosureDialogProps {
  structureId: string;
  /** Presente solo se il gestore ha più strutture. */
  structureName?: string;
  /** Il campo in vista nel Calendario e i campi attivi della struttura: con più di uno si sceglie tra il campo e tutta la struttura. */
  fieldId: string;
  fieldName: string;
  fieldCount: number;
  tz: string;
  /** Giorni interi selezionati e fasce di slot (già unite, fuori dai giorni interi). */
  days: WholeDay[];
  slotRanges: Range[];
  onClose: () => void;
  onDone: () => void;
}

/**
 * Trello #82 / #118: «Segna chiuso» — chiude negli intervalli scelti il campo in vista o tutta la struttura.
 * Con più di un campo attivo la scelta è nel dialogo (predefinita: solo il campo) e anteprima, titolo, riga informativa e toast la seguono;
 * con un campo solo il dialogo non chiede niente e chiude la struttura senza mandare `fieldId`.
 */
export function ClosureDialog({ structureId, structureName, fieldId, fieldName, fieldCount, tz, days, slotRanges, onClose, onDone }: ClosureDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const buildEntries = useEntries(tz);
  const [note, setNote] = useState("");
  // dopo un rifiuto per prenotazioni cambiate la richiesta e' un'altra: chiave nuova, il vecchio invio non conta piu
  const [idempotencyKey, setKey] = useState(newIdempotencyKey);
  const [changed, setChanged] = useState(false);
  const choice = fieldCount > 1;
  const [scope, setScope] = useState<"field" | "structure">(choice ? "field" : "structure");
  const scopeFieldId = scope === "field" ? fieldId : undefined;
  // cambiando scelta la richiesta e' un'altra: avviso e chiave di idempotenza ripartono
  const chooseScope = (next: "field" | "structure") => {
    if (next === scope || close.isPending) return;
    setScope(next);
    setChanged(false);
    setKey(newIdempotencyKey());
  };

  const ranges: Range[] = [...days.map((d) => ({ from: d.from, to: d.to })), ...slotRanges].sort((a, b) => a.from.localeCompare(b.from));
  const entries = buildEntries(days, slotRanges);

  // l'anteprima non dipende dal motivo: non si rilegge a ogni tasto. La chiave sta sotto «gestore/calendar»: una prenotazione
  // arrivata a dialogo aperto (realtime) la invalida e la conferma resta spenta finché non è riletta. Niente cache oltre il dialogo.
  const preview = useQuery({
    queryKey: [...PREVIEW_KEY, structureId, scopeFieldId ?? null, ranges],
    queryFn: () => api.gestore.previewClosure({ structureId, ranges, ...(scopeFieldId ? { fieldId: scopeFieldId } : {}) }),
    gcTime: 0,
    retry: false,
  });

  const close = useMutation({
    // il token e' letto al clic: il pulsante e' spento mentre l'anteprima si carica o si rilegge
    mutationFn: () => api.gestore.closeStructure({ structureId, ranges, ...(scopeFieldId ? { fieldId: scopeFieldId } : {}), note: note.trim(), ...(preview.data?.previewToken ? { previewToken: preview.data.previewToken } : {}) }, idempotencyKey),
    onSuccess: (r) => {
      const n = r.conflictBookingIds.length;
      toast(r.status === "duplicate" ? t("gestore.release.il-calendario-e-gia-aggiornato") : scopeFieldId ? (n === 0 ? t("gestore.closure.doneField") : n === 1 ? t("gestore.closure.doneFieldCancelledOne") : t("gestore.closure.doneFieldCancelled", { n })) : n === 0 ? t("gestore.closure.done") : n === 1 ? t("gestore.closure.doneCancelledOne") : t("gestore.closure.doneCancelled", { n }));
      // l'anteprima resta com'è: il dialogo sta per chiudersi e rileggerla costerebbe una richiesta in più
      void qc.invalidateQueries({ queryKey: ["gestore"], predicate: (q) => !PREVIEW_KEY.every((k, i) => q.queryKey[i] === k) });
      onDone();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && (e.code === "preview_changed" || e.code === "preview_required")) {
        // le prenotazioni non sono piu quelle mostrate: nulla e' stato scritto, si rilegge l'elenco e si conferma di nuovo
        setChanged(true);
        setKey(newIdempotencyKey());
        void preview.refetch();
        return;
      }
      toast(t("err.generic"));
    },
  });

  const bookings = preview.data?.bookings ?? [];
  const shown = bookings.slice(0, MAX_BOOKINGS);
  const more = bookings.length - shown.length;

  return (
    <Dialog
      open
      title={t(scope === "field" ? "gestore.closure.titleField" : "gestore.closure.title")}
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
          <Row key={e.key} indicator={e.indicator} title={e.title} subtitle={e.subtitle} />
        ))}
        {choice && (
          <FieldBox label={t("gestore.closure.scopeLabel")}>
            {(id) => (
              <div id={id} role="radiogroup" aria-label={t("gestore.closure.scopeLabel")} className={g.stack}>
                <ActionButton variant="radio" selected={scope === "field"} disabled={close.isPending} onClick={() => chooseScope("field")}>
                  {t("gestore.closure.scopeField", { field: fieldName })}
                </ActionButton>
                <ActionButton variant="radio" selected={scope === "structure"} disabled={close.isPending} onClick={() => chooseScope("structure")}>
                  {t("gestore.closure.scopeStructure")}
                </ActionButton>
              </div>
            )}
          </FieldBox>
        )}
        <InfoNote>
          {scope === "field" ? t("gestore.closure.onlyField", { field: fieldName }) : structureName ? t("gestore.closure.allFieldsNamed", { name: structureName }) : t("gestore.closure.allFields")}
        </InfoNote>
        <FieldBox label={t("gestore.closure.noteLabel")}>
          {(id) => <FieldTextarea id={id} maxLength={300} placeholder={t("gestore.closure.notePlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />}
        </FieldBox>
        <h2 className={g.heading}>{t("gestore.closure.previewTitle")}</h2>
        {changed && (
          <p className={form.error} role="alert">
            {t("gestore.closure.previewChanged")}
          </p>
        )}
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
  /** Giorni interi e fasce da riaprire: gli intervalli inviati sono esattamente questi. */
  days: WholeDay[];
  slotRanges: Range[];
  /** Motivo (o motivi uniti da « · ») delle chiusure di tutta la struttura che si riaprono; assente se non c'è. */
  reason?: string;
  /** L'evento fa parte di una ricorrenza: si può scegliere se riaprire solo questa occorrenza o questa e le successive. */
  seriesId?: string | null;
  tz: string;
  onClose: () => void;
  /** Dopo la riapertura (di default chiude il dialogo). */
  onDone?: () => void;
}

/** Trello #82 / #103: «Rendi disponibile la struttura» — usata dal dettaglio di una chiusura di tutta la struttura; toglie la chiusura di tutti i campi negli intervalli scelti. */
export function ReopenDialog({ structureId, days, slotRanges, reason, seriesId, tz, onClose, onDone }: ReopenDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const buildEntries = useEntries(tz);
  const entries = buildEntries(days, slotRanges);
  const ranges: Range[] = [...days.map((d) => ({ from: d.from, to: d.to })), ...slotRanges].sort((a, b) => a.from.localeCompare(b.from));

  const [seriesScope, setSeriesScope] = useState<"one" | "from">("one");
  const fromHere = !!seriesId && seriesScope === "from";

  const reopen = useMutation({
    mutationFn: () => api.gestore.reopenClosure({ structureId, ranges, open: true, ...(fromHere ? { series: "from" as const, seriesId: seriesId! } : {}) }),
    onSuccess: (r) => {
      // niente da riaprire: il calendario era già così
      toast(r.status === "duplicate" ? t("gestore.release.il-calendario-e-gia-aggiornato") : t(fromHere ? "gestore.series.reopened" : "gestore.reopen.done"));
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
            {t(fromHere ? "action.rendi-disponibile-da-questa-in-poi" : "action.riapri-la-struttura")}
          </ActionButton>
          <ActionButton variant="tertiary" onClick={onClose}>
            {t("action.annulla")}
          </ActionButton>
        </>
      }
    >
      <div className={g.stack}>
        {entries.map((e) => (
          <Row key={e.key} indicator={e.indicator} title={e.title} subtitle={e.subtitle} />
        ))}
        {reason && <FieldBox label={t("conflict.reasonLabel")} value={reason} />}
        {seriesId && (
          <FieldBox label={t("gestore.series.scope.label")} info={t("gestore.series.scope.info")}>
            {(sid) => (
              <div id={sid} role="radiogroup" aria-label={t("gestore.series.scope.label")} aria-describedby={`${sid}-info`} className={g.stack}>
                <ActionButton variant="radio" selected={seriesScope === "one"} disabled={reopen.isPending} onClick={() => setSeriesScope("one")}>
                  {t("gestore.series.scope.one")}
                </ActionButton>
                <ActionButton variant="radio" selected={seriesScope === "from"} disabled={reopen.isPending} onClick={() => setSeriesScope("from")}>
                  {t("gestore.series.scope.from")}
                </ActionButton>
              </div>
            )}
          </FieldBox>
        )}
        <InfoNote>{t("gestore.reopen.info")}</InfoNote>
        <InfoNote>{t("gestore.release.openWarning")}</InfoNote>
        <InfoNote>{t("gestore.closure.allFields")}</InfoNote>
      </div>
    </Dialog>
  );
}
