import { useEffect, useMemo, useRef } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { Outlet, useMatch } from "react-router-dom";
import { CHAT_POST_KEY } from "../../core/chat/useChatController";
import { useMe } from "../../core/session";
import { DOCK_QUERY, useMediaQuery } from "../../lib/useMediaQuery";
import { ChatDock } from "./ChatDock";
import { DockContext } from "../../core/chat/dockContext";

/**
 * Layout senza path per le route del gestore: resta montato tra una pagina e l'altra, così la chat fissa
 * conserva bozza, messaggi in invio e scroll. Si monta solo da 1280px, con il telefono verificato,
 * fuori da `/gestore` e `/gestore/verifiche`. Smonta con la sessione: la bozza non sopravvive al logout.
 */
export function ChatDockLayout() {
  const wide = useMediaQuery(DOCK_QUERY);
  const phone = useMe().data?.verification.phone === true;
  // Pagine con la chat grande (o in attesa della verifica del telefono): lì la chat fissa non c'è.
  // `useMatch` segue le regole del router (maiuscole e `/` finale comprese), come le route.
  const bigChat = useMatch("/gestore");
  const verifying = useMatch("/gestore/verifiche");
  const docked = wide && phone && !bigChat && !verifying;
  const draft = useRef("");
  // Segnale per swUpdate (vedi useChatController): un invio in corso, di qualunque chat, blocca il reload.
  const sending = useIsMutating({ mutationKey: CHAT_POST_KEY }) > 0;
  useEffect(() => {
    if (!sending) return;
    document.body.dataset.chatBusy = "1";
    return () => void delete document.body.dataset.chatBusy;
  }, [sending]);
  const value = useMemo(() => ({ docked, draft, busyManaged: true }), [docked]);
  return (
    <DockContext.Provider value={value}>
      <Outlet />
      {docked && <ChatDock />}
    </DockContext.Provider>
  );
}
