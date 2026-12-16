import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { AccountDeletion } from "../../components/AccountDeletion/AccountDeletion";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Row } from "../../components/Row/Row";
import { TutorialHost } from "../../components/Tutorial/Tutorial";
import { openTutorial } from "../../components/Tutorial/tutorialStore";
import { api } from "../../core/api";
import { clearResume } from "../../core/draft";
import { useLogout, useMe } from "../../core/session";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";
import { planQuery } from "./queries";

const CHANNEL_LABEL: Record<string, CopyKey> = {
  whatsapp: "account.whatsapp",
  telegram: "account.telegram",
  email: "account.email",
  phone: "account.phone",
  pwa: "app.title",
};

/** UC24: scorciatoie dell'account. */
export function Account() {
  const t = useCopy();
  const me = useMe().data;
  const logout = useLogout();
  useEffect(() => clearResume(), []);
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const plan = useQuery(planQuery()).data;
  if (!me) return null;

  const identity = me.verification.identity ? t("account.identityLine", { name: me.user.name }) : t("account.identityPending", { name: me.user.name });
  const channel = t("account.primaryLine", { channel: t(CHANNEL_LABEL[me.primaryChannel] ?? "account.email") });

  const planSub = !plan
    ? undefined
    : plan.plan === "trial"
      ? t("player.plan.account.row.sub.trial", { n: plan.daysRemaining ?? 0 })
      : plan.plan === "free"
        ? t("player.plan.account.row.sub.free", { pct: plan.usage?.pct ?? 0 })
        : t("player.plan.account.row.sub.paid");

  return (
    <PlayerFrame>
      <section>
        <h1 className={styles.title}>{t("account.il-tuo-account")}</h1>
        <p className={styles.lede}>{identity}</p>
      </section>
      <div className={form.form}>
        <Row icon="calendar" arrow title={t("account.preferenze-campi")} subtitle={t("account.ordine-esclusioni-e-modalita-di-pren")} to="/account/preferenze" />
        <Row icon="map-pin" arrow title={t("account.la-tua-posizione")} subtitle={prefs.data?.home?.label ?? t("account.positionNone")} to="/account/posizione" />
        <Row icon="chat" arrow title={t("account.come-ti-contattiamo")} subtitle={channel} to="/account/canali" />
        <Row icon="card" arrow title={t("player.plan.account.row.title")} subtitle={planSub} to="/account/piano" />
        <Row icon="account" arrow title={t("account.dati-e-sicurezza")} subtitle={t("account.profilo-e-verifiche")} to="/account/verifiche" />
        <Row icon="play" title={t("tutorial.account.title")} subtitle={t("tutorial.account.sub")} onSelect={() => openTutorial("giocatore", { fromAccount: true })} />
      </div>
      <TutorialHost serie="giocatore" />
      <AccountDeletion role="giocatore" />
      <ActionButton variant="tertiary" onClick={() => void logout()}>
        {t("account.logout")}
      </ActionButton>
    </PlayerFrame>
  );
}
