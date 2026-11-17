import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { TermsConsent } from "../../components/TermsConsent/TermsConsent";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { useRevealError } from "../../lib/useRevealError";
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
  const [error, setError] = useState<{ field: "email" | "password"; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useRevealError(formRef, error);

  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!terms) return;
    setBusy(true);
    setError(null);
    try {
      setSession(await api.auth.register({ name, email, password, terms: true }));
      navigate("/verifiche", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "email_in_use") setError({ field: "email", message: t("register.exists") });
      else if (err instanceof ApiError && err.status < 500) setError({ field: "password", message: t("register.invalid") });
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PlainFrame>
      <h1 className={styles.title}>{t("register.la-tua-prossima-partita")}</h1>
      <form ref={formRef} className={form.form} onSubmit={submit}>
        <FieldBox label={t("register.nome")}>
          {(id) => <FieldInput id={id} autoComplete="name" required value={name} onChange={(e) => edit(setName)(e.target.value)} placeholder={t("register.luca-rossi")} />}
        </FieldBox>
        <FieldBox label={t("register.email")} error={error?.field === "email" ? error.message : undefined}>
          {(id) => <FieldInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => edit(setEmail)(e.target.value)} placeholder={t("register.luca-example-com")} />}
        </FieldBox>
        <FieldBox label={t("register.password")} error={error?.field === "password" ? error.message : undefined}>
          {(id) => <FieldInput id={id} type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => edit(setPassword)(e.target.value)} placeholder={t("register.scegli-una-password")} />}
        </FieldBox>
        <TermsConsent checked={terms} onChange={edit(setTerms)} />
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
