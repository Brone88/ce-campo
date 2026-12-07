import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { lastDayOf, ReopenDialog } from "./Closure";
import { GK, useAllStructures } from "./hooks";
import { eventHref } from "./eventNav";
import { addDays, calendarHref, formatMonthDay, localParts } from "./time";


/**
 * Trova l'evento esterno nel calendario: l'API non ha una lettura per id, quindi si cerca nel campo e nella finestra
 * indicati dal collegamento (`?campo=&giorno=`) oppure, in mancanza, in tutti i campi della struttura attorno a oggi.
 */
function useExternalEvent(id: string, campo: string | null, giorno: string | null) {
  const structures = useAllStructures();
  const fields = structures.data.flatMap((s) => s.fields.map((f) => ({ id: f.id, name: f.name, structureId: f.structureId, tz: s.structure.timezone })));
  const wanted = campo ? fields.filter((f) => f.id === campo) : fields;
  return useQuery({
    queryKey: [...GK.calendar, "event", id, campo, giorno, wanted.map((f) => f.id).join(",")],
    enabled: wanted.length > 0,
    queryFn: async () => {
      const base = giorno ?? localParts(new Date(), wanted[0]!.tz).date;
      const from = addDays(base, -1);
      const to = giorno ? addDays(base, 1) : addDays(base, 59);
      for (const f of wanted) {
        const cal = await api.gestore.calendar({ fieldId: f.id, structureId: f.structureId, from, to });
        const event = cal.externalEvents.find((e) => e.id === id);
        if (event) return { event, field: f, tz: cal.timezone };
      }
      return null;
    },
  });
}

/** UC20 Stato 2 e UC19: «Evento esterno», «Modifica evento», «Gestisci disdetta» (liberazione). */
export function GestoreEventDetail() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const campo = params.get("campo");
  const giorno = params.get("giorno");
  const q = useExternalEvent(id, campo, giorno);
  const [editing, setEditing] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [reopeningField, setReopeningField] = useState(false);
  const [reopeningStructure, setReopeningStructure] = useState(false);
  // il tipo si fissa al momento della riapertura: dopo il refetch l'evento non c'è più
  // con l'indirizzo del Calendario di quel momento: campo e giorno servono anche quando l'evento non c'è più
  const [freed, setFreed] = useState<{ kind: "closed" | "busy"; href: string; opened: number; series: boolean } | null>(null);
  // eventi di una ricorrenza: si libera solo questa occorrenza o questa e le successive
  const [seriesScope, setSeriesScope] = useState<"one" | "from">("one");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  // la modifica e' stata rifiutata perche' in quell'orario c'e' una prenotazione (il toast finirebbe dietro il dialog)
  const [bookedOver, setBookedOver] = useState(false);

  const found = q.data;
  // Calendario su campo e giorno dell'URL; se mancano, campo e giorno d'inizio dell'evento (nel fuso della struttura)
  const backHref = calendarHref({ campo: campo ?? found?.field.id, giorno: giorno ?? (found ? localParts(found.event.startAt, found.tz).date : null) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["gestore"] });

  const release = useMutation({
    // liberare o togliere una chiusura rende Aperti gli slot liberati per intero: il server lo fa con `open`
    mutationFn: () => api.gestore.deleteExternalEvent(id, { open: true, ...(found?.event.seriesId && seriesScope === "from" ? { series: "from" as const } : {}) }),
    onSuccess: (r) => {
      setFreed({ kind: found?.event.kind === "closed" ? "closed" : "busy", href: backHref, opened: r.openedSlots ?? 0, series: !!found?.event.seriesId && seriesScope === "from" });
      refresh();
    },
    onError: () => toast(t("err.generic")),
  });
  const save = useMutation({
    onMutate: () => setBookedOver(false),
    mutationFn: () => api.gestore.updateExternalEvent(id, { from: localToIso(from), to: localToIso(to), note: note.trim(), ifUnbooked: true, open: true }),
    onSuccess: (r) => {
      setEditing(false);
      refresh();
      // la modifica rilibera l'evento e ne registra uno nuovo: si segue il nuovo id
      if (r.eventId) navigate(found ? eventHref({ id: r.eventId, campo: found.field.id, giorno: localParts(localToIso(from), found.tz).date }) : `/gestore/eventi/${r.eventId}`, { replace: true });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && e.code === "slot_booked") {
        // una prenotazione sta nel nuovo orario: nulla e' stato salvato, il dialog resta coi valori e il calendario si rilegge
        setBookedOver(true);
        refresh();
        return;
      }
      toast(t("err.generic"));
    },
  });

  if (freed) {
    return (
      <GestoreFrame>
        <h1 className={page.title}>{freed.series ? t(freed.kind === "closed" ? "gestore.series.reopened" : "gestore.series.released") : freed.kind === "closed" ? t("gestore.closed.reopened") : t(freed.opened > 0 ? "gestore.release.campo-di-nuovo-libero" : "gestore.release.evento-liberato")}</h1>
        <div className={g.stack}>
          <InfoNote>{t("gestore.release.il-calendario-e-gia-aggiornato")}</InfoNote>
          <ActionButton to={freed.href}>{t("action.apri-calendario")}</ActionButton>
        </div>
      </GestoreFrame>
    );
  }

  if (!found) {
    return (
      <GestoreFrame>
        <BackLink to={backHref}>{t("gestore.calendar.torna-al-calendario")}</BackLink>
        <p className={page.lede} role="status">
          {q.isSuccess || q.isError ? t("gestore.event.notFound") : t("common.loading")}
        </p>
      </GestoreFrame>
    );
  }

  const { event, field, tz } = found;
  // il blocco di una richiesta di spostamento si libera solo rispondendo alla richiesta (il server lo rifiuta comunque)
  const held = event.source === "move_hold";
  const closed = event.kind === "closed" && !held;
  const wide = closed && event.structureWide;
  const inSeries = !!event.seriesId;
  const fromHere = inSeries && seriesScope === "from";
  const scopeChoice = inSeries && (
    <FieldBox label={t("gestore.series.scope.label")} info={t("gestore.series.scope.info")}>
      {(sid) => (
        <div id={sid} role="radiogroup" aria-label={t("gestore.series.scope.label")} aria-describedby={`${sid}-info`} className={g.stack}>
          <ActionButton variant="radio" selected={seriesScope === "one"} disabled={release.isPending} onClick={() => setSeriesScope("one")}>
            {t("gestore.series.scope.one")}
          </ActionButton>
          <ActionButton variant="radio" selected={seriesScope === "from"} disabled={release.isPending} onClick={() => setSeriesScope("from")}>
            {t("gestore.series.scope.from")}
          </ActionButton>
        </div>
      )}
    </FieldBox>
  );
  const origin =
    event.source === "check_no" ? t("gestore.event.origin.checkNo") : event.source === "conflict_report" ? t("gestore.event.origin.conflictReport") : t("gestore.booking.inserito-dal-gestore");
  const a = localParts(event.startAt, tz);
  const b = localParts(event.endAt, tz);
  // un giorno intero può coprire più giorni («24 dicembre – 26 dicembre · tutto il giorno»)
  const lastDate = lastDayOf({ from: event.startAt, to: event.endAt }, tz);
  const dayText = lastDate === a.date ? formatMonthDay(a.date) : `${formatMonthDay(a.date)} – ${formatMonthDay(lastDate)}`;
  // su più giorni senza essere un giorno intero (dati vecchi): «24 dicembre · 18:00 – 25 dicembre · 02:00»
  const spanText = a.date !== lastDate ? `${formatMonthDay(a.date)} · ${a.time} – ${formatMonthDay(b.date)} · ${b.time}` : `${formatMonthDay(a.date)} · ${a.time}–${b.time}`;
  // l'avviso compare solo se il nuovo intervallo libera una parte del vecchio (si confrontano gli istanti, non le stringhe)
  const frees = !!from && !!to && (new Date(localToIso(from)).getTime() > new Date(event.startAt).getTime() || new Date(localToIso(to)).getTime() < new Date(event.endAt).getTime());
  const openEdit = () => {
    setFrom(isoToLocal(event.startAt));
    setTo(isoToLocal(event.endAt));
    setNote(event.note ?? "");
    setBookedOver(false);
    setEditing(true);
  };

  return (
    <GestoreFrame>
      <BackLink to={backHref}>{t("gestore.calendar.torna-al-calendario")}</BackLink>
      <h1 className={page.title}>{held ? t("gestore.move.holdTitle") : wide ? t("gestore.closed.titleStructure") : closed ? t("gestore.closed.title") : t("gestore.booking.evento-esterno")}</h1>
      <div className={g.stack}>
        <FieldBox
          label={t("gestore.booking.dove")}
          value={
            <>
              <span className={g.block}>{field.name}</span>
              <span className={`${g.block} ${g.small}`}>{closed && event.wholeDay ? `${dayText} · ${t("gestore.closed.wholeDay")}` : spanText}</span>
            </>
          }
        />
        {closed ? (
          <FieldBox label={t("gestore.closed.reason")} value={event.note ?? t("action.chiusura")} />
        ) : (
          event.note && <FieldBox label={t("gestore.booking.chi")} value={event.note} />
        )}
        {held ? (
          <>
            <InfoNote>{t("gestore.move.holdInfo")}</InfoNote>
            {event.bookingId && (
              <ActionButton variant="secondary" to={`/gestore/prenotazioni/${event.bookingId}`}>
                {t("gestore.move.holdLink")}
              </ActionButton>
            )}
          </>
        ) : (
          <>
            <FieldBox label={t("gestore.booking.origine")} value={origin} />
            <p className={g.badges}>
              <span className={g.badge}>{closed ? t("gestore.closed.badge") : t("gestore.booking.prenotato-esterno")}</span>
              {inSeries && <span className={g.badge}>{t("gestore.series.badge")}</span>}
            </p>
            <InfoNote>{t("gestore.booking.calendario-sincronizzato-con-agentna")}</InfoNote>
            <InfoNote>{wide ? t("gestore.closed.allFields") : closed ? t("gestore.closed.onlyThisField") : t("gestore.booking.le-operazioni-riguardano-solo-questo")}</InfoNote>
          </>
        )}

        {held ? null : closed ? (
          <>
            {wide ? (
              <ActionButton onClick={() => (setSeriesScope("one"), setReopeningStructure(true))}>{t("action.riapri-la-struttura")}</ActionButton>
            ) : (
              <ActionButton onClick={openEdit}>{t("gestore.closed.edit")}</ActionButton>
            )}
            <ActionButton variant="secondary" onClick={() => (setSeriesScope("one"), setReopeningField(true))}>
              {wide ? t("gestore.closed.reopenOnlyField") : t("gestore.closed.reopen")}
            </ActionButton>
          </>
        ) : !releasing ? (
          <>
            <ActionButton onClick={openEdit}>{t("action.modifica-evento")}</ActionButton>
            <ActionButton variant="secondary" onClick={() => setReleasing(true)}>
              {t("action.gestisci-disdetta")}
            </ActionButton>
          </>
        ) : (
          <section className={g.card}>
            <h2 className={g.cardTitle}>{t("gestore.release.una-disdetta-un-nuovo-spazio")}</h2>
            {scopeChoice}
            <InfoNote>{t("gestore.release.openWarning")}</InfoNote>
            <ActionButton disabled={release.isPending} onClick={() => release.mutate()}>
              {t(fromHere ? "action.libera-da-questa-in-poi" : "action.libera-questo-evento")}
            </ActionButton>
            <ActionButton variant="tertiary" onClick={() => setReleasing(false)}>
              {t("action.annulla")}
            </ActionButton>
          </section>
        )}
      </div>

      {reopeningField && (
        <Dialog
          open
          title={t("gestore.closed.reopenTitle")}
          onClose={() => setReopeningField(false)}
          locked={release.isPending}
          actions={
            <>
              <ActionButton disabled={release.isPending} onClick={() => release.mutate()}>
                {t(fromHere ? "action.rendi-disponibile-da-questa-in-poi" : "gestore.closed.reopen")}
              </ActionButton>
              <ActionButton variant="tertiary" onClick={() => setReopeningField(false)}>
                {t("action.annulla")}
              </ActionButton>
            </>
          }
        >
          <div className={g.stack}>
            <p className={page.lede}>{`${field.name} · ${event.wholeDay ? `${dayText} · ${t("gestore.closed.wholeDay")}` : spanText}`}</p>
            {!wide && scopeChoice}
            <InfoNote>{t("gestore.closed.reopenInfo")}</InfoNote>
            <InfoNote>{t("gestore.release.openWarning")}</InfoNote>
          </div>
        </Dialog>
      )}
      {reopeningStructure && (
        <ReopenDialog
          structureId={field.structureId}
          days={event.wholeDay ? [{ date: a.date, from: event.startAt, to: event.endAt }] : []}
          slotRanges={event.wholeDay ? [] : [{ from: event.startAt, to: event.endAt }]}
          reason={event.note ?? undefined}
          seriesId={event.seriesId}
          tz={tz}
          onClose={() => setReopeningStructure(false)}
          onDone={() => navigate(calendarHref({ campo: field.id, giorno: a.date }))}
        />
      )}
      {editing && (
        <Dialog
          open
          title={closed ? t("gestore.closed.edit") : t("action.modifica-evento")}
          onClose={() => setEditing(false)}
          actions={
            <ActionButton disabled={save.isPending || !from || !to || localToIso(from) >= localToIso(to)} onClick={() => save.mutate()}>
              {t("gestore.event.save")}
            </ActionButton>
          }
        >
          <div className={g.stack}>
            {closed && <InfoNote>{t("gestore.closed.editInfo")}</InfoNote>}
            {frees && <InfoNote>{t("gestore.release.openWarning")}</InfoNote>}
            {bookedOver && (
              <p className={form.error} role="alert">
                {t("gestore.calendar.in-questo-orario-c-e-una-prenotazione")}
              </p>
            )}
            <FieldBox label={t("gestore.channels.dalle")}>
              {(fid) => <FieldInput id={fid} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}
            </FieldBox>
            <FieldBox label={t("gestore.channels.alle")}>
              {(fid) => <FieldInput id={fid} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />}
            </FieldBox>
            <FieldBox label={closed ? t("gestore.closed.reason") : t("gestore.event.note")}>
              {(fid) => <FieldInput id={fid} type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
            </FieldBox>
          </div>
        </Dialog>
      )}
    </GestoreFrame>
  );
}
