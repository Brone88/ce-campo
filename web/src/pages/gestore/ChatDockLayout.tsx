import { useEffect, useMemo, useRef, useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { Outlet, useLocation, useMatch } from "react-router-dom";
import { CHAT_POST_KEY } from "../../core/chat/useChatController";
import { useMe } from "../../core/session";
import { DOCK_QUERY, useMediaQuery } from "../../lib/useMediaQuery";
import { ChatDock } from "./ChatDock";
import { DockContext } from "../../core/chat/dockContext";
import { TutorialHost } from "../../components/Tutorial/Tutorial";
import { useNavFrameShown } from "../../components/BottomNav/navFrame";
import { LiveCheckHost } from "./LiveChecks";

/**
 * Layout senza path per le route del gestore: resta montato tra una pagina e l'altra, così la chat fissa
 * conserva bozza, messaggi in invio e scroll. Si monta da 1280px, con il telefono verificato, su ogni pagina
 * tranne `/gestore/verifiche`; `/gestore` (la chat grande) in quel caso porta al Calendario.
 * Smonta con la sessione: la bozza non sopravvive al logout.
 */
export function ChatDockLayout() {
  const wide = useMediaQuery(DOCK_QUERY);
  const phone = useMe().data?.verification.phone === true;
  const { pathname, search, state } = useLocation();
  // `useMatch` segue le regole del router (maiuscole e `/` finale comprese), come le route.
  const bigChat = useMatch("/gestore");
  const verifying = useMatch("/gestore/verifiche");
  const calendar = useMatch("/gestore/calendario");
  const navShown = useNavFrameShown();
  const docked = wide && phone && !verifying;
  // apertura da un link di verifica o prenotazione: il tutorial non si mette in mezzo
  const params = new URLSearchParams(search);
  const hasUrgentLink = params.has("verifica") || params.has("prenotazione");
  const draft = useRef("");
  // Avviso «richiesta annullata»: letto una volta sola all'arrivo; vale per la prima pagina con la chat fissa
  // e sparisce al primo cambio pagina (conta solo il percorso), senza tornare con Indietro o ricaricando.
  const [cancelled, setCancelled] = useState(() => (state as { notice?: string } | null)?.notice === "deletion_cancelled");
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (!cancelled || bigChat) return; // passaggio al Calendario in corso, o chat grande: lì lo mostra Home
    if (!docked) return setCancelled(false); // già visto nella chat grande, o pagina senza chat fissa
    if (first.current === null) first.current = pathname;
    else if (first.current !== pathname) setCancelled(false);
  }, [cancelled, bigChat, docked, pathname]);
  // Segnale per swUpdate (vedi useChatController): un invio in corso, di qualunque chat, blocca il reload.
  const sending = useIsMutating({ mutationKey: CHAT_POST_KEY }) > 0;
  useEffect(() => {
    if (!sending) return;
    document.body.dataset.chatBusy = "1";
    return () => void delete document.body.dataset.chatBusy;
  }, [sending]);
  const value = useMemo(() => ({ docked, draft, busyManaged: true, deletionCancelled: cancelled }), [docked, cancelled]);
  return (
    <DockContext.Provider value={value}>
      <Outlet />
      {docked && <ChatDock />}
      <LiveCheckHost />
      <TutorialHost serie="gestore" autoOpen={phone && !!(wide ? calendar : bigChat) && !hasUrgentLink} ready={navShown} />
    </DockContext.Provider>
  );
}
