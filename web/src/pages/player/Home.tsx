import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { ChatEmptyState } from "../../components/ChatEmptyState/ChatEmptyState";
import { ChatFormTabs } from "../../components/ChatFormTabs/ChatFormTabs";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { TutorialHost } from "../../components/Tutorial/Tutorial";
import { clearResume } from "../../core/draft";
import { ChatView } from "../../core/chat/ChatView";
import { useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import { PlayerBell } from "./PlayerBell";
import { usePlanNotice } from "./PlanNotice";
import { activeSearchQuery } from "./queries";

/** UC01 / UC02: la chat è l'ingresso principale. Senza verifiche complete resta solo la conversazione informativa (D13 bis). */
export function PlayerHome() {
  const t = useCopy();
  useEffect(() => clearResume(), []);
  const me = useMe().data;
  const canBook = me?.canBook ?? false;
  const active = useQuery(activeSearchQuery(canBook));
  const notice = usePlanNotice();

  const pageReady = !!me && !(canBook && active.isLoading);

  return (
    <>
      <TutorialHost serie="giocatore" autoOpen ready={pageReady} />
      <ChatView
        composerVariant={canBook ? "default" : "info"}
        bell={<PlayerBell />}
        tabs={canBook ? <ChatFormTabs /> : undefined}
        notice={notice.content}
        noticeState={notice.state}
        pageReady={pageReady}
        intro={({ empty, ready: settled, hasAccessCard }) => {
          // Stato vuoto, schede e messaggi compaiono insieme, a dati arrivati: nessuna scheda sposta il blocco centrato o la conversazione.
          return (
            <>
              <ChatEmptyState
                visible={settled && canBook && empty}
                eyebrow={t("player.home.emptyEyebrow")}
                title={t("player.home.emptyTitle")}
                lede={t("player.home.emptyLede")}
              />
              {settled && (
                <div className={page.stack}>
                  <DeletionCancelledNote />
                  {!canBook && !hasAccessCard && (
                    <ResultCard state="pending" title={t("player.home.completa-il-tuo-accesso")} field={t("player.home.puoi-parlare-con-agentname-per-invia")}>
                      <ActionButton to="/account/verifiche">{t("action.completa-le-verifiche")}</ActionButton>
                    </ResultCard>
                  )}
                </div>
              )}
            </>
          );
        }}
      />
    </>
  );
}
