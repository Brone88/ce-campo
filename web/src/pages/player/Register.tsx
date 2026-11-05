import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

/** UC26 Stato 1: nome, email, password e accettazione di termini e informativa. */
export function Register() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const setSession = useSetSession();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!terms) return;
    setBusy(true);
    setError(null);
    try {
      setSession(await api.auth.register({ name, email, password, terms: true }));
      navigate("/verifiche", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setError(t("register.exists"));
      else if (err instanceof ApiError && err.status < 500) setError(t("register.invalid"));
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PlainFrame>
      <h1 className={styles.title}>{t("register.la-tua-prossima-partita")}</h1>
      <form className={form.form} onSubmit={submit}>
        <FieldBox label={t("register.nome")}>
          {(id) => <FieldInput id={id} autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} placeholder={t("register.luca-rossi")} />}
        </FieldBox>
        <FieldBox label={t("register.email")}>
          {(id) => <FieldInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("register.luca-example-com")} />}
        </FieldBox>
        <FieldBox label={t("register.password")} error={error ?? undefined}>
          {(id) => <FieldInput id={id} type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("register.scegli-una-password")} />}
        </FieldBox>
        <label className={form.check}>
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>{t("register.accetta-termini-e-informativa-privac")}</span>
        </label>
        <ActionButton type="submit" disabled={busy || !terms}>
          {t("action.crea-account")}
        </ActionButton>
      </form>
      <ActionButton variant="secondary" to="/accedi">
        {t("action.accedi")}
      </ActionButton>
    </PlainFrame>
  );
}
