import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { ME_KEY, useMe } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import page from "../Page.module.css";
import { TelegramFlow, WhatsAppFlow } from "../player/Channels";
import form from "../player/Form.module.css";
import { Step } from "../player/Verify";
import g from "./Gestore.module.css";
import { GK, useActiveStructure } from "./hooks";
import { OtpStep } from "./OtpStep";

/** Telefono non ancora verificato: si chiede il numero, si invia il codice e si passa a «Verifica telefono». */
function PhoneGate({ initialPhone }: { initialPhone: string }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [phone, setPhone] = useState(initialPhone);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const request = async () => {
    await api.gestore.phoneOtpRequest({ phone });
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await request();
      setSent(true);
    } catch (err) {
      const c = err instanceof ApiError ? err.code : undefined;
      toast(c === "phone_in_use" ? t("gestore.otp.phoneInUse") : t("gestore.otp.sendFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    // `me` si rilegge: a telefono verificato la pagina passa da sola ai canali
    return <OtpStep phone={phone} onResend={request} onVerified={() => void qc.invalidateQueries({ queryKey: ME_KEY })} />;
  }
  return (
    <>
      <section>
        <h1 className={page.title}>{t("gestore.structure.verifica-telefono")}</h1>
      </section>
      <form className={form.form} onSubmit={send}>
        <FieldBox label={t("gestore.structure.telefono")}>
          {(id) => <FieldInput id={id} required type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
        </FieldBox>
        <ActionButton type="submit" disabled={busy || phone.trim().length < 6}>
          {t("verify.sendCode")}
        </ActionButton>
      </form>
    </>
  );
}

/** Collegamento facoltativo di Telegram e WhatsApp; «Salta» porta comunque alla home del gestore. */
function ChannelsStep() {
  const t = useCopy();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { active } = useActiveStructure();
  const channels = useQuery({ queryKey: GK.channels(active?.id), queryFn: () => api.gestore.channels(active?.id), enabled: !!active });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["gestore", "channels"] });
  const list = (channels.data?.channels ?? []).filter((c) => c.available && (c.provider === "telegram" || c.provider === "whatsapp"));
  const allLinked = list.length > 0 && list.every((c) => c.linked);

  return (
    <>
      <section>
        <h1 className={page.title}>{t("gestore.channels.canali-e-notifiche")}</h1>
        <p className={page.lede}>{t("gestore.channels.scegli-dove-ricevere-gli-aggiornamen")}</p>
      </section>
      <div className={form.steps}>
        {list.map((c, i) => (
          <Step
            key={c.provider}
            index={i + 1}
            done={c.linked}
            title={t(c.provider === "telegram" ? "gestore.channels.telegram" : "gestore.channels.whatsapp")}
            sub={c.linked ? t("account.collegato") : t("gestore.channels.opzionale-non-collegato")}
          >
            {c.provider === "telegram" ? <TelegramFlow onDone={refresh} label={t("gestore.channels.collega-e-verifica")} /> : <WhatsAppFlow onDone={refresh} label={t("gestore.channels.collega-e-verifica")} />}
          </Step>
        ))}
      </div>
      {allLinked ? (
        <ActionButton onClick={() => navigate("/gestore", { replace: true })}>{t("verify.continue")}</ActionButton>
      ) : (
        <>
          <ActionButton variant="secondary" onClick={() => navigate("/gestore", { replace: true })}>
            {t("verify.skip")}
          </ActionButton>
          <InfoNote>{t("gestore.verifiche.skipNote")}</InfoNote>
        </>
      )}
    </>
  );
}

/** `/gestore/verifiche`: telefono (se non ancora verificato), poi canali facoltativi. */
export function GestoreVerifiche() {
  const me = useMe().data;
  if (!me) return null;
  return <PlainFrame>{me.verification.phone ? <ChannelsStep /> : <PhoneGate initialPhone={me.user.phone ?? ""} />}</PlainFrame>;
}
