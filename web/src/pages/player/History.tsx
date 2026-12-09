import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Row } from "../../components/Row/Row";
import { useBookingStatus } from "../../core/bookingStatus";
import { badgeOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";
import { activeSearchQuery, bookingsQuery } from "./queries";

/** UC12: «Le tue partite». */
export function History() {
  const t = useCopy();
  const status = useBookingStatus();
  const bookings = useQuery(bookingsQuery());
  const active = useQuery(activeSearchQuery());
  const list = bookings.data ?? [];
  const activeSearch = active.data?.search;

  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{t("history.le-tue-partite")}</h1>
        <p className={styles.lede}>{t("history.richieste-e-prenotazioni")}</p>
      </section>
      <div className={form.form}>
        {activeSearch && (
          <Row indicator={badgeOf(activeSearch.startAt)} title={t("history.activeSearch")} subtitle={rangeOf(activeSearch.startAt, activeSearch.endAt)} to={`/prenota/ricerca/${activeSearch.id}`} />
        )}
        {list.map((b) => (
          <Row
            key={b.id}
            indicator={badgeOf(b.startAt)}
            title={`${b.structureName} · ${b.fieldName}`}
            subtitle={t("history.rowSub", { range: rangeOf(b.startAt, b.endAt), status: status(b) })}
            to={`/storico/${b.id}`}
          />
        ))}
      </div>
      {bookings.isSuccess && list.length === 0 && !activeSearch && (
        <div className={form.form}>
          <p className={styles.lede}>{t("history.le-tue-partite-compariranno-qui")}</p>
          <ActionButton to="/prenota">{t("history.organizza-la-prima")}</ActionButton>
        </div>
      )}
    </PlayerFrame>
  );
}
