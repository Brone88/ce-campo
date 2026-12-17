import { useRef, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { useFeatures } from "../../config/ConfigProvider";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { isoToLocal, localToIso } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** «Sposta la partita»: nuovo giorno e ora sullo stesso campo, richiesta alla struttura. La prenotazione resta com'è finché non risponde. */
export function MoveRequest() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { bookingId = "" } = useParams();
  const enabled = useFeatures().moveRequests;
  const query = useQuery({ queryKey: ["bookings", bookingId], queryFn: async () => (await api.player.booking(bookingId)).booking, enabled });
  const b = query.data;

  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // una chiave per tentativo, riusata nei retry: un doppio tocco non manda due richieste
  const key = useRef(newIdempotencyKey());
  const touch = () => {
    key.current = newIdempotencyKey();
    setError(null);
  };

  const [startDay = "", startTime = ""] = b ? isoToLocal(b.startAt).split("T") : [];
  const dayValue = day ?? startDay;
  const timeValue = time ?? startTime;
  const when = dayValue && timeValue ? `${dayValue}T${timeValue}` : "";
  const chosen = when !== "" ? new Date(when).getTime() : NaN;
  // il minuto dell'orario attuale: scegliere lo stesso orario non e' uno spostamento
  const sameSlot = b !== undefined && !Number.isNaN(chosen) && Math.floor(chosen / 60_000) === Math.floor(new Date(b.startAt).getTime() / 60_000);
  const valid = !Number.isNaN(chosen) && chosen > Date.now() && !sameSlot;

  const send = useMutation({
    mutationFn: () => api.player.requestMove(bookingId, { startAt: localToIso(when), ...(note.trim() ? { note: note.trim() } : {}) }, key.current),
    onSuccess: () => {
      toast(t("player.move.sent"));
      void qc.invalidateQueries({ queryKey: ["bookings"] });
      navigate(`/storico/${bookingId}`, { replace: true });
    },
    onError: (e) => {
      const code = errorCode(e);
      if (code === "slot_not_free") setError(t("player.move.slotTaken"));
      else if (code === "request_pending") setError(t("player.move.alreadyPending"));
      else if (code === "same_slot") setError(t("player.move.sameSlot"));
      else if (code === "start_in_past" || code === "invalid_start") setError(t("form.invalidDate"));
      else if (code === "start_not_aligned") setError(t("form.startNotAligned"));
      else if (code === "outside_hours") setError(t("form.outsideHours"));
      else if (code === "booking_not_active" || code === "disabled") toast(t("player.move.notActive"));
      else toast(t("err.generic"));
      if (code === "request_pending" || code === "booking_not_active") void qc.invalidateQueries({ queryKey: ["bookings"] });
    },
  });

  // funzione spenta: nessuna pagina da mostrare
  if (!enabled) return <Navigate to={`/storico/${bookingId}`} replace />;
  if (!b) {
    return (
      <PlayerFrame>
        <p className={styles.lede} role="status">
          {query.isError ? t("err.generic") : t("common.loading")}
        </p>
      </PlayerFrame>
    );
  }

  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{t("player.move.title")}</h1>
        <p className={styles.lede}>{`${b.code} · ${b.structureName} · ${b.fieldName}`}</p>
      </section>
      <form
        className={form.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !send.isPending) send.mutate();
        }}
      >
        <div className={form.pair}>
          <FieldBox label={t("player.move.day")}>
            {(id) => <FieldInput id={id} type="date" value={dayValue} onChange={(e) => (setDay(e.target.value), touch())} />}
          </FieldBox>
          <FieldBox label={t("player.move.time")} error={error ?? (sameSlot && (day !== null || time !== null) ? t("player.move.sameSlot") : when !== "" && !valid ? t("form.invalidDate") : undefined)}>
            {(id) => <FieldInput id={id} type="time" step={1800} value={timeValue} onChange={(e) => (setTime(e.target.value), touch())} />}
          </FieldBox>
        </div>
        <FieldBox label={t("player.move.noteLabel")}>
          {(id) => <FieldTextarea id={id} maxLength={300} value={note} onChange={(e) => (setNote(e.target.value), touch())} />}
        </FieldBox>
        <InfoNote>{t("player.move.info")}</InfoNote>
        <ActionButton type="submit" disabled={!valid || send.isPending}>
          {t("player.move.submit")}
        </ActionButton>
      </form>
    </PlayerFrame>
  );
}
