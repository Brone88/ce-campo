import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Row } from "../../components/Row/Row";
import { api } from "../../core/api";
import { badgeOf, dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { useChecks, useMoveRequests } from "./checks";
import g from "./Gestore.module.css";
import { GK } from "./hooks";
import { moveRangeText } from "./MoveRequestCard";

/** Verifiche in attesa, richieste di spostamento e prenotazioni effettuate: ogni riga apre il Calendario sul suo dettaglio. `level` è il livello dei titoli di sezione. */
export function NotificationsList({ level = 2 }: { level?: 2 | 3 }) {
  const t = useCopy();
  const uid = useId();
  const checks = useChecks();
  const bookings = useQuery({ queryKey: GK.bookings, queryFn: async () => (await api.gestore.bookings()).bookings });
  const moves = useMoveRequests().data?.moveRequests ?? [];
  const pending = checks.data?.checks ?? [];
  // solo prenotazioni non ancora finite: su una già giocata non c'è più nulla da segnalare (il server include le ultime 24 ore)
  const done = (bookings.data ?? []).filter((b) => b.origin === "cecampo" && b.status !== "CANCELLED" && new Date(b.endAt).getTime() > Date.now());
  const Heading = `h${level}` as "h2" | "h3";

  return (
    <>
      <section className={g.section} aria-labelledby={`${uid}-checks`}>
        <Heading id={`${uid}-checks`} className={g.heading}>
          {t("gestore.home.verifiche-disponibilita")}
        </Heading>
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

      {/* senza richieste la sezione non c'è (nemmeno mentre carica o se la lettura fallisce) */}
      {moves.length > 0 && (
        <section className={g.section} aria-labelledby={`${uid}-moves`}>
          <Heading id={`${uid}-moves`} className={g.heading}>
            {t("gestore.move.listTitle")}
          </Heading>
          {moves.map((m) => (
            <Row key={m.id} indicator={badgeOf(m.fromStartAt)} title={`${m.structureName} · ${m.fieldName}`} subtitle={moveRangeText(m)} to={`/gestore/prenotazioni/${m.bookingId}`} />
          ))}
        </section>
      )}

      <section className={g.section} aria-labelledby={`${uid}-done`}>
        <Heading id={`${uid}-done`} className={g.heading}>
          {t("gestore.home.prenotazioni-effettuate")}
        </Heading>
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
    </>
  );
}
