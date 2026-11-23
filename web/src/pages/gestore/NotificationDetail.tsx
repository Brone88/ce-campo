import { useEffect, useId, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Icon } from "../../components/Icon/Icon";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { api } from "../../core/api";
import { dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { useGestoreBooking } from "./BookingDetail";
import { CheckAnswer } from "./CheckAnswer";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

/** Lo slot cui il Calendario si àncora quando il dettaglio è caricato. */
export type DetailTarget = { id: string; fieldId: string; startAt: string };

type Item = { structureName: string; fieldName: string; startAt: string; endAt: string };

function Card({ eyebrow, item, title, body, children }: { eyebrow: string; item: Item; title: string; body: string; children: ReactNode }) {
  const id = useId();
  return (
    <article className={g.card} aria-labelledby={id}>
      <p className={g.eyebrow}>{eyebrow}</p>
      <h2 id={id} className={g.cardTitle}>{title}</h2>
      <p className={g.muted}>{`${dateOf(item.startAt)} · ${rangeOf(item.startAt, item.endAt)}`}</p>
      <p className={g.cardText}>{body}</p>
      {children}
    </article>
  );
}

function CheckDetail({ id, onTarget }: { id: string; onTarget: (t: DetailTarget) => void }) {
  const t = useCopy();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  const check = checks.data?.find((c) => c.id === id);
  useEffect(() => {
    const target = check?.fieldId ?? check?.candidates.find((k) => !k.dropped)?.fieldId;
    if (check && target) onTarget({ id: check.id, fieldId: target, startAt: check.startAt });
  }, [check?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (check) {
    return (
      <Card eyebrow={t("gestore.calendar.verifica-disponibilita")} item={check} title={`${check.structureName} · ${check.fieldName}`} body={t("gestore.calendar.il-campo-e-libero")}>
        <CheckAnswer check={check} />
      </Card>
    );
  }
  if (checks.isSuccess) return <p className={g.muted}>{t("gestore.checks.stale")}</p>;
  return (
    <p className={g.muted} role="status">
      {checks.isError ? t("err.network") : t("common.loading")}
    </p>
  );
}

function BookingCard({ id, onTarget }: { id: string; onTarget: (t: DetailTarget) => void }) {
  const t = useCopy();
  const q = useGestoreBooking(id);
  const navigate = useNavigate();
  const b = q.data;
  const booked = b?.status === "BOOKED";
  useEffect(() => {
    if (!b) return;
    if (booked) onTarget({ id: b.id, fieldId: b.fieldId, startAt: b.startAt });
    else navigate(`/gestore/prenotazioni/${b.id}`, { replace: true });
  }, [b?.id, booked]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!b || !booked) {
    return (
      <p className={g.muted} role="status">
        {q.isError ? t("gestore.booking.notFound") : t("common.loading")}
      </p>
    );
  }
  const first = b.player?.name.trim().split(/\s+/)[0];
  const body = first ? t("gestore.calendar.prenotazione-confermata", { name: first }) : t("history.prenotazione-confermata");
  return (
    <Card eyebrow={t("gestore.booking.prenotazione-effettuata")} item={b} title={`${b.fieldName} · ${b.structureName}`} body={body}>
      {new Date(b.endAt).getTime() > Date.now() && (
        <div className={g.actions}>
          <ActionButton to={`/gestore/prenotazioni/${b.id}/variazione`}>{t("action.segnala-variazione")}</ActionButton>
        </div>
      )}
    </Card>
  );
}

/** Dettaglio di una notifica sopra il Calendario: `?verifica=<id>` o `?prenotazione=<id>`. */
export function NotificationDetail({ verifica, prenotazione, onTarget }: { verifica: string | null; prenotazione: string | null; onTarget: (t: DetailTarget) => void }) {
  const t = useCopy();
  return (
    <>
      <Link to="/gestore/notifiche" className={g.link}>
        <span className={g.backIcon}><Icon name="chevron-left" /></span>
        {t("gestore.calendar.torna-alle-notifiche")}
      </Link>
      {verifica ? <CheckDetail key={verifica} id={verifica} onTarget={onTarget} /> : prenotazione ? <BookingCard key={prenotazione} id={prenotazione} onTarget={onTarget} /> : null}
    </>
  );
}
