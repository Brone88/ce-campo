import { AccountDeletion } from "../../components/AccountDeletion/AccountDeletion";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Row } from "../../components/Row/Row";
import { openTutorial } from "../../components/Tutorial/tutorialStore";
import { api } from "../../core/api";
import { useDock } from "../../core/chat/dockContext";
import { useLogout, useMe } from "../../core/session";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { SHELL_QUERY, useMediaQuery } from "../../lib/useMediaQuery";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { useActiveStructure, useServiceState } from "./hooks";
import { TrialNotice } from "./TrialNotice";

/** Selezione della struttura quando il gestore ne gestisce più d'una (le schermate dell'account lavorano su quella scelta). */
export function StructurePicker() {
  const t = useCopy();
  const { structures, active, select } = useActiveStructure();
  if (structures.length < 2) return null;
  return (
    <FieldBox label={t("gestore.home.struttura")}>
      {(id) => (
        <FieldSelect id={id} value={active?.id ?? ""} onChange={(e) => select(e.target.value)}>
          {structures.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </FieldSelect>
      )}
    </FieldBox>
  );
}

const CHANNEL_LABEL: Record<string, CopyKey> = {
  whatsapp: "account.whatsapp",
  telegram: "account.telegram",
  email: "account.email",
  phone: "account.phone",
  pwa: "app.title",
};

/** UC18 «Account gestore»: scorciatoie, «Verifica e canali» e, con gli strumenti demo, il cambio di ruolo. */
export function GestoreAccount() {
  const t = useCopy();
  const me = useMe().data;
  const logout = useLogout();
  const { active } = useActiveStructure();
  const { docked } = useDock();
  const service = useServiceState();
  const shell = useMediaQuery(SHELL_QUERY);

  if (!me) return null;
  const primary = t("account.primaryLine", { channel: t(CHANNEL_LABEL[me.primaryChannel] ?? "account.email") });

  return (
    <GestoreFrame width="wide">
      <section>
        <h1 className={page.title}>{t("gestore.home.account-gestore-2")}</h1>
        <p className={page.lede}>{t("gestore.home.impostazioni-di-agentname")}</p>
        {!docked && (
          <ActionButton variant="tertiary" to="/gestore" className={g.colsOne}>
            {t("gestore.home.torna-a-agentname")}
          </ActionButton>
        )}
      </section>

      {!shell && <TrialNotice s={service.data} />}

      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        <div className={`${g.stack} ${g.colsGrid}`}>
          <Row icon="building" arrow title={t("gestore.home.dati-struttura")} subtitle={t("gestore.home.nome-indirizzo-e-indicazioni-per-rag")} to="/gestore/account/struttura" />
          <Row icon="calendar" arrow title={t("gestore.home.campi")} subtitle={t("gestore.home.aggiungi-e-modifica-i-campi-della-st")} to="/gestore/account/campi" />
          <Row icon="info" arrow title={t("gestore.notice.accountTitle")} subtitle={t("gestore.notice.accountSubtitle")} to="/gestore/account/avvisi" />
          <Row icon="card" arrow title={t("gestore.home.abbonamento")} subtitle={t("gestore.home.prova-piano-e-rinnovo")} to="/gestore/account/abbonamento" />
          <Row icon="bell" arrow title={t("gestore.home.notifiche")} subtitle={t("gestore.home.canale-preferito-e-orari")} to="/gestore/account/canali" />
          <Row icon="account" arrow title={t("account.dati-e-sicurezza")} subtitle={t("gestore.home.securitySub")} to="/gestore/account/sicurezza" />
          <Row icon="play" title={t("tutorial.account.title")} subtitle={t("tutorial.account.sub")} onSelect={() => openTutorial("gestore", { fromAccount: true })} />
        </div>
      </div>

      <div className={g.cols}>
        <div className={`${g.colsGrid} ${g.colsSections}`}>
          <section className={`${g.card} ${g.section}`}>
            <h2 className={g.cardTitle}>{t("gestore.home.verifica-e-canali")}</h2>
            <p className={g.muted}>{t("gestore.home.telefono-verificato-in-registrazione")}</p>
            {me.verification.phone && <p className={g.muted}>{`✓ ${t("verify.phoneVerified")}`}</p>}
            <div className={g.badges}>
              <span className={`${g.badge} ${g.primary}`}>{primary}</span>
            </div>
            <ActionButton variant="tertiary" to="/gestore/account/canali">
              {t("gestore.home.gestisci-canali")}
            </ActionButton>
          </section>

          <section className={g.section}>
            <AccountDeletion role="gestore" structureName={active?.name ?? ""} />
          </section>
        </div>

        <section className={g.section}>
          <ActionButton variant="tertiary" onClick={() => void logout()}>
            {t("account.logout")}
          </ActionButton>
        </section>
      </div>
    </GestoreFrame>
  );
}
