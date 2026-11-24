import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { PasswordInput } from "../../components/PasswordInput/PasswordInput";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** UC25: richiesta del link di recupero (`/recupera`) e scelta della nuova password (`/recupera?token=…`). */
export function Recover() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | undefined>();

  const forgot = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setEmailError(undefined);
    try {
      await api.auth.passwordForgot({ email });
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "email_not_found") setEmailError(t("auth.emailNotFound"));
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setInvalid(false);
    try {
      await api.auth.passwordReset({ token, password });
      toast(t("auth.passwordSaved"));
      navigate("/accedi", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) setInvalid(true);
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  if (token) {
    return (
      <PlainFrame>
        <h1 className={styles.title}>{t("auth.recupera-l-accesso")}</h1>
        {invalid && (
          <InfoNote>
            {t("auth.resetInvalid")}
          </InfoNote>
        )}
        <form className={form.form} onSubmit={reset}>
          <FieldBox label={t("auth.newPassword")}>
            {(id) => <PasswordInput id={id} autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("register.scegli-una-password")} />}
          </FieldBox>
          <ActionButton type="submit" disabled={busy}>
            {t("auth.savePassword")}
          </ActionButton>
        </form>
        {invalid && (
          <ActionButton variant="tertiary" to="/recupera">
            {t("action.recupera-l-accesso")}
          </ActionButton>
        )}
      </PlainFrame>
    );
  }

  return (
    <PlainFrame>
      <h1 className={styles.title}>{t("auth.recupera-l-accesso")}</h1>
      <p className={styles.lede}>{t("auth.ti-invieremo-un-link-per-scegliere-u")}</p>
      {sent ? (
        <InfoNote>{t("auth.controlla-la-tua-email-se-il-link-no")}</InfoNote>
      ) : (
        <form className={form.form} onSubmit={forgot}>
          <FieldBox label={t("auth.email")} error={emailError}>
            {(id) => <FieldInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => {
                  setEmail(e.target.value);
                  setEmailError(undefined);
                }}
                placeholder={t("auth.luca-example-com")} />}
          </FieldBox>
          <ActionButton type="submit" disabled={busy}>
            {t("action.invia-link")}
          </ActionButton>
        </form>
      )}
      <ActionButton variant="tertiary" to="/accedi">
        {t("action.accedi")}
      </ActionButton>
    </PlainFrame>
  );
}
