/**
 * Dialog in diretta (#104): quando arriva una `check.created` mentre il portale è aperto, la verifica si apre in un dialog
 * senza cambiare pagina. Uno alla volta, solo con la pagina visibile e nessun altro dialog; le altre aspettano in coda.
 * Entrano in coda solo gli eventi ricevuti dal vivo: le verifiche già in attesa al caricamento o dopo una riconnessione
 * aggiornano solo il numero del campanello.
 * (#108) Nella stessa coda entrano le richieste di spostamento del giocatore (`move.requested`): le verifiche hanno
 * la precedenza sulle richieste già in coda; `move.updated` toglie la richiesta dalla coda o chiude il suo dialog.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useMatch } from "react-router-dom";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import type { GestoreCheck, GestoreMoveRequestItem } from "@cecampo/shared";
import { Dialog } from "../../components/Dialog/Dialog";
import { openDialogCount, useOtherDialogOpen } from "../../components/Dialog/openDialogs";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useRealtimeEvent } from "../../core/realtime";
import { useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { checkAnswerKey, closedMeanwhile, outcomeMessage, type AnswerGuard, type CheckOutcome } from "./CheckAnswer";
import g from "./Gestore.module.css";
import { restoreFocus, saveFocus, type FocusSnapshot } from "./focusMemory";
import { GK } from "./hooks";
import { MoveCard, moveAnswerKey, type MoveAnswerResult } from "./MoveRequestCard";
import { useNavFrameShown } from "../../components/BottomNav/navFrame";
import { dismissTutorialForUrgent } from "../../components/Tutorial/tutorialStore";
import { CheckCard, useAnswerDialog } from "./NotificationDetail";

/** Per questo tempo dall'apertura Esc, X e risposte sono ignorati: un tasto premuto mentre il dialog compare non deve rispondere. */
export const GUARD_MS = 500;
/** Attese tra i tentativi di lettura falliti: dopo il terzo nuovo tentativo la verifica si lascia (resta nel numero). */
const RETRY_MS = [1000, 3000, 9000];

type Kind = "check" | "move";
type Item = { kind: Kind; id: string };
type Live = { kind: "check"; id: string; check: GestoreCheck } | { kind: "move"; id: string; request: GestoreMoveRequestItem };
const same = (a: Item, b: Item) => a.kind === b.kind && a.id === b.id;
const idOf = (i: Item) => `${i.kind}:${i.id}`;

const subscribeVisible = (fn: () => void) => {
  document.addEventListener("visibilitychange", fn);
  return () => document.removeEventListener("visibilitychange", fn);
};
const useVisible = () => useSyncExternalStore(subscribeVisible, () => document.visibilityState === "visible", () => true);

function LiveDialog({ live, onClose, onOutcome, onMove, moveError, guard, blocked }: { live: Live; onClose: () => void; onOutcome: (o: CheckOutcome) => void; onMove: (r: MoveAnswerResult) => void; moveError: string | null; guard: AnswerGuard; blocked: (e?: Event) => boolean }) {
  const t = useCopy();
  const { open, locked, handleClose } = useAnswerDialog(live.kind === "check" ? checkAnswerKey(live.id) : moveAnswerKey(live.id), onClose, () => blocked());
  const titleRef = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog live open={open} locked={locked} titleRef={titleRef} blockClose={blocked} onClose={handleClose} title={live.kind === "check" ? t("gestore.calendar.verifica-disponibilita") : t("gestore.move.dialogTitle")}>
      <div className={g.detail}>
        {live.kind === "check" ? <CheckCard dialog check={live.check} onOutcome={onOutcome} guard={guard} /> : <MoveCard request={live.request} guard={guard} error={moveError} onResult={onMove} />}
      </div>
    </Dialog>
  );
}

function Host() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const phone = useMe().data?.verification.phone === true;
  const verifying = !!useMatch("/gestore/verifiche");
  const navShown = useNavFrameShown();
  const active = phone && !verifying && navShown;
  const other = useOtherDialogOpen();
  const visible = useVisible();
  const { search } = useLocation();
  // la prenotazione aperta nella pagina (`/gestore/prenotazioni/:id`): la sua richiesta di spostamento ha già il banner
  const openBooking = useMatch("/gestore/prenotazioni/:bookingId")?.params.bookingId ?? null;
  const [live, setLiveState] = useState<Live | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);

  // lo stato di questo render, letto dalle funzioni asincrone
  const env = useRef({ active, visible, search, openBooking });
  env.current = { active, visible, search, openBooking };
  const liveRef = useRef<Live | null>(null);
  const setLive = (v: Live | null) => {
    liveRef.current = v;
    setLiveState(v);
  };
  const alive = useRef(true);
  const queue = useRef<Item[]>([]);
  const seen = useRef(new Set<string>());
  const tries = useRef(new Map<string, number>());
  const busy = useRef(false);
  const waiting = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const saved = useRef<FocusSnapshot | null>(null);
  const message = useRef<string | null>(null);
  const openedAt = useRef(0);
  const down = useRef<number | null>(null);

  const sameOpen = (id: string) => new URLSearchParams(env.current.search).get("verifica") === id;
  const ready = () => alive.current && env.current.active && env.current.visible && openDialogCount() === 0 && !liveRef.current;
  const leave = (item: Item) => {
    queue.current = queue.current.filter((x) => !same(x, item));
  };

  /** Legge i dati dell'elemento; `undefined` se non c'è più nulla da mostrare (l'elemento esce dalla coda), `null` se va riprovato. */
  const read = async (item: Item): Promise<Live | undefined | null> => {
    try {
      if (item.kind === "check") {
        const check = (await api.gestore.check(item.id)).check;
        return check.status !== "CHECKING" || new Date(check.startAt).getTime() <= Date.now() || sameOpen(item.id) ? undefined : { kind: "check", id: item.id, check };
      }
      // l'elenco è in cache per il campanello: lo si rilegge sempre, la richiesta può essere già chiusa
      const list = await qc.fetchQuery({ queryKey: GK.moveRequests, queryFn: async () => {
        const r = await api.gestore.moveRequests();
        return { moveRequests: r.moveRequests, total: r.total };
      }, staleTime: 0 });
      const request = list.moveRequests.find((r) => r.id === item.id);
      return !request || new Date(request.expiresAt).getTime() <= Date.now() || new Date(request.fromStartAt).getTime() <= Date.now() || env.current.openBooking === request.bookingId ? undefined : { kind: "move", id: item.id, request };
    } catch (e) {
      if (!alive.current) return undefined;
      // 403/404 (o un server senza l'endpoint, che risponde non JSON): niente da mostrare, nessun nuovo tentativo
      if (e instanceof SyntaxError || (e instanceof ApiError && (e.status === 403 || e.status === 404))) return undefined;
      return null;
    }
  };
  const load = async (item: Item) => {
    const got = await read(item);
    if (!alive.current) return;
    // durante la lettura l'elemento può essere uscito dalla coda (`move.updated`): la risposta non vale più
    if (!queue.current.some((x) => same(x, item))) return;
    if (got === null) {
      const n = (tries.current.get(idOf(item)) ?? 0) + 1;
      tries.current.set(idOf(item), n);
      if (n > RETRY_MS.length) return leave(item);
      waiting.current = true;
      timer.current = window.setTimeout(() => {
        waiting.current = false;
        pump();
      }, RETRY_MS[n - 1]);
      return;
    }
    if (!got) return leave(item);
    // dopo la lettura le condizioni possono essere cambiate: l'elemento resta in testa alla coda e si rilegge
    if (!ready()) return;
    leave(item);
    if (got.kind === "check") qc.setQueryData([...GK.checks, "one", item.id], got.check);
    saved.current ??= saveFocus();
    openedAt.current = Date.now();
    setMoveError(null);
    setLive(got);
    // la verifica è stata letta e il dialog si apre con la pagina visibile: conferma la ricezione (#113), senza attendere
    if (got.kind === "check") void api.gestore.ackAlert({ kind: "check", id: item.id }).catch(() => undefined);
  };
  const pump = () => {
    if (busy.current || waiting.current || !ready()) return;
    // le verifiche hanno la precedenza sulle richieste di spostamento già in coda
    const item = queue.current.find((x) => x.kind === "check") ?? queue.current[0];
    if (!item) return;
    busy.current = true;
    void load(item).finally(() => {
      busy.current = false;
      pump();
    });
  };
  const pumpRef = useRef(pump);
  pumpRef.current = pump;

  useEffect(() => {
    alive.current = true;
    waiting.current = false;
    // l'inizio di un clic o di un tasto: un `click` nato prima dell'apertura non risponde
    const mark = () => void (down.current = Date.now());
    // finito il gesto il segno si dimentica (dopo il suo `click`): un clic senza eventi propri (lettore di schermo, voce) non eredita un gesto vecchio
    const release = () => void window.setTimeout(() => (down.current = null), 0);
    const starts = ["pointerdown", "mousedown", "touchstart", "keydown"] as const;
    const ends = ["pointerup", "mouseup", "touchend", "pointercancel", "keyup"] as const;
    starts.forEach((n) => document.addEventListener(n, mark, true));
    ends.forEach((n) => document.addEventListener(n, release, true));
    return () => {
      alive.current = false;
      window.clearTimeout(timer.current);
      starts.forEach((n) => document.removeEventListener(n, mark, true));
      ends.forEach((n) => document.removeEventListener(n, release, true));
    };
  }, []);

  useRealtimeEvent("check.created", (e) => {
    const id = typeof e.checkId === "string" ? e.checkId : "";
    if (!id || seen.current.has(`check:${id}`)) return;
    seen.current.add(`check:${id}`);
    if (sameOpen(id)) return; // già aperta dal link: non si apre due volte
    queue.current.push({ kind: "check", id });
    dismissTutorialForUrgent(); // il tutorial lascia il posto alla verifica (#64)
    pumpRef.current();
  });
  useRealtimeEvent("move.requested", (e) => {
    const id = typeof e.requestId === "string" ? e.requestId : "";
    if (!id || seen.current.has(`move:${id}`)) return;
    seen.current.add(`move:${id}`);
    queue.current.push({ kind: "move", id });
    dismissTutorialForUrgent();
    pumpRef.current();
  });
  // la verifica cambia (risposta al telefono, da un altro dispositivo, un campo che non c'è più): in coda resta, `read` la scarta
  // all'apertura se non è più da decidere; se il dialog la mostra e non sta inviando, si rilegge e, se non è più da decidere, si chiude
  useRealtimeEvent("check.updated", (e) => {
    const id = typeof e.checkId === "string" ? e.checkId : "";
    if (!id) return;
    const cur = liveRef.current;
    if (cur?.kind !== "check" || cur.id !== id || qc.isMutating({ mutationKey: checkAnswerKey(id) }) > 0) return;
    const shown = cur.check;
    void api.gestore.check(id).then(({ check }) => {
      const now = liveRef.current;
      if (!alive.current || now?.kind !== "check" || now.id !== id || qc.isMutating({ mutationKey: checkAnswerKey(id) }) > 0) return;
      const closed = closedMeanwhile(check, shown);
      if (closed) finish(t(closed.byPhone ? "gestore.checks.answeredByPhone" : "gestore.checks.stale"));
    }, () => undefined);
  });
  // la richiesta ha avuto risposta (da qui, da WhatsApp o da un altro dispositivo): esce dalla coda; se il dialog è aperto e non sta inviando, si chiude
  useRealtimeEvent("move.updated", (e) => {
    const id = typeof e.requestId === "string" ? e.requestId : "";
    if (!id) return;
    leave({ kind: "move", id });
    const cur = liveRef.current;
    if (cur?.kind === "move" && cur.id === id && qc.isMutating({ mutationKey: moveAnswerKey(id) }) === 0) finish(t("gestore.move.stale"));
  });

  /** Chiude il dialog; messaggio, focus e verifica successiva vengono dopo, a dialog chiuso (un toast sotto un dialog modale non si vedrebbe). */
  const finish = (msg?: string) => {
    message.current = msg ?? null;
    setLive(null);
  };
  useEffect(() => {
    if (live) return;
    if (message.current) toast(message.current);
    message.current = null;
    if (saved.current) restoreFocus(saved.current);
    saved.current = null;
    pumpRef.current();
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  // le condizioni tornano buone: pagina visibile, altro dialog chiuso, pagina con navigazione
  useEffect(() => pumpRef.current(), [active, visible, other]);

  // durante un invio il dialog non si tocca; se l'invio fallisce `sending` torna falso e le regole sotto si applicano
  const sending = useIsMutating({ mutationKey: live ? (live.kind === "check" ? checkAnswerKey(live.id) : moveAnswerKey(live.id)) : ["gestore", "check-answer", "-"] }) > 0;
  // pagina senza navigazione o /gestore/verifiche: il dialog si chiude e la verifica torna in testa alla coda
  useEffect(() => {
    if (active || !live || sending) return;
    queue.current.unshift({ kind: live.kind, id: live.id });
    finish();
  }, [active, live, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  // `?verifica=<id>` compare (Indietro/Avanti) mentre il dialog in diretta mostra la stessa verifica: resta solo quello del link
  useEffect(() => {
    if (live?.kind === "check" && !sending && sameOpen(live.id)) finish();
  }, [search, live, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  // si apre la prenotazione della richiesta mostrata (Indietro/Avanti, un link): il banner è lì, il dialog si chiude
  useEffect(() => {
    if (live?.kind === "move" && !sending && openBooking === live.request.bookingId) finish();
  }, [openBooking, live, sending]); // eslint-disable-line react-hooks/exhaustive-deps

  const outcome = (id: string) => (o: CheckOutcome) => {
    const cur = liveRef.current;
    if (!alive.current || cur?.kind !== "check" || cur.id !== id) return; // difensivo: oggi un esito in ritardo è già scartato altrove (locked, riapertura forzata, alive di CheckAnswer)
    finish(o.kind === "booked" ? t("gestore.booking.prenotazione-effettuata") : o.kind === "stale" ? t("gestore.checks.no-longer-valid") : o.kind === "closed" ? t(o.byPhone ? "gestore.checks.answeredByPhone" : "gestore.checks.stale") : outcomeMessage(o, t));
  };

  /** Esito della risposta a una richiesta: chiude il dialog col messaggio; un errore da riprovare resta nel contenuto (un toast sotto il dialog non si vedrebbe). */
  const moveResult = (id: string) => (r: MoveAnswerResult) => {
    const cur = liveRef.current;
    if (!alive.current || cur?.kind !== "move" || cur.id !== id) return;
    if (r.ok || r.gone) finish(r.message);
    else setMoveError(r.message);
  };

  /** true = da ignorare. Nei primi 500 ms tutto; poi i clic nati prima dell'apertura (l'inizio si usa una volta sola). */
  const blocked = (e?: Event) => {
    const began = e?.type === "click" ? down.current : null;
    if (e?.type === "click") down.current = null;
    return Date.now() - openedAt.current < GUARD_MS || (began !== null && began < openedAt.current);
  };

  if (!live) return null;
  return <LiveDialog live={live} onClose={() => finish()} onOutcome={outcome(live.id)} onMove={moveResult(live.id)} moveError={moveError} guard={(e) => blocked(e.nativeEvent)} blocked={blocked} />;
}

/** Montato una volta nel layout del gestore; con la sessione (o un altro utente) coda e dialog si azzerano. */
export function LiveCheckHost() {
  const userId = useMe().data?.user?.id;
  return userId ? <Host key={userId} /> : null;
}
