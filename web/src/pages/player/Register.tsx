import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { RegisterRequestSchema } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { PasswordInput } from "../../components/PasswordInput/PasswordInput";
import { TermsConsent } from "../../components/TermsConsent/TermsConsent";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, invalidNameField } from "../../core/api";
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
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState<{ field: "firstName" | "lastName" | "email" | "password"; message: string } | null>(null);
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
    // caratteri non ammessi nel nome (Trello #155): l'errore sta sotto il suo campo, senza passare dal server
    const badName = !RegisterRequestSchema.shape.firstName.safeParse(firstName).success ? "firstName" : !RegisterRequestSchema.shape.lastName.safeParse(lastName).success ? "lastName" : null;
    if (badName) return setError({ field: badName, message: t("register.invalidName") });
    setBusy(true);
    setError(null);
    try {
      setSession(await api.auth.register({ firstName, lastName, email, password, terms: true }));
      navigate("/verifiche", { replace: true });
    } catch (err) {
      const name = invalidNameField(err);
      if (err instanceof ApiError && err.code === "email_in_use") setError({ field: "email", message: t("register.exists") });
      else if (name === "firstName" || name === "lastName") setError({ field: name, message: t("register.invalidName") });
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
        <div className={form.pair}>
          <FieldBox label={t("register.nome")} error={error?.field === "firstName" ? error.message : undefined}>
            {(id) => <FieldInput id={id} autoComplete="given-name" required maxLength={60} value={firstName} onChange={(e) => edit(setFirstName)(e.target.value)} placeholder={t("register.luca")} />}
          </FieldBox>
          <FieldBox label={t("register.cognome")} error={error?.field === "lastName" ? error.message : undefined}>
            {(id) => <FieldInput id={id} autoComplete="family-name" required maxLength={60} value={lastName} onChange={(e) => edit(setLastName)(e.target.value)} placeholder={t("register.rossi")} />}
          </FieldBox>
        </div>
        <FieldBox label={t("register.email")} error={error?.field === "email" ? error.message : undefined}>
          {(id) => <FieldInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => edit(setEmail)(e.target.value)} placeholder={t("register.luca-example-com")} />}
        </FieldBox>
        <FieldBox label={t("register.password")} error={error?.field === "password" ? error.message : undefined}>
          {(id) => <PasswordInput id={id} autoComplete="new-password" minLength={8} required value={password} onChange={(e) => edit(setPassword)(e.target.value)} placeholder={t("register.scegli-una-password")} />}
        </FieldBox>
        <TermsConsent checked={terms} onChange={edit(setTerms)} />
        <ActionButton type="submit" disabled={busy || !terms}>
          {t("action.crea-account")}
        </ActionButton>
      </form>
      <ActionButton variant="tertiary" to="/accedi">
        {t("action.accedi")}
      </ActionButton>
    </PlainFrame>
  );
}
