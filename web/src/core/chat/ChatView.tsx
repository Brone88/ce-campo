/**
 * Chat dell'agente: `ChatView` rende l'intera schermata (intestazione, conversazione, composer persistente, navigazione)
 * e serve sia il giocatore sia il gestore: cambia solo `variant`. La logica sta in `useChatController`, la conversazione
 * in `ChatThread` (gli stessi pezzi della chat fissa del gestore).
 */
import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { activeSearchQuery } from "../../pages/player/queries";
import { AppHeader } from "../../components/AppHeader/AppHeader";
import { BottomNav } from "../../components/BottomNav/BottomNav";
import { Composer } from "../../components/Composer/Composer";
import { Screen } from "../../components/Screen/Screen";
import { useCopy } from "../../lib/useCopy";
import { useMe } from "../session";
import { useDock, useDraftProps } from "./dockContext";
import styles from "./Chat.module.css";
import { isAccessWidget } from "./bookingGroups";
import { ChatThread } from "./ChatThread";
import { PinnedBars, usePinnedOpen } from "./pinned";
import { useBookingGroups } from "./useBookingGroups";
import { CHAT_KEY, useChatController } from "./useChatController";
import { usePinnedPractices } from "./usePinnedPractices";

export { CHAT_KEY };

interface ChatViewProps {
  variant?: "player" | "gestore";
  /** `info`: chi non può ancora prenotare («Chiedi informazioni a …»). */
  composerVariant?: "default" | "info";
  /** Segnaposto del composer (gestore: «Comunica una variazione…»). */
  composerPlaceholder?: string;
  /** Campanella nell'intestazione (la passano la chat del giocatore e quella del gestore). */
  bell?: ReactNode;
  /** Menu «Chat / Calendario» sotto l'intestazione. */
  tabs?: ReactNode;
  /** Avviso del piano: striscia sotto l'intestazione, sopra le barre fissate (solo a pagina pronta). */
  notice?: ReactNode;
  noticeState?: "reached" | "alert";
  /**
   * Mostrato in cima alla conversazione (stato vuoto, gate). `empty` vale solo a cronologia caricata, così lo stato vuoto non lampeggia;
   * `hasAccessCard`: la conversazione ha già la scheda «Completa il tuo accesso» (l'intro non la ripete).
   * `ready` è falso mentre la cronologia si sta caricando (non quando la query è in pausa offline): la pagina aspetta a mostrare le schede, senza salti.
   */
  intro?: ReactNode | ((api: { send: (text: string) => void; empty: boolean; ready: boolean; hasAccessCard: boolean }) => ReactNode);
  /**
   * Dati della pagina che l'intro mostra (profilo, ricerca attiva, stato del servizio) ancora in arrivo. Finché è falso
   * non compaiono né l'intro né i messaggi: arrivano insieme, e una scheda in ritardo non spinge giù la conversazione.
   */
  pageReady?: boolean;
  /** «Vedi evento»: dal target di una scheda al percorso del dettaglio (vedi `useChatController`). Solo il gestore. */
  resolveNav?: (target: string, eventId?: string) => Promise<string>;
}

interface ComposerProps {
  variant: "default" | "info";
  placeholder?: string;
  onSubmit: (text: string) => void;
}

/** Composer del gestore: tiene la bozza condivisa con la chat fissa (da 1024px) e la svuota a ogni invio, a qualunque larghezza. */
function GestoreComposer({ variant, placeholder, onSubmit }: ComposerProps) {
  const draft = useDraftProps();
  const { draft: shared } = useDock();
  const submit = (text: string) => {
    if (shared) shared.current = "";
    onSubmit(text);
  };
  return <Composer variant={variant} onSubmit={submit} placeholder={placeholder} dictation="gestore" {...draft} />;
}

export function ChatView({ variant = "player", composerVariant = "default", composerPlaceholder, bell, tabs, notice, noticeState, intro, pageReady = true, resolveNav }: ChatViewProps) {
  const t = useCopy();
  // Scheda fissata e righe di riferimento: solo la chat del giocatore che può prenotare (il gestore e la chat informativa restano come sono)
  const canBook = useMe().data?.canBook === true;
  const enabled = variant === "player" && canBook;
  // la cronologia si mostra a ricerca attiva letta (o fallita): così all'apertura a freddo la sua scheda è intera fin dal primo disegno e non cresce da riga
  const activeQ = useQuery(activeSearchQuery(enabled));
  const chat = useChatController({ variant, pageReady: pageReady && (!enabled || activeQ.isFetched || activeQ.failureCount > 0), resolveNav });
  const { history, messages, visiblePending, send, ready, busy, setConfirmReset } = chat;
  // con un invio in corso (anche avviato da un'altra chat, dopo un rimontaggio) la chat del gestore non è vuota
  const empty = history.isSuccess && messages.length === 0 && visiblePending.length === 0 && !(variant === "gestore" && busy);
  const booking = useBookingGroups(messages, enabled, chat.history.isSuccess);
  // le pratiche fissate sono le stesse del Calendario, e lo stato aperto/chiuso sta sopra le pagine (core/chat/pinned)
  const { practices, groups: pinnedGroups } = usePinnedPractices(booking, enabled, ready);
  const { setOpenGroup } = usePinnedOpen();
  // si chiude quando parte un invio (composer o pulsanti di una scheda)
  useEffect(() => {
    if (busy) setOpenGroup(null);
  }, [busy, setOpenGroup]);
  // cambiano le altezze (barra, pannello, schede che si ridisegnano): chi era in fondo alla conversazione ci resta
  const atBottom = useRef(true);
  const skipNextResize = useRef(false);
  const endRef = chat.endRef;
  useEffect(() => {
    if (variant !== "player" || typeof ResizeObserver === "undefined") return;
    const end = endRef.current;
    const box = end?.parentElement;
    const thread = end?.previousElementSibling;
    if (!box || !thread) return;
    // Si lascia il fondo solo scorrendo verso l'alto: uno scroll programmatico che arriva nello stesso frame in cui il
    // contenuto cresce legge già la nuova altezza e sembrerebbe «non in fondo», ma scrollTop non è sceso.
    let lastTop = box.scrollTop;
    const onScroll = () => {
      const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
      if (gap < 40) atBottom.current = true;
      else if (box.scrollTop < lastTop) atBottom.current = false;
      lastTop = box.scrollTop;
    };
    const observer = new ResizeObserver(() => {
      // l'apertura di una riga a fisarmonica cambia l'altezza una volta: quella non si insegue, le successive sì
      if (skipNextResize.current) {
        skipNextResize.current = false;
        return;
      }
      if (atBottom.current) box.scrollTop = box.scrollHeight;
    });
    box.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(box);
    observer.observe(thread);
    return () => {
      box.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [endRef, variant]);
  const groups = booking ? { plan: booking.plan, source: booking.source, pinnedGroups, onOpenPinned: (group: string) => setOpenGroup(group), onToggleListing: () => void (skipNextResize.current = true) } : null;
  const intro_ = typeof intro === "function" ? intro({ send, empty, ready, hasAccessCard: messages.some((m) => m.widgets.some(isAccessWidget)) }) : intro;

  return (
    <Screen
      header={
        <AppHeader
          variant={variant}
          bell={bell}
          tabs={tabs}
          action={
            <button type="button" className={styles.newChat} onClick={() => setConfirmReset(true)} disabled={busy}>
              {t("chat.newChat")}
            </button>
          }
        />
      }
      notice={ready ? notice : undefined}
      noticeState={noticeState}
      pinned={practices.length > 0 ? <PinnedBars practices={practices} /> : undefined}
      composer={variant === "gestore" ? <GestoreComposer variant={composerVariant} onSubmit={send} placeholder={composerPlaceholder} /> : <Composer variant={composerVariant} onSubmit={send} placeholder={composerPlaceholder} dictation="player" />}
      nav={<BottomNav variant={variant} />}
      shell={variant === "gestore" ? "gestore" : undefined}
    >
      <ChatThread chat={chat} intro={intro_} groups={groups} />
    </Screen>
  );
}
