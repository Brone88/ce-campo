import { useQuery } from "@tanstack/react-query";
import type { Booking } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Row } from "../../components/Row/Row";
import { api } from "../../core/api";
import { badgeOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

export function useBookingStatus() {
  const t = useCopy();
  return (b: Booking): string => {
    if (b.status === "CANCELLED") return t("history.cancelled");
    if (b.status === "CONFLICT_REPORTED") return t("history.conflict");
    return new Date(b.endAt).getTime() < Date.now() ? t("history.done") : t("history.confirmed");
  };
}

/** UC12: «Le tue partite». */
export function History() {
  const t = useCopy();
  const status = useBookingStatus();
  const bookings = useQuery({ queryKey: ["bookings"], queryFn: async () => (await api.player.bookings()).bookings });
  const active = useQuery({ queryKey: ["search", "active"], queryFn: () => api.player.activeSearch() });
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
