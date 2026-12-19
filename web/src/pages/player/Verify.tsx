import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ContactChange } from "../../components/ContactChange/ContactChange";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, apiUrl } from "../../core/api";
import { clearResume, hasResume, loadDraft, setVerifyContext, takeVerifyContext } from "../../core/draft";
import { ME_KEY, useMe } from "../../core/session";
import { BackLink } from "../../components/BackLink/BackLink";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame, PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

interface StepProps {
  index: number;
  done: boolean;
  title: string;
  sub?: string;
  /** Solo a passo completato (account): il valore attuale e il cambio. */
  detail?: ReactNode;
  children?: ReactNode;
}

export function Step({ index, done, title, sub, detail, children }: StepProps) {
  return (
    <section className={`${form.step} ${done ? form.done : ""}`}>
      <div className={form.stepHead}>
        <span className={form.stepNumber}>{index}</span>
        <div>
          <h2 className={form.stepTitle}>{title}</h2>
          {sub && <p className={form.stepSub}>{sub}</p>}
        </div>
      </div>
      {done && detail}
      {!done && children}
    </section>
  );
}

interface OtpFormProps {
  withPhone?: boolean;
  onRequest: (phone: string) => Promise<unknown>;
  onVerify: (code: string, phone: string) => Promise<unknown>;
  onVerified: () => void;
}

/** Richiesta del codice e verifica: lo stesso schema per email e telefono. */
export function OtpForm({ withPhone, onRequest, onVerify, onVerified }: OtpFormProps) {
  const t = useCopy();
  const toast = useToast();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);

  const request = async () => {
    setBusy(true);
    setWrong(false);
    try {
      await onRequest(phone);
      setSent(true);
      toast(t("verify.codeSent"));
    } catch {
      toast(t("err.generic"));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    setBusy(true);
    setWrong(false);
    try {
      await onVerify(code, phone);
      onVerified();
    } catch {
      setWrong(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={form.form}>
      {withPhone && (
        <FieldBox label={t("verify.phoneLabel")}>
          {(id) => <FieldInput id={id} type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
        </FieldBox>
      )}
      {sent ? (
        <>
          <FieldBox label={t("register.codice")} error={wrong ? t("register.codice-errato-o-scaduto-puoi-richied") : undefined}>
            {(id) => <FieldInput id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("register.x")} />}
          </FieldBox>
          <ActionButton disabled={busy || code.length < 4} onClick={() => void verify()}>
            {t("action.verifica-codice")}
          </ActionButton>
          <ActionButton variant="tertiary" disabled={busy} onClick={() => void request()}>
            {t("action.invia-un-nuovo-codice")}
          </ActionButton>
        </>
      ) : (
        <ActionButton disabled={busy || (withPhone && phone.trim().length < 6)} onClick={() => void request()}>
          {t("verify.sendCode")}
        </ActionButton>
      )}
    </div>
  );
}

/** «Cambia» di email o telefono del giocatore: legge i canali per sapere quale cadrebbe col cambio. */
function PlayerContactChange({ kind, current, hasPassword, hideCurrent, googleConfirm, onOpenChange }: { kind: "email" | "phone"; current: string; hasPassword: boolean; hideCurrent?: boolean; googleConfirm?: boolean; onOpenChange?: (open: boolean) => void }) {
  const channels = useQuery({ queryKey: ["me", "channels"], queryFn: () => api.me.channels() });
  const provider = kind === "email" ? "email" : "whatsapp";
  const linked = !!channels.data?.channels.some((c) => c.provider === provider && c.linked);
  return <ContactChange kind={kind} role="player" current={current} channelLinked={linked} channelsPath="/account/canali" hasPassword={hasPassword} hideCurrent={hideCurrent} googleConfirm={googleConfirm} onOpenChange={onOpenChange} />;
}

/**
 * UC26 Stato 2 e 3: verifica di email, telefono e identità (SPID o CIE), poi «Sei pronto a prenotare.»
 * Il wizard (`/verifiche`, senza menu) ha due passi: il telefono con «Continua», poi (`?passo=altre`) email e
 * identità con «Salta» sempre attivo; dall'account (`/account/verifiche`, con menu) c'è sempre l'elenco dei tre
 * step, mai lo Stato 3.
 */
export function Verify({ context = "wizard" }: { context?: "wizard" | "account" }) {
  const t = useCopy();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const identity = params.get("identity");
  /** «Cambia email» aperto sotto il modulo del codice: modulo e sottotitolo si nascondono (resta un solo pulsante primario) ma il modulo tiene il suo stato. */
  const [changingEmail, setChangingEmail] = useState(false);
  const [identityError, setIdentityError] = useState(false);
  const account = context === "account";
  const second = !account && params.get("passo") === "altre";

  // il server rimanda sempre a /verifiche: se il giro SPID è partito dall'account, si torna lì
  // (il ref evita di consumare il segno due volte quando l'effetto riparte in sviluppo)
  const toAccount = useRef<boolean | null>(null);
  useEffect(() => {
    if (!identity) return;
    if (!account) {
      if (toAccount.current === null) toAccount.current = takeVerifyContext();
      if (toAccount.current) {
        navigate(`/account/verifiche?identity=${encodeURIComponent(identity)}`, { replace: true });
        return;
      }
    }
    setIdentityError(identity === "error");
    void qc.invalidateQueries({ queryKey: ME_KEY });
    setParams(account ? {} : { passo: "altre" }, { replace: true });
  }, [account, identity, navigate, qc, setParams]);

  // ricerca interrotta da verification_required: a verifiche complete si torna al calendario (dalla bozza)
  const resume = !!me?.canBook && hasResume() && !!loadDraft();
  useEffect(() => {
    if (!resume) return;
    clearResume();
    navigate("/prenota/calendario", { replace: true, state: { fromDraft: true } });
  }, [resume, navigate]);

  // il secondo passo presuppone il telefono verificato
  const backToPhone = second && !!me && !me.verification.phone && !me.canBook;
  useEffect(() => {
    if (backToPhone) navigate("/verifiche", { replace: true });
  }, [backToPhone, navigate]);

  const refresh = () => void qc.invalidateQueries({ queryKey: ME_KEY });
  const hasPassword = !!me?.authMethods.some((m) => m.type === "password");
  if (!me || resume || backToPhone) return null;
  const v = me.verification;
  const Frame = account ? PlayerFrame : PlainFrame;

  const change = (kind: "email" | "phone", hideCurrent?: boolean) => (
    <PlayerContactChange kind={kind} current={(kind === "email" ? me.user.email : me.user.phone) ?? ""} hasPassword={hasPassword} hideCurrent={hideCurrent} googleConfirm={!hasPassword && !v.email} onOpenChange={hideCurrent ? setChangingEmail : undefined} />
  );
  const emailStep = (index: number) => (
    <Step
      index={index}
      done={v.email}
      title={v.email ? t("register.email-verificata") : t("verify.email")}
      sub={(account && v.email) || changingEmail ? undefined : t("register.inserisci-il-codice-ricevuto")}
      detail={account ? change("email") : undefined}
    >
      <div hidden={changingEmail}>
        <OtpForm onRequest={() => api.auth.emailOtpRequest({})} onVerify={(code) => api.auth.emailOtpVerify({ code })} onVerified={refresh} />
      </div>
      {account && change("email", true)}
    </Step>
  );
  const phoneStep = (index: number) => (
    <Step
      index={index}
      done={v.phone}
      title={v.phone ? t("verify.phoneVerified") : t("register.conferma-il-telefono")}
      sub={account && v.phone ? undefined : t("register.inserisci-il-codice-ricevuto")}
      detail={account ? change("phone") : undefined}
    >
      <OtpForm withPhone onRequest={(phone) => api.auth.phoneOtpRequest({ phone })} onVerify={(code, phone) => api.auth.phoneOtpVerify({ phone, code })} onVerified={refresh} />
    </Step>
  );
  const identityStep = (index: number) => (
    <Step index={index} done={v.identity} title={v.identity ? t("verify.identityVerified") : t("register.verifica-identita")} sub={t("register.completa-spid-o-cie")}>
      <ActionButton
        variant="tertiary"
        onClick={() => {
          // nel wizard un segno rimasto da un giro SPID abbandonato dall'account non deve dirottarlo
          if (account) setVerifyContext();
          else takeVerifyContext();
          window.location.assign(apiUrl("/identity/spid/start"));
        }}
      >
        {t("verify.spid")}
      </ActionButton>
    </Step>
  );

  if (me.canBook && !account) {
    return (
      <PlainFrame>
        <h1 className={styles.title}>{t("register.sei-pronto-a-prenotare")}</h1>
        <p className={styles.lede}>{t("register.email-telefono-e-identita-verificati")}</p>
        <ActionButton to="/prenota">{t("action.apri-la-chat")}</ActionButton>
      </PlainFrame>
    );
  }

  return (
    <Frame>
      {account && <BackLink to="/account">{t("account.back")}</BackLink>}
      <h1 className={styles.title}>{t("register.verifica-il-tuo-profilo")}</h1>
      {identityError && (account || second) && <InfoNote>{t("verify.identityError")}</InfoNote>}
      <div className={form.steps}>
        {account ? (
          <>
            {emailStep(1)}
            {phoneStep(2)}
            {identityStep(3)}
          </>
        ) : second ? (
          <>
            {emailStep(2)}
            {identityStep(3)}
          </>
        ) : (
          phoneStep(1)
        )}
      </div>
      {!account && !second && (
        <ActionButton disabled={!v.phone} onClick={() => setParams({ passo: "altre" })}>
          {t("verify.continue")}
        </ActionButton>
      )}
      {second && (
        <>
          <ActionButton variant="tertiary" onClick={() => navigate("/prenota")}>
            {t("verify.skip")}
          </ActionButton>
          <InfoNote>{t("verify.skipNote")}</InfoNote>
        </>
      )}
    </Frame>
  );
}
