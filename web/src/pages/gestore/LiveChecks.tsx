/**
 * Dialog in diretta (#104): quando arriva una `check.created` mentre il portale è aperto, la verifica si apre in un dialog
 * senza cambiare pagina. Uno alla volta, solo con la pagina visibile e nessun altro dialog; le altre aspettano in coda.
 * Entrano in coda solo gli eventi ricevuti dal vivo: le verifiche già in attesa al caricamento o dopo una riconnessione
 * aggiornano solo il numero del campanello.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useMatch } from "react-router-dom";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import type { GestoreCheck } from "@cecampo/shared";
import { Dialog } from "../../components/Dialog/Dialog";
import { openDialogCount, useOtherDialogOpen } from "../../components/Dialog/openDialogs";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useRealtimeEvent } from "../../core/realtime";
import { useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { checkAnswerKey, type AnswerGuard, type CheckOutcome } from "./CheckAnswer";
import g from "./Gestore.module.css";
import { restoreFocus, saveFocus, type FocusSnapshot } from "./focusMemory";
import { GK } from "./hooks";
import { useNavFrameShown } from "../../components/BottomNav/navFrame";
import { BookingCard, CheckCard, useAnswerDialog } from "./NotificationDetail";

/** Per questo tempo dall'apertura Esc, X e risposte sono ignorati: un tasto premuto mentre il dialog compare non deve rispondere. */
export const GUARD_MS = 500;
/** Attese tra i tentativi di lettura falliti: dopo il terzo nuovo tentativo la verifica si lascia (resta nel numero). */
const RETRY_MS = [1000, 3000, 9000];

type Live = { kind: "check"; id: string; check: GestoreCheck } | { kind: "booking"; id: string; path: string };

const subscribeVisible = (fn: () => void) => {
  document.addEventListener("visibilitychange", fn);
  return () => document.removeEventListener("visibilitychange", fn);
};
const useVisible = () => useSyncExternalStore(subscribeVisible, () => document.visibilityState === "visible", () => true);

function LiveDialog({ live, onClose, onOutcome, guard, blocked }: { live: Live; onClose: () => void; onOutcome: (o: CheckOutcome) => void; guard: AnswerGuard; blocked: (e?: Event) => boolean }) {
  const t = useCopy();
  const { open, locked, handleClose } = useAnswerDialog(live.kind === "check" ? checkAnswerKey(live.id) : null, onClose, () => blocked());
  const titleRef = useRef<HTMLHeadingElement>(null);
  // da verifica a prenotazione il dialog resta lo stesso: il focus va sul nuovo titolo (si confrontano i valori, non un flag, per StrictMode)
  const last = useRef(live.kind);
  useEffect(() => {
    if (live.kind !== last.current) {
      last.current = live.kind;
      titleRef.current?.focus();
    }
  }, [live.kind]);
  return (
    <Dialog live open={open} locked={locked} titleRef={titleRef} blockClose={blocked} onClose={handleClose} title={live.kind === "check" ? t("gestore.calendar.verifica-disponibilita") : t("gestore.booking.prenotazione-effettuata")}>
      <div className={g.detail}>
        {live.kind === "check" ? <CheckCard dialog check={live.check} onOutcome={onOutcome} guard={guard} /> : <BookingCard dialog stay id={live.id} />}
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
  const { pathname, search } = useLocation();
  const [live, setLiveState] = useState<Live | null>(null);

  // lo stato di questo render, letto dalle funzioni asincrone
  const env = useRef({ active, visible, search, pathname });
  env.current = { active, visible, search, pathname };
  const liveRef = useRef<Live | null>(null);
  const setLive = (v: Live | null) => {
    liveRef.current = v;
    setLiveState(v);
  };
  const alive = useRef(true);
  const queue = useRef<string[]>([]);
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
  const leave = (id: string) => {
    queue.current = queue.current.filter((x) => x !== id);
  };

  const load = async (id: string) => {
    let check: GestoreCheck;
    try {
      check = (await api.gestore.check(id)).check;
    } catch (e) {
      if (!alive.current) return;
      // 403/404 (o un server senza l'endpoint, che risponde non JSON): niente da mostrare, nessun nuovo tentativo
      if (e instanceof SyntaxError || (e instanceof ApiError && (e.status === 403 || e.status === 404))) return leave(id);
      const n = (tries.current.get(id) ?? 0) + 1;
      tries.current.set(id, n);
      if (n > RETRY_MS.length) return leave(id);
      waiting.current = true;
      timer.current = window.setTimeout(() => {
        waiting.current = false;
        pump();
      }, RETRY_MS[n - 1]);
      return;
    }
    if (!alive.current) return;
    if (check.status !== "CHECKING" || new Date(check.startAt).getTime() <= Date.now() || sameOpen(id)) return leave(id);
    // dopo la lettura le condizioni possono essere cambiate: la verifica resta in testa alla coda e si rilegge
    if (!ready()) return;
    leave(id);
    qc.setQueryData([...GK.checks, "one", id], check);
    saved.current ??= saveFocus();
    openedAt.current = Date.now();
    setLive({ kind: "check", id, check });
  };
  const pump = () => {
    if (busy.current || waiting.current || !ready()) return;
    const id = queue.current[0];
    if (!id) return;
    busy.current = true;
    void load(id).finally(() => {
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
    if (!id || seen.current.has(id)) return;
    seen.current.add(id);
    if (sameOpen(id)) return; // già aperta dal link: non si apre due volte
    queue.current.push(id);
    pumpRef.current();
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
  const sending = useIsMutating({ mutationKey: live?.kind === "check" ? checkAnswerKey(live.id) : ["gestore", "check-answer", "-"] }) > 0;
  // pagina senza navigazione o /gestore/verifiche: il dialog si chiude e la verifica torna in testa alla coda
  useEffect(() => {
    if (active || !live || sending) return;
    if (live.kind === "check") queue.current.unshift(live.id);
    finish();
  }, [active, live, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  // `?verifica=<id>` compare (Indietro/Avanti) mentre il dialog in diretta mostra la stessa verifica: resta solo quello del link
  useEffect(() => {
    if (live?.kind === "check" && !sending && sameOpen(live.id)) finish();
  }, [search, live, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  // la prenotazione mostrata: andare altrove (il link «Segnala variazione») la chiude
  useEffect(() => {
    if (live?.kind === "booking" && pathname !== live.path) finish();
  }, [pathname, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const outcome = (id: string) => (o: CheckOutcome) => {
    const cur = liveRef.current;
    if (!alive.current || cur?.kind !== "check" || cur.id !== id) return; // difensivo: oggi un esito in ritardo è già scartato altrove (locked, riapertura forzata, alive di CheckAnswer)
    if (o.kind === "booked") return setLive({ kind: "booking", id: o.bookingId, path: env.current.pathname });
    finish(o.kind === "stale" ? t("gestore.checks.no-longer-valid") : o.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
  };

  /** true = da ignorare. Nei primi 500 ms tutto; poi i clic nati prima dell'apertura (l'inizio si usa una volta sola). */
  const blocked = (e?: Event) => {
    const began = e?.type === "click" ? down.current : null;
    if (e?.type === "click") down.current = null;
    return Date.now() - openedAt.current < GUARD_MS || (began !== null && began < openedAt.current);
  };

  if (!live) return null;
  return <LiveDialog live={live} onClose={() => finish()} onOutcome={live.kind === "check" ? outcome(live.id) : () => {}} guard={(e) => blocked(e.nativeEvent)} blocked={blocked} />;
}

/** Montato una volta nel layout del gestore; con la sessione (o un altro utente) coda e dialog si azzerano. */
export function LiveCheckHost() {
  const userId = useMe().data?.user?.id;
  return userId ? <Host key={userId} /> : null;
}
