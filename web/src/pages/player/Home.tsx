import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { ChatFormTabs } from "../../components/ChatFormTabs/ChatFormTabs";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { api } from "../../core/api";
import { clearResume } from "../../core/draft";
import { HeaderBell } from "../../components/AppHeader/AppHeader";
import { ChatView } from "../../core/chat/ChatView";
import { useMe } from "../../core/session";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import ledger from "../../assets/ledger.webp";
import styles from "../Page.module.css";
import home from "./Home.module.css";

/** UC01 / UC02: la chat è l'ingresso principale. Senza verifiche complete resta solo la conversazione informativa (D13 bis). */
export function PlayerHome() {
  const t = useCopy();
  useEffect(() => clearResume(), []);
  const me = useMe().data;
  const canBook = me?.canBook ?? false;
  const active = useQuery({ queryKey: ["search", "active"], queryFn: () => api.player.activeSearch(), enabled: canBook });
  const activeId = active.data?.search?.id;

  return (
    <ChatView
      composerVariant={canBook ? "default" : "info"}
      bell={<HeaderBell />}
      tabs={canBook ? <ChatFormTabs /> : undefined}
      intro={({ empty }) => (
        <>
          {canBook && empty && (
            <section className={home.empty}>
              <img className={home.illustration} src={ledger} alt="" />
              <p className={home.eyebrow}>{t("player.home.emptyEyebrow")}</p>
              <h1 className={cx(styles.title, home.title)}>{t("player.home.emptyTitle")}</h1>
              <p className={cx(styles.lede, home.lede)}>{t("player.home.emptyLede")}</p>
            </section>
          )}
          <DeletionCancelledNote />
          {canBook ? (
            activeId && (
              <ActionButton variant="tertiary" to={`/prenota/ricerca/${activeId}`}>
                {t("history.activeSearch")}
              </ActionButton>
            )
          ) : (
            <ResultCard state="pending" title={t("player.home.completa-il-tuo-accesso")} field={t("player.home.puoi-parlare-con-agentname-per-invia")}>
              <ActionButton to="/account/verifiche">{t("action.completa-le-verifiche")}</ActionButton>
            </ResultCard>
          )}
        </>
      )}
    />
  );
}
