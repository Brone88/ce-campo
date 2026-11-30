import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Row } from "../../components/Row/Row";
import { api } from "../../core/api";
import { useDock } from "../../core/chat/dockContext";
import { badgeOf, dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import { GestoreFrame } from "../frames";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

/** Verifiche in attesa e prenotazioni effettuate: ogni riga apre il Calendario sul suo dettaglio. */
export function GestoreNotifications() {
  const t = useCopy();
  const { docked } = useDock();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  const bookings = useQuery({ queryKey: GK.bookings, queryFn: async () => (await api.gestore.bookings()).bookings });
  const pending = checks.data ?? [];
  // solo prenotazioni non ancora finite: su una già giocata non c'è più nulla da segnalare (il server include le ultime 24 ore)
  const done = (bookings.data ?? []).filter((b) => b.origin === "cecampo" && b.status !== "CANCELLED" && new Date(b.endAt).getTime() > Date.now());

  return (
    <GestoreFrame composer={false} width="wide">
      <div className={g.board}>
        <div className={g.boardHead}>
          <section>
            <h1 className={page.title}>{t("gestore.notifiche.title")}</h1>
            <p className={page.lede}>{t("gestore.notifiche.lede")}</p>
          </section>
          {!docked && (
            <ActionButton variant="tertiary" to="/gestore">
              {t("action.torna-alla-chat")}
            </ActionButton>
          )}
        </div>

        <section className={g.section} aria-labelledby="checks-heading">
          <h2 id="checks-heading" className={g.heading}>
            {t("gestore.home.verifiche-disponibilita")}
          </h2>
          {checks.isPending && (
            <p className={g.muted} role="status">
              {t("common.loading")}
            </p>
          )}
          {checks.isError && <p className={g.muted}>{t("err.network")}</p>}
          {checks.isSuccess && pending.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-verifica-in-attesa-per-quest")}</p>}
          {pending.map((c) => (
            <Row
              key={c.id}
              indicator={badgeOf(c.startAt)}
              title={`${c.structureName} · ${c.fieldName}`}
              subtitle={`${dateOf(c.startAt)} · ${rangeOf(c.startAt, c.endAt)}`}
              to={`/gestore/calendario?verifica=${c.id}`}
            />
          ))}
        </section>

        <section className={g.section} aria-labelledby="done-heading">
          <h2 id="done-heading" className={g.heading}>
            {t("gestore.home.prenotazioni-effettuate")}
          </h2>
          {bookings.isPending && (
            <p className={g.muted} role="status">
              {t("common.loading")}
            </p>
          )}
          {bookings.isError && <p className={g.muted}>{t("err.network")}</p>}
          {bookings.isSuccess && done.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-nuova-prenotazione-la-notifi")}</p>}
          {done.map((b) => (
            <Row
              key={b.id}
              indicator={badgeOf(b.startAt)}
              title={`${b.structureName} · ${b.fieldName}`}
              subtitle={`${dateOf(b.startAt)} · ${rangeOf(b.startAt, b.endAt)}`}
              to={b.status === "BOOKED" ? `/gestore/calendario?prenotazione=${b.id}` : `/gestore/prenotazioni/${b.id}`}
            />
          ))}
        </section>
      </div>
    </GestoreFrame>
  );
}
