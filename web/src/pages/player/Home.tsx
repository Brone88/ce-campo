import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { api } from "../../core/api";
import { clearResume } from "../../core/draft";
import { HeaderBell } from "../../components/AppHeader/AppHeader";
import { ChatView } from "../../core/chat/ChatView";
import { useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import styles from "../Page.module.css";

/** UC01 / UC02: la chat è l'ingresso principale. Senza verifiche complete resta solo la conversazione informativa (D13 bis). */
export function PlayerHome() {
  const t = useCopy();
  const navigate = useNavigate();
  useEffect(() => clearResume(), []);
  const me = useMe().data;
  const canBook = me?.canBook ?? false;
  const active = useQuery({ queryKey: ["search", "active"], queryFn: () => api.player.activeSearch(), enabled: canBook });
  const activeId = active.data?.search?.id;
  const firstName = (me?.user.name ?? "").split(" ")[0] ?? "";

  return (
    <ChatView
      composerVariant={canBook ? "default" : "info"}
      bell={<HeaderBell />}
      intro={({ send, empty }) => (
        <>
          <section>
            <h1 className={styles.title}>{t("home.greeting", { name: firstName })}</h1>
            <p className={styles.lede}>{t("player.home.dimmi-quando-e-dove-vuoi-giocare-al")}</p>
          </section>
          <DeletionCancelledNote />
          {canBook ? (
            <>
              {activeId && (
                <ActionButton variant="secondary" to={`/prenota/ricerca/${activeId}`}>
                  {t("history.activeSearch")}
                </ActionButton>
              )}
              {empty && (
                <div className={styles.group}>
                  <ActionButton variant="secondary" onClick={() => send(t("action.venerdi-alle-21"))}>
                    {t("action.venerdi-alle-21")}
                  </ActionButton>
                  <ActionButton variant="secondary" onClick={() => send(t("action.ripeti-l-ultima-partita"))}>
                    {t("action.ripeti-l-ultima-partita")}
                  </ActionButton>
                  <ActionButton variant="secondary" onClick={() => navigate("/account/preferenze")}>
                    {t("action.scegli-i-campi")}
                  </ActionButton>
                </div>
              )}
              <ActionButton to="/prenota/modulo">{t("action.usa-il-modulo")}</ActionButton>
              {empty && <InfoNote>{t("player.home.abilitato-a-prenotare")}</InfoNote>}
            </>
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
