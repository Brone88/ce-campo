/**
 * Controlli di una richiesta di spostamento del gestore (chat `request_move` e tool vocale `request-move`, Trello #136):
 * le stesse regole, nello stesso ordine, senza widget.
 */
import { pendingRequestRow } from "../domain";
import { isHalfHour, localToUtc, parseHHMM, parseYMD } from "../domain/time";
import { gridTimesOf, startInWindow, type GridTimes } from "../domain/grid";
import { db } from "../db/client";
import { moveTargetsOf } from "./queries";

type MoveInfo = NonNullable<Awaited<ReturnType<typeof moveTargetsOf>>>;
export type MoveCheck =
  | { status: "ok"; start: Date; toFieldId: string; info: MoveInfo; target: MoveInfo["targets"][number] }
  | { status: "booking_not_active" | "invalid_date_time" | "start_in_past" | "start_not_aligned" | "not_found" | "no_player" | "same_slot" | "request_pending" }
  | { status: "outside_hours"; times: GridTimes }
  | { status: "invalid_field"; info: MoveInfo };

/** `booking`: la prenotazione scelta; `date`/`time`: il nuovo orario (YYYY-MM-DD, HH:MM); `fieldId`: il campo di arrivo, se cambia. */
export async function checkMoveRequest(booking: { id: string; status: string; startAt: Date }, a: { date: string; time: string; fieldId?: string }): Promise<MoveCheck> {
  if (booking.status !== "BOOKED" || booking.startAt.getTime() <= Date.now()) return { status: "booking_not_active" };
  const ymd = parseYMD(a.date);
  const hm = parseHHMM(a.time);
  // niente normalizzazione («31 febbraio», «25:00»): una data o un'ora impossibili si rifiutano
  const daysIn = new Date(Date.UTC(ymd.year, ymd.month, 0)).getUTCDate();
  if (ymd.month < 1 || ymd.month > 12 || ymd.day < 1 || ymd.day > daysIn || hm.hour > 23 || hm.minute > 59) return { status: "invalid_date_time" };
  const start = localToUtc(ymd.year, ymd.month, ymd.day, hm.hour, hm.minute);
  if (start.getTime() <= Date.now()) return { status: "start_in_past" };
  if (!isHalfHour(start)) return { status: "start_not_aligned" };
  const info = await moveTargetsOf(booking.id);
  if (!info) return { status: "not_found" };
  if (!info.userId) return { status: "no_player" };
  // l'inizio deve cadere negli orari di apertura della struttura (la fine puo' sforare)
  const times = await gridTimesOf(db, info.fieldId);
  if (!startInWindow(start, times)) return { status: "outside_hours", times };
  const toFieldId = a.fieldId ?? info.fieldId;
  const target = info.targets.find((f) => f.id === toFieldId);
  if (!target) return { status: "invalid_field", info };
  if (start.getTime() === booking.startAt.getTime() && toFieldId === info.fieldId) return { status: "same_slot" };
  if (await pendingRequestRow(booking.id)) return { status: "request_pending" };
  return { status: "ok", start, toFieldId, info, target };
}
