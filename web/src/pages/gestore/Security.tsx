import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { ContactChange } from "../../components/ContactChange/ContactChange";
import { api } from "../../core/api";
import { ME_KEY, useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import { OtpForm, Step } from "../player/Verify";
import { GK, useActiveStructure } from "./hooks";

/** «Dati e sicurezza» del gestore: email e telefono dell'account, con il cambio. */
export function GestoreSecurity() {
  const t = useCopy();
  const qc = useQueryClient();
  const me = useMe().data;
  const { active } = useActiveStructure();
  const channels = useQuery({ queryKey: GK.channels(active?.id), queryFn: () => api.gestore.channels(active?.id), enabled: !!active });
  /** «Cambia email» aperto: modulo del codice e sottotitolo si nascondono, il modulo tiene il suo stato. */
  const [changingEmail, setChangingEmail] = useState(false);
  if (!me) return null;
  const linked = (provider: "email" | "whatsapp") => !!channels.data?.channels.some((c) => c.provider === provider && c.linked);
  const hasPassword = me.authMethods.some((m) => m.type === "password");
  const email = me.user.email ?? "";
  const change = (kind: "email" | "phone", hideCurrent?: boolean) => (
    <ContactChange
      kind={kind}
      role="gestore"
      current={(kind === "email" ? me.user.email : me.user.phone) ?? ""}
      channelLinked={linked(kind === "email" ? "email" : "whatsapp")}
      channelsPath="/gestore/account/canali"
      hasPassword={hasPassword}
      hideCurrent={hideCurrent}
      googleConfirm={!hasPassword && !me.verification.email}
      onOpenChange={hideCurrent ? setChangingEmail : undefined}
    />
  );

  return (
    <GestoreFrame>
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <h1 className={page.title}>{t("account.dati-e-sicurezza")}</h1>
      <div className={form.steps}>
        <Step
          index={1}
          done={me.verification.email}
          title={me.verification.email ? t("register.email-verificata") : t("verify.email")}
          sub={me.verification.email || changingEmail ? undefined : t("security.emailCodeTo", { email })}
          detail={change("email")}
        >
          <div hidden={changingEmail}>
            <OtpForm onRequest={() => api.auth.emailOtpRequest({})} onVerify={(code) => api.auth.emailOtpVerify({ code })} onVerified={() => void qc.invalidateQueries({ queryKey: ME_KEY })} />
          </div>
          {change("email", true)}
        </Step>
        <Step index={2} done={me.verification.phone} title={me.verification.phone ? t("verify.phoneVerified") : t("register.conferma-il-telefono")} detail={change("phone")}>
          <ActionButton variant="tertiary" to="/gestore/verifiche">
            {t("action.verifica-codice")}
          </ActionButton>
        </Step>
      </div>
    </GestoreFrame>
  );
}
