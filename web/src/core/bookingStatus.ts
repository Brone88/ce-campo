/** Come si legge lo stato di una prenotazione: condiviso da «Le tue partite», dalle schede della chat e dalla scheda fissata. */
import type { Booking, ChatResultState } from "@cecampo/shared";
import { useCopy } from "../lib/useCopy";

export function useBookingStatus() {
  const t = useCopy();
  return (b: Booking): string => {
    if (b.status === "CANCELLED") return t("history.cancelled");
    if (b.status === "CONFLICT_REPORTED") return t("history.conflict");
    return new Date(b.endAt).getTime() < Date.now() ? t("history.done") : t("history.confirmed");
  };
}

/** Stato della scheda in chat di una prenotazione (come `bookingCard` del server). */
export const bookingStateOf = (b: Pick<Booking, "status">): ChatResultState => (b.status === "CONFLICT_REPORTED" ? "conflict" : b.status === "BOOKED" ? "booked" : "unavailable");
