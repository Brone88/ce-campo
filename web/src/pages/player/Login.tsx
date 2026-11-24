import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { DELETION_CANCELLED_STATE } from "../../components/AccountDeletion/AccountDeletion";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { PasswordInput } from "../../components/PasswordInput/PasswordInput";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { useFeatures } from "../../config/ConfigProvider";
import { api, ApiError } from "../../core/api";
import { homeFor, useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** UC25: accesso con email e password, Google (se configurato). */
export function Login() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const setSession = useSetSession();
  const { providers } = useFeatures();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const googleError = params.get("error")?.startsWith("google_") ? params.get("error") : null;

  const from = (location.state as { from?: string } | null)?.from;
  const done = (me: Awaited<ReturnType<typeof api.auth.login>>) => {
    const { deletionCancelled, ...session } = me;
    setSession(session);
    // con l'avviso si va sempre alla home del ruolo: un `from` lo farebbe perdere
    if (deletionCancelled) return navigate(homeFor(me.user.role), { replace: true, state: DELETION_CANCELLED_STATE });
    navigate(me.user.role === "gestore" ? homeFor("gestore") : (from ?? homeFor(me.user.role)), { replace: true });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFailed(false);
    if (googleError) setParams({}, { replace: true });
    try {
      done(await api.auth.login({ email, password }));
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 400)) setFailed(true);
      else toast(t("err.network"));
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
            <ActionButton variant="tertiary" onClick={() => setFailed(false)}>
              {t("action.riprova")}
            </ActionButton>
            <ActionButton variant="tertiary" to="/recupera">
              {t("action.recupera-l-accesso")}
            </ActionButton>
          </div>
        </section>
      )}
      {!failed && googleError && (
        <section className={form.error} role="alert">
          <p>{t(googleError === "google_email_exists" ? "auth.googleEmailExists" : "auth.googleFailed")}</p>
        </section>
      )}
      <form className={form.form} onSubmit={submit}>
        <FieldBox label={t("auth.email")}>
          {(id) => <FieldInput id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("auth.luca-example-com")} />}
        </FieldBox>
        <FieldBox label={t("auth.password")}>
          {(id) => <PasswordInput id={id} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("auth.x")} />}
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
        <ActionButton variant="tertiary" to="/registrati">
          {t("action.crea-account")}
        </ActionButton>
      </div>
    </PlainFrame>
  );
}
