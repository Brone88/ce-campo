import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { api } from "../../core/api";
import { dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { useGestoreBooking } from "./BookingDetail";
import { CheckAnswer, checkAnswerKey } from "./CheckAnswer";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

/** Lo slot cui il Calendario si àncora quando il dettaglio è caricato. */
export type DetailTarget = { id: string; fieldId: string; startAt: string };

type Item = { structureName: string; fieldName: string; startAt: string; endAt: string };

/** `dialog`: i passi della card senza bordo né occhiello (il titolo lo dà il dialog). */
function Card({ eyebrow, item, title, body, children, dialog }: { eyebrow: string; item: Item; title: string; body: string; children: ReactNode; dialog?: boolean }) {
  const id = useId();
  if (dialog) {
    return (
      <>
        <h3 className={g.cardTitle}>{title}</h3>
        <p className={g.muted}>{`${dateOf(item.startAt)} · ${rangeOf(item.startAt, item.endAt)}`}</p>
        <p className={g.cardText}>{body}</p>
        {children}
      </>
    );
  }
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

function CheckDetail({ id, onTarget, dialog }: { id: string; onTarget: (t: DetailTarget) => void; dialog?: boolean }) {
  const t = useCopy();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  const check = checks.data?.find((c) => c.id === id);
  useEffect(() => {
    const target = check?.fieldId ?? check?.candidates.find((k) => !k.dropped)?.fieldId;
    if (check && target) onTarget({ id: check.id, fieldId: target, startAt: check.startAt });
  }, [check?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (check) {
    return (
      <Card dialog={dialog} eyebrow={t("gestore.calendar.verifica-disponibilita")} item={check} title={`${check.structureName} · ${check.fieldName}`} body={t("gestore.calendar.il-campo-e-libero")}>
        <CheckAnswer check={check} inline={dialog} />
      </Card>
    );
  }
  if (checks.isSuccess) return <p className={dialog ? g.cardText : g.muted}>{t("gestore.checks.stale")}</p>;
  return (
    <p className={checks.isError && dialog ? g.cardText : g.muted} role="status">
      {checks.isError ? t("err.network") : t("common.loading")}
    </p>
  );
}

function BookingCard({ id, onTarget, dialog }: { id: string; onTarget: (t: DetailTarget) => void; dialog?: boolean }) {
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
      <p className={q.isError && dialog ? g.cardText : g.muted} role="status">
        {q.isError ? t("gestore.booking.notFound") : t("common.loading")}
      </p>
    );
  }
  const playerName = b.player?.name.trim();
  const body = playerName ? t("gestore.calendar.prenotazione-confermata", { name: playerName }) : t("history.prenotazione-confermata");
  return (
    <Card dialog={dialog} eyebrow={t("gestore.booking.prenotazione-effettuata")} item={b} title={`${b.fieldName} · ${b.structureName}`} body={body}>
      {new Date(b.endAt).getTime() > Date.now() && (
        <div className={g.actions}>
          <ActionButton to={`/gestore/prenotazioni/${b.id}/variazione`}>{t("action.segnala-variazione")}</ActionButton>
        </div>
      )}
    </Card>
  );
}

type DetailProps = { verifica: string | null; prenotazione: string | null; onTarget: (t: DetailTarget) => void };

const content = ({ verifica, prenotazione, onTarget }: DetailProps, dialog?: boolean) =>
  verifica ? <CheckDetail key={verifica} id={verifica} onTarget={onTarget} dialog={dialog} /> : prenotazione ? <BookingCard key={prenotazione} id={prenotazione} onTarget={onTarget} dialog={dialog} /> : null;

/** Il dettaglio nel dialog (da 1024px). Si monta chiuso e si apre in un effect: con `open` subito vero, StrictMode farebbe arrivare un `onClose` spurio. */
function DetailDialog({ onClose, ...detail }: DetailProps & { onClose: () => void }) {
  const t = useCopy();
  const qc = useQueryClient();
  const { verifica, prenotazione } = detail;
  const key = verifica ? checkAnswerKey(verifica) : null;
  // durante l'invio il dialog non si chiude e il link di ritorno non porta via: la risposta in arrivo cambierebbe pagina dopo l'uscita
  const locked = useIsMutating({ mutationKey: key ?? ["gestore", "check-answer", "-"] }) > 0;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) setOpen(true);
  }, [open]);
  const handleClose = () => {
    // chiusura forzata durante l'invio (secondo Esc di Chrome): si riapre lo stesso nodo; isMutating è sincrono
    if (key && qc.isMutating({ mutationKey: key }) > 0) {
      setOpen(false);
      return;
    }
    onClose();
  };
  const backRef = useRef<HTMLAnchorElement>(null);
  // da verifica a prenotazione il dialog resta lo stesso: il focus torna sul link di ritorno (si confrontano i valori, non un flag, per StrictMode)
  const last = useRef(verifica ?? prenotazione);
  useEffect(() => {
    const cur = verifica ?? prenotazione;
    if (cur !== last.current) {
      last.current = cur;
      backRef.current?.focus();
    }
  }, [verifica, prenotazione]);
  return (
    <Dialog
      open={open}
      locked={locked}
      initialFocusRef={backRef}
      onClose={handleClose}
      title={verifica ? t("gestore.calendar.verifica-disponibilita") : t("gestore.booking.prenotazione-effettuata")}
    >
      <BackLink ref={backRef} to="/gestore/notifiche" locked={locked}>
        {t("gestore.calendar.torna-alle-notifiche")}
      </BackLink>
      <div className={g.detail}>{content(detail, true)}</div>
    </Dialog>
  );
}

/** Dettaglio di una notifica sopra il Calendario: `?verifica=<id>` o `?prenotazione=<id>`. Con `dialog` sta in un dialog modale. */
export function NotificationDetail({ verifica, prenotazione, onTarget, dialog, onClose }: DetailProps & { dialog?: boolean; onClose?: () => void }) {
  const t = useCopy();
  if (dialog) return <DetailDialog verifica={verifica} prenotazione={prenotazione} onTarget={onTarget} onClose={onClose ?? (() => {})} />;
  return (
    <>
      <BackLink to="/gestore/notifiche">{t("gestore.calendar.torna-alle-notifiche")}</BackLink>
      {content({ verifica, prenotazione, onTarget })}
    </>
  );
}
