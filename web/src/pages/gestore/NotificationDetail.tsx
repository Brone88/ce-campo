import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import type { GestoreCheck } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { useToast } from "../../components/Toast/Toast";
import { dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { useGestoreBooking } from "./BookingDetail";
import { CheckAnswer, checkAnswerKey, type CheckOutcome } from "./CheckAnswer";
import { useCheck } from "./checks";
import g from "./Gestore.module.css";
import { useNotificationsMenu } from "./menu";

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

/** Verifica ancora da decidere: in attesa e con l'orario non iniziato. */
const undecided = (c: GestoreCheck) => c.status === "CHECKING" && new Date(c.startAt).getTime() > Date.now();

function CheckDetail({ id, onTarget, dialog, onOutcome }: { id: string; onTarget: (t: DetailTarget) => void; dialog?: boolean; onOutcome: (o: CheckOutcome) => void }) {
  const t = useCopy();
  const q = useCheck(id);
  // la prima verifica caricata ancora da decidere resta nel modulo finché lo si chiude: gli aggiornamenti non lo cambiano né lo tolgono
  const [frozen, setFrozen] = useState<GestoreCheck | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    // si fissano solo dati freschi: una copia in cache, ancora «in attesa», può essere già vecchia
    if (frozen || gone || q.data === undefined || q.isFetching || q.isError) return;
    if (q.data && undecided(q.data)) setFrozen(q.data);
    else setGone(true);
  }, [q.data, q.isFetching, q.isError, frozen, gone]);
  const check = frozen;
  useEffect(() => {
    const target = check?.fieldId ?? check?.candidates.find((k) => !k.dropped)?.fieldId;
    if (check && target) onTarget({ id: check.id, fieldId: target, startAt: check.startAt });
  }, [check?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (check) {
    return (
      <Card dialog={dialog} eyebrow={t("gestore.calendar.verifica-disponibilita")} item={check} title={`${check.structureName} · ${check.fieldName}`} body={t("gestore.calendar.il-campo-e-libero")}>
        <CheckAnswer check={check} inline={dialog} onOutcome={onOutcome} />
      </Card>
    );
  }
  if (gone) return <p className={dialog ? g.cardText : g.muted}>{t("gestore.checks.stale")}</p>;
  return (
    <p className={q.isError && dialog ? g.cardText : g.muted} role="status">
      {q.isError ? t("err.network") : t("common.loading")}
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

const content = ({ verifica, prenotazione, onTarget }: DetailProps, onOutcome: (o: CheckOutcome) => void, dialog?: boolean) =>
  verifica ? <CheckDetail key={verifica} id={verifica} onTarget={onTarget} dialog={dialog} onOutcome={onOutcome} /> : prenotazione ? <BookingCard key={prenotazione} id={prenotazione} onTarget={onTarget} dialog={dialog} /> : null;

/** Il dettaglio nel dialog (da 1024px). Si monta chiuso e si apre in un effect: con `open` subito vero, StrictMode farebbe arrivare un `onClose` spurio. */
function DetailDialog({ onClose, onFinish, ...detail }: DetailProps & { onClose: () => void; onFinish: (message: string) => void }) {
  const t = useCopy();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const menu = useNotificationsMenu();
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
  const titleRef = useRef<HTMLHeadingElement>(null);
  // risposta registrata o non più valida: il dialog si chiude e il Calendario mostra il messaggio (il toast sotto un dialog modale non si vedrebbe); con la prenotazione resta lo stesso dialog
  const outcome = (o: CheckOutcome) => {
    if (o.kind === "booked") navigate(`/gestore/calendario?prenotazione=${o.bookingId}`, { replace: true });
    else if (o.kind === "stale") onFinish(t("gestore.checks.no-longer-valid"));
    else onFinish(o.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
  };
  // da verifica a prenotazione il dialog resta lo stesso: il focus torna sul link di ritorno (si confrontano i valori, non un flag, per StrictMode)
  const last = useRef(verifica ?? prenotazione);
  useEffect(() => {
    const cur = verifica ?? prenotazione;
    if (cur !== last.current) {
      last.current = cur;
      (backRef.current ?? titleRef.current)?.focus();
    }
  }, [verifica, prenotazione]);
  return (
    <Dialog
      open={open}
      locked={locked}
      titleRef={titleRef}
      onClose={handleClose}
      title={verifica ? t("gestore.calendar.verifica-disponibilita") : t("gestore.booking.prenotazione-effettuata")}
    >
      {!menu && (
        <BackLink ref={backRef} to="/gestore/notifiche" locked={locked}>
          {t("gestore.calendar.torna-alle-notifiche")}
        </BackLink>
      )}
      <div className={g.detail}>{content(detail, outcome, true)}</div>
    </Dialog>
  );
}

/** Dettaglio di una notifica sopra il Calendario: `?verifica=<id>` o `?prenotazione=<id>`. Con `dialog` sta in un dialog modale; `onFinish` chiude il dialog e poi mostra il messaggio. */
export function NotificationDetail({ verifica, prenotazione, onTarget, dialog, onClose, onFinish }: DetailProps & { dialog?: boolean; onClose?: () => void; onFinish?: (message: string) => void }) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  if (dialog) return <DetailDialog verifica={verifica} prenotazione={prenotazione} onTarget={onTarget} onClose={onClose ?? (() => {})} onFinish={onFinish ?? (() => {})} />;
  // card: si torna alle notifiche e il messaggio si vede subito
  const outcome = (o: CheckOutcome) => {
    if (o.kind === "booked") return navigate(`/gestore/calendario?prenotazione=${o.bookingId}`, { replace: true });
    navigate("/gestore/notifiche", { replace: true });
    toast(o.kind === "stale" ? t("gestore.checks.no-longer-valid") : o.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
  };
  return (
    <>
      <BackLink to="/gestore/notifiche">{t("gestore.calendar.torna-alle-notifiche")}</BackLink>
      {content({ verifica, prenotazione, onTarget }, outcome)}
    </>
  );
}
