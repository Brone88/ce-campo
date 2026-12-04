/**
 * Richiesta di spostamento del giocatore (#108): la risposta (Accetta / Rifiuta) condivisa dal banner della prenotazione
 * e dal dialog in diretta, e il contenuto del dialog.
 */
import { useRef, type MouseEvent } from "react";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import type { GestoreMoveRequestItem } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import { dateOf, dayOf, euro, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import form from "../player/Form.module.css";
import type { AnswerGuard } from "./CheckAnswer";
import g from "./Gestore.module.css";

/** Una chiave per richiesta: le risposte in corso (banner o dialog) si riconoscono da qui. */
export const moveAnswerKey = (id: string) => ["gestore", "move-answer", id] as const;

export type MoveAnswerResult = { message: string; /** la richiesta non c'è più o non si può più accettare */ gone: boolean; ok: boolean };

/**
 * Risposta a una richiesta: una chiave di idempotenza per ogni montaggio e per ogni risposta (accetta / rifiuta), riusata nei tentativi. Con `report` l'esito va a chi chiama (il dialog lo mostra
 * dopo la chiusura o nel contenuto); senza, è un toast.
 */
export function useMoveAnswer(requestId: string, report?: (r: MoveAnswerResult) => void) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const answerKey = useRef(newIdempotencyKey());
  const say = (r: MoveAnswerResult) => (report ? report(r) : toast(r.message));
  return useMutation({
    mutationKey: moveAnswerKey(requestId),
    mutationFn: (answer: "accept" | "decline") => api.moveRequests.answer(requestId, { answer }, `${answerKey.current}:${answer}`),
    onSuccess: (r, answer) => {
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      say({ ok: true, gone: false, message: r.status === "declined" || answer === "decline" ? t("gestore.move.declined") : t("gestore.move.accepted") });
    },
    onError: (e) => {
      const code = errorCode(e);
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      const stale = code === "not_pending" || code === "expired";
      // `not_available`: il server ha già chiuso la richiesta (rifiutata, slot non libero)
      say({ ok: false, gone: stale || code === "not_available", message: code === "not_available" ? t("gestore.move.notAvailable") : stale ? t("gestore.move.stale") : t("err.generic") });
    },
  });
}

/** Il campo è cambiato rispetto alla prenotazione. */
const sameField = (r: GestoreMoveRequestItem) => r.toFieldId === r.fieldId;

/** Nuovo orario in una riga: «Sab 12 dicembre · 18:00–19:30», con « · <campo>» se il campo cambia. */
export const newSlotText = (r: GestoreMoveRequestItem) => `${dayOf(r.toStartAt)} · ${rangeOf(r.toStartAt, r.toEndAt)}${sameField(r) ? "" : ` · ${r.toFieldName}`}`;

/** Riga della lista: «<data> · <ora> → <data> · <ora>»; la data a destra manca se è lo stesso giorno. */
export function moveRangeText(r: GestoreMoveRequestItem): string {
  const sameDay = dateOf(r.fromStartAt) === dateOf(r.toStartAt);
  const left = `${dateOf(r.fromStartAt)} · ${rangeOf(r.fromStartAt, r.fromEndAt)}`;
  const right = `${sameDay ? "" : `${dateOf(r.toStartAt)} · `}${rangeOf(r.toStartAt, r.toEndAt)}${sameField(r) ? "" : ` · ${r.toFieldName}`}`;
  return `${left} → ${right}`;
}

/** Contenuto del dialog in diretta, nella forma della card delle notifiche (senza bordo né occhiello: il titolo lo dà il dialog). */
export function MoveCard({ request, guard, error, onResult }: { request: GestoreMoveRequestItem; guard?: AnswerGuard; error?: string | null; onResult: (r: MoveAnswerResult) => void }) {
  const t = useCopy();
  const answer = useMoveAnswer(request.id, onResult);
  const sending = useIsMutating({ mutationKey: moveAnswerKey(request.id) }) > 0 || answer.isPending;
  const act = (fn: () => void) => (e: MouseEvent) => {
    if (!guard?.(e)) fn();
  };
  const slot = newSlotText(request);
  const name = request.playerName?.trim();
  return (
    <>
      <h3 className={g.cardTitle}>{`${request.structureName} · ${request.fieldName}`}</h3>
      <p className={g.muted}>{`${dateOf(request.fromStartAt)} · ${rangeOf(request.fromStartAt, request.fromEndAt)}`}</p>
      <p className={g.cardText}>{name ? t("gestore.move.dialogText", { name, slot }) : t("gestore.move.request", { slot })}</p>
      {request.note && <p className={g.cardText}>{t("gestore.move.note", { note: request.note })}</p>}
      {request.toPriceCents !== request.priceCents && <p className={g.cardText}>{t("gestore.move.newPrice", { price: euro(request.toPriceCents) })}</p>}
      <div className={`${g.stack} ${g.actions}`}>
        {error && (
          <p className={form.error} role="alert">
            {error}
          </p>
        )}
        <ActionButton disabled={sending} onClick={act(() => answer.mutate("accept"))}>
          {t("gestore.move.accept")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={sending} onClick={act(() => answer.mutate("decline"))}>
          {t("gestore.move.decline")}
        </ActionButton>
      </div>
    </>
  );
}
