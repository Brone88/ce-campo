import type { ReactNode } from "react";
import type { Booking } from "@cecampo/shared";
import { bookingStateOf } from "../../core/bookingStatus";
import { dayOf, euro, rangeOf } from "../../core/format";
import { ResultCard } from "./ResultCard";

/** La scheda di una prenotazione dallo stato vivo (`["bookings"]`): la scheda fissata della chat, che c'è solo per prenotate o con problema segnalato (mai annullate). */
export function BookingStatusCard({ booking: b, to, linkLabel, children }: { booking: Booking; to?: string; linkLabel?: string; children?: ReactNode }) {
  return (
    <ResultCard
      state={bookingStateOf(b)}
      title={`${b.structureName} · ${b.fieldName}`}
      field={`${dayOf(b.startAt)} · ${rangeOf(b.startAt, b.endAt)}`}
      dateTime={`#${b.code}`}
      price={euro(b.priceCents)}
      to={to}
      linkLabel={linkLabel}
    >
      {children}
    </ResultCard>
  );
}
