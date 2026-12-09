import type { ReactNode } from "react";
import type { Booking } from "@cecampo/shared";
import { bookingStateOf } from "../../core/bookingStatus";
import { dayOf, euro, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { ResultCard } from "./ResultCard";

/** La scheda di una prenotazione dallo stato vivo (`["bookings"]`): la scheda fissata della chat. */
export function BookingStatusCard({ booking: b, children }: { booking: Booking; children?: ReactNode }) {
  const t = useCopy();
  return (
    <ResultCard
      state={bookingStateOf(b)}
      statusLabel={b.status === "CANCELLED" ? t("history.cancelled") : undefined}
      title={`${b.structureName} · ${b.fieldName}`}
      field={`${dayOf(b.startAt)} · ${rangeOf(b.startAt, b.endAt)}`}
      dateTime={`#${b.code}`}
      price={euro(b.priceCents)}
    >
      {children}
    </ResultCard>
  );
}
