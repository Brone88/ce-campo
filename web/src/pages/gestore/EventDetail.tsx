import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { GK, useAllStructures } from "./hooks";
import { addDays, formatMonthDay, localParts } from "./time";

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
  const [freed, setFreed] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");

  const found = q.data;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["gestore"] });

  const release = useMutation({
    mutationFn: () => api.gestore.deleteExternalEvent(id),
    onSuccess: () => {
      setFreed(true);
      refresh();
    },
    onError: () => toast(t("err.generic")),
  });
  const save = useMutation({
    mutationFn: () => api.gestore.updateExternalEvent(id, { from: localToIso(from), to: localToIso(to), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (r) => {
      setEditing(false);
      refresh();
      // la modifica rilibera l'evento e ne registra uno nuovo: si segue il nuovo id
      if (r.eventId) navigate(`/gestore/eventi/${r.eventId}${found ? `?campo=${found.field.id}&giorno=${localParts(localToIso(from), found.tz).date}` : ""}`, { replace: true });
    },
    onError: () => toast(t("err.generic")),
  });

  if (freed) {
    return (
      <GestoreFrame>
        <h1 className={page.title}>{t("gestore.release.campo-di-nuovo-libero")}</h1>
        <div className={g.stack}>
          <InfoNote>{t("gestore.release.il-calendario-e-gia-aggiornato")}</InfoNote>
          <ActionButton to="/gestore/calendario">{t("action.apri-calendario")}</ActionButton>
        </div>
      </GestoreFrame>
    );
  }

  if (!found) {
    return (
      <GestoreFrame>
        <p className={page.lede} role="status">
          {q.isSuccess || q.isError ? t("gestore.event.notFound") : t("common.loading")}
        </p>
      </GestoreFrame>
    );
  }

  const { event, field, tz } = found;
  // il blocco di una richiesta di spostamento si libera solo rispondendo alla richiesta (il server lo rifiuta comunque)
  const held = event.source === "move_hold";
  const a = localParts(event.startAt, tz);
  const b = localParts(event.endAt, tz);
  const openEdit = () => {
    setFrom(isoToLocal(event.startAt));
    setTo(isoToLocal(event.endAt));
    setNote(event.note ?? "");
    setEditing(true);
  };

  return (
    <GestoreFrame>
      <h1 className={page.title}>{held ? t("gestore.move.holdTitle") : t("gestore.booking.evento-esterno")}</h1>
      <div className={g.stack}>
        <FieldBox
          label={t("gestore.booking.dove")}
          value={
            <>
              <span className={g.block}>{field.name}</span>
              <span className={`${g.block} ${g.small}`}>{`${formatMonthDay(a.date)} · ${a.time}–${b.time}`}</span>
            </>
          }
        />
        {event.note && <FieldBox label={t("gestore.booking.chi")} value={event.note} />}
        {held ? (
          <InfoNote>{t("gestore.move.holdInfo")}</InfoNote>
        ) : (
          <>
            <FieldBox label={t("gestore.booking.origine")} value={t("gestore.booking.inserito-dal-gestore")} />
            <p className={g.badges}>
              <span className={g.badge}>{t("gestore.booking.prenotato-esterno")}</span>
            </p>
            <InfoNote>{t("gestore.booking.calendario-sincronizzato-con-agentna")}</InfoNote>
            <InfoNote>{t("gestore.booking.le-operazioni-riguardano-solo-questo")}</InfoNote>
          </>
        )}

        {held ? null : !releasing ? (
          <>
            <ActionButton onClick={openEdit}>{t("action.modifica-evento")}</ActionButton>
            <ActionButton variant="secondary" onClick={() => setReleasing(true)}>
              {t("action.gestisci-disdetta")}
            </ActionButton>
          </>
        ) : (
          <section className={g.card}>
            <h2 className={g.cardTitle}>{t("gestore.release.una-disdetta-un-nuovo-spazio")}</h2>
            <ActionButton disabled={release.isPending} onClick={() => release.mutate()}>
              {t("action.libera-questo-evento")}
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => setReleasing(false)}>
              {t("action.e-un-altro-evento")}
            </ActionButton>
          </section>
        )}
      </div>

      {editing && (
        <Dialog
          open
          title={t("action.modifica-evento")}
          onClose={() => setEditing(false)}
          actions={
            <ActionButton disabled={save.isPending || !from || !to || localToIso(from) >= localToIso(to)} onClick={() => save.mutate()}>
              {t("gestore.event.save")}
            </ActionButton>
          }
        >
          <div className={g.stack}>
            <FieldBox label={t("gestore.channels.dalle")}>
              {(fid) => <FieldInput id={fid} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}
            </FieldBox>
            <FieldBox label={t("gestore.channels.alle")}>
              {(fid) => <FieldInput id={fid} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />}
            </FieldBox>
            <FieldBox label={t("gestore.event.note")}>
              {(fid) => <FieldInput id={fid} type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
            </FieldBox>
          </div>
        </Dialog>
      )}
    </GestoreFrame>
  );
}
