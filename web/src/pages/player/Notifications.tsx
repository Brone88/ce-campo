import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Row } from "../../components/Row/Row";
import { badgeOf, dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import { PlayerFrame } from "../frames";
import { usePlayerNotices, type Decision } from "./usePlayerNotices";

/** Campanello del giocatore (D31): le decisioni che aspettano lui e le annullate con «Cerca un altro campo». Stato derivato, niente registro. */
export function PlayerNotifications() {
  const t = useCopy();
  const { decisions, cancelled, decisionsPending, decisionsError, cancelledPending, cancelledError } = usePlayerNotices();

  const rowOf = (d: Decision) => {
    if (d.kind === "option") {
      const o = d.option;
      return <Row key={d.key} indicator={badgeOf(o.startAt)} title={t("player.notifiche.option")} subtitle={`${o.structureName} · ${rangeOf(o.startAt, o.endAt)}`} to={`/prenota/ricerca/${d.search.id}`} />;
    }
    const b = d.booking;
    if (d.kind === "move" && b.moveRequest) {
      const m = b.moveRequest;
      return <Row key={d.key} indicator={badgeOf(b.startAt)} title={t("player.notifiche.move")} subtitle={`${b.structureName} · ${dateOf(m.toStartAt)} · ${rangeOf(m.toStartAt, m.toEndAt)}`} to={`/storico/${b.id}`} />;
    }
    return <Row key={d.key} indicator={badgeOf(b.startAt)} title={t("conflict.problema-segnalato-dalla-struttura")} subtitle={`${b.structureName} · ${rangeOf(b.startAt, b.endAt)}`} to={`/storico/${b.id}`} />;
  };

  const status = (empty: string, isEmpty: boolean, isPending: boolean, isError: boolean) => (
    <>
      {isPending && (
        <p className={page.lede} role="status">
          {t("common.loading")}
        </p>
      )}
      {isError && <p className={page.lede}>{t("err.network")}</p>}
      {!isPending && !isError && isEmpty && <p className={page.lede}>{empty}</p>}
    </>
  );

  return (
    <PlayerFrame>
      <section>
        <h1 className={page.title}>{t("player.notifiche.title")}</h1>
        <p className={page.lede}>{t("player.notifiche.lede")}</p>
      </section>
      <ActionButton variant="tertiary" to="/prenota">
        {t("action.torna-alla-chat")}
      </ActionButton>

      <section className={page.section} aria-labelledby="decisions-heading">
        <h2 id="decisions-heading" className={page.heading}>
          {t("player.notifiche.decisions")}
        </h2>
        {status(t("player.notifiche.decisionsEmpty"), decisions.length === 0, decisionsPending, decisionsError)}
        <div className={page.stack}>{decisions.map(rowOf)}</div>
      </section>

      <section className={page.section} aria-labelledby="cancelled-heading">
        <h2 id="cancelled-heading" className={page.heading}>
          {t("player.notifiche.cancelled")}
        </h2>
        {status(t("player.notifiche.cancelledEmpty"), cancelled.length === 0, cancelledPending, cancelledError)}
        <div className={page.stack}>
          {cancelled.map((b) => (
            <Row key={b.id} indicator={badgeOf(b.startAt)} title={t("history.bookingCancelled")} subtitle={`${b.structureName} · ${rangeOf(b.startAt, b.endAt)}`} to={`/storico/${b.id}`} />
          ))}
        </div>
      </section>
    </PlayerFrame>
  );
}
