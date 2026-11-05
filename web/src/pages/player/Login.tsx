import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { startAuthentication } from "@simplewebauthn/browser";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { useFeatures } from "../../config/ConfigProvider";
import { api, ApiError } from "../../core/api";
import { homeFor, useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** UC25: accesso con email e password, Google (se configurato) e passkey. */
export function Login() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const setSession = useSetSession();
  const { providers } = useFeatures();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const from = (location.state as { from?: string } | null)?.from;
  const done = (me: Awaited<ReturnType<typeof api.auth.login>>) => {
    setSession(me);
    navigate(me.user.role === "gestore" ? homeFor("gestore") : (from ?? homeFor(me.user.role)), { replace: true });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      done(await api.auth.login({ email, password }));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 400)) setFailed(true);
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  const passkey = async () => {
    setBusy(true);
    try {
      const { options, challengeId } = await api.auth.passkeyLoginOptions();
      const response = await startAuthentication({ optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]["optionsJSON"] });
      done(await api.auth.passkeyLoginVerify({ challengeId, response: response as unknown as Record<string, unknown> }));
    } catch {
      toast(t("auth.passkeyFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PlainFrame>
      <h1 className={styles.title}>{t("auth.bentornato-in-campo")}</h1>
      {failed && (
        <section className={form.error} role="alert">
          <h2 className={form.errorTitle}>{t("auth.controlla-i-dati")}</h2>
          <p>{t("auth.email-o-password-non-corrette-riprov")}</p>
          <div className={form.pair}>
            <ActionButton variant="secondary" onClick={() => setFailed(false)}>
              {t("action.riprova")}
            </ActionButton>
            <ActionButton variant="secondary" to="/recupera">
              {t("action.recupera-l-accesso")}
            </ActionButton>
          </div>
        </section>
      )}
      <form className={form.form} onSubmit={submit}>
        <FieldBox label={t("auth.email")}>
          {(id) => <FieldInput id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("auth.luca-example-com")} />}
        </FieldBox>
        <FieldBox label={t("auth.password")}>
          {(id) => <FieldInput id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("auth.x")} />}
        </FieldBox>
        <ActionButton type="submit" disabled={busy}>
          {t("action.accedi")}
        </ActionButton>
      </form>
      <InfoNote>
        <Link to="/recupera">{t("auth.password-dimenticata-recupera-l-acce")}</Link>
      </InfoNote>
      <div className={form.stack}>
        {providers.google && (
          <ActionButton variant="secondary" onClick={() => window.location.assign(api.auth.googleStartUrl())}>
            {t("action.continua-con-google")}
          </ActionButton>
        )}
        <ActionButton variant="secondary" disabled={busy} onClick={() => void passkey()}>
          {t("action.usa-una-passkey")}
        </ActionButton>
        <ActionButton variant="secondary" to="/registrati">
          {t("action.crea-account")}
        </ActionButton>
      </div>
    </PlainFrame>
  );
}
