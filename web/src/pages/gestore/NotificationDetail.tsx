import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import type { GestoreCheck } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { Dialog } from "../../components/Dialog/Dialog";
import { useToast } from "../../components/Toast/Toast";
import { dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { CheckAnswer, checkAnswerKey, closedMeanwhile, type AnswerGuard, type CheckOutcome } from "./CheckAnswer";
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

/** Il passo di risposta di una verifica già letta: la usano il dettaglio (dopo averla fissata) e il dialog in diretta. */
export function CheckCard({ check, dialog, onOutcome, guard }: { check: GestoreCheck; dialog?: boolean; onOutcome: (o: CheckOutcome) => void; guard?: AnswerGuard }) {
  const t = useCopy();
  return (
    <Card dialog={dialog} eyebrow={t("gestore.calendar.verifica-disponibilita")} item={check} title={`${check.structureName} · ${check.fieldName}`} body={t("gestore.calendar.il-campo-e-libero")}>
      <CheckAnswer check={check} inline={dialog} onOutcome={onOutcome} guard={guard} />
    </Card>
  );
}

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
  // la verifica mostrata viene chiusa altrove (risposta al telefono, altro dispositivo): dati freschi → si chiude col messaggio.
  // Mai durante un invio da qui, né dopo un esito già dato: la risposta data da qui vince.
  const sending = useIsMutating({ mutationKey: checkAnswerKey(id) }) > 0;
  const finished = useRef(false);
  const finish = (o: CheckOutcome) => {
    finished.current = true;
    onOutcome(o);
  };
  useEffect(() => {
    if (!frozen || finished.current || sending || q.isFetching || q.isError || !q.data || q.data.id !== frozen.id) return;
    const closed = closedMeanwhile(q.data, frozen);
    if (closed) finish({ kind: "closed", byPhone: closed.byPhone });
  }, [q.data, q.isFetching, q.isError, frozen, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const target = check?.fieldId ?? check?.candidates.find((k) => !k.dropped)?.fieldId;
    if (check && target) onTarget({ id: check.id, fieldId: target, startAt: check.startAt });
  }, [check?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (check) {
    return <CheckCard check={check} dialog={dialog} onOutcome={finish} />;
  }
  if (gone) return <p className={dialog ? g.cardText : g.muted}>{t("gestore.checks.stale")}</p>;
  return (
    <p className={q.isError && dialog ? g.cardText : g.muted} role="status">
      {q.isError ? t("err.network") : t("common.loading")}
    </p>
  );
}

type DetailProps = { verifica: string; onTarget: (t: DetailTarget) => void };

const content = ({ verifica, onTarget }: DetailProps, onOutcome: (o: CheckOutcome) => void, dialog?: boolean) => (
  <CheckDetail key={verifica} id={verifica} onTarget={onTarget} dialog={dialog} onOutcome={onOutcome} />
);

/**
 * Stato di un dialog di risposta: si monta chiuso e si apre in un effect (con `open` subito vero, StrictMode farebbe arrivare
 * un `onClose` spurio); `locked` durante l'invio; la chiusura forzata durante l'invio riapre lo stesso nodo (isMutating è sincrono).
 */
export function useAnswerDialog(key: readonly string[] | null, onClose: () => void, keep?: () => boolean) {
  const qc = useQueryClient();
  const locked = useIsMutating({ mutationKey: key ?? ["gestore", "check-answer", "-"] }) > 0;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) setOpen(true);
  }, [open]);
  const handleClose = () => {
    // `keep`: Chrome può chiudere senza `cancel` (secondo Esc, senza attivazione dell'utente): si riapre anche dentro la guardia
    if ((key && qc.isMutating({ mutationKey: key }) > 0) || keep?.()) {
      setOpen(false);
      return;
    }
    onClose();
  };
  return { open, locked, handleClose };
}

/** Il dettaglio nel dialog (da 1024px). Si monta chiuso e si apre in un effect: con `open` subito vero, StrictMode farebbe arrivare un `onClose` spurio. */
function DetailDialog({ onClose, onFinish, ...detail }: DetailProps & { onClose: () => void; onFinish: (message: string) => void }) {
  const t = useCopy();
  const menu = useNotificationsMenu();
  const { verifica } = detail;
  // durante l'invio il dialog non si chiude e il link di ritorno non porta via: la risposta in arrivo cambierebbe pagina dopo l'uscita
  const { open, locked, handleClose } = useAnswerDialog(checkAnswerKey(verifica), onClose);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // risposta registrata, prenotazione effettuata o non più valida: il dialog si chiude e il Calendario mostra il messaggio (il toast sotto un dialog modale non si vedrebbe)
  const outcome = (o: CheckOutcome) => {
    if (o.kind === "booked") onFinish(t("gestore.booking.prenotazione-effettuata"));
    else if (o.kind === "stale") onFinish(t("gestore.checks.no-longer-valid"));
    else if (o.kind === "closed") onFinish(t(o.byPhone ? "gestore.checks.answeredByPhone" : "gestore.checks.stale"));
    else onFinish(o.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
  };
  return (
    <Dialog
      open={open}
      locked={locked}
      titleRef={titleRef}
      onClose={handleClose}
      title={t("gestore.calendar.verifica-disponibilita")}
    >
      {!menu && (
        <BackLink to="/gestore/notifiche" locked={locked}>
          {t("gestore.calendar.torna-alle-notifiche")}
        </BackLink>
      )}
      <div className={g.detail}>{content(detail, outcome, true)}</div>
    </Dialog>
  );
}

/** Dettaglio di una notifica sopra il Calendario: `?verifica=<id>`. Con `dialog` sta in un dialog modale; `onFinish` chiude il dialog e poi mostra il messaggio. */
export function NotificationDetail({ verifica, onTarget, dialog, onClose, onFinish }: DetailProps & { dialog?: boolean; onClose?: () => void; onFinish?: (message: string) => void }) {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  if (dialog) return <DetailDialog verifica={verifica} onTarget={onTarget} onClose={onClose ?? (() => {})} onFinish={onFinish ?? (() => {})} />;
  // card: si torna alle notifiche e il messaggio si vede subito
  const outcome = (o: CheckOutcome) => {
    navigate("/gestore/notifiche", { replace: true });
    toast(o.kind === "booked" ? t("gestore.booking.prenotazione-effettuata") : o.kind === "stale" ? t("gestore.checks.no-longer-valid") : o.kind === "closed" ? t(o.byPhone ? "gestore.checks.answeredByPhone" : "gestore.checks.stale") : o.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
  };
  return (
    <>
      <BackLink to="/gestore/notifiche">{t("gestore.calendar.torna-alle-notifiche")}</BackLink>
      {content({ verifica, onTarget }, outcome)}
    </>
  );
}
