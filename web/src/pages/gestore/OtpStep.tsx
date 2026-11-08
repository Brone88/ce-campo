import { useState, type FormEvent } from "react";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";

interface OtpStepProps {
  phone: string;
  onResend: () => Promise<void>;
  onVerified: () => void;
}

/** UC27 «COLLEGAMENTO SICURO · Verifica telefono». Dopo la registrazione l'account esiste: non si torna al modulo. */
export function OtpStep({ phone, onResend, onVerified }: OtpStepProps) {
  const t = useCopy();
  const toast = useToast();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.gestore.phoneOtpVerify({ phone, code });
      onVerified();
    } catch (err) {
      const c = err instanceof ApiError ? err.code : undefined;
      if (c === "send_failed") {
        // Errore tecnico del provider: il codice non e' stato giudicato, quindi nessun errore sul campo.
        toast(t("gestore.otp.sendFailed"));
        return;
      }
      setError(c === "expired" ? t("gestore.otp.expired") : t("gestore.otp.invalid"));
    } finally {
      setBusy(false);
    }
  };
  const resend = async () => {
    setBusy(true);
    try {
      await onResend();
    } catch (err) {
      const c = err instanceof ApiError ? err.code : undefined;
      toast(c === "cooldown" ? t("gestore.otp.cooldown") : t("gestore.otp.sendFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section>
        <p className={g.heading}>{t("gestore.structure.collegamento-sicuro")}</p>
        <h1 className={page.title}>{t("gestore.structure.verifica-telefono")}</h1>
      </section>
      <form className={form.form} onSubmit={verify}>
        <FieldBox label={t("gestore.structure.codice-di-verifica")} error={error ?? undefined}>
          {(id) => <FieldInput id={id} inputMode="numeric" autoComplete="one-time-code" pattern="\d{4,8}" required value={code} onChange={(e) => setCode(e.target.value)} />}
        </FieldBox>
        <ActionButton type="submit" disabled={busy || !/^\d{4,8}$/.test(code)}>
          {t("gestore.structure.verifica-e-collega")}
        </ActionButton>
        <ActionButton variant="secondary" disabled={busy} onClick={() => void resend()}>
          {t("gestore.structure.invia-di-nuovo")}
        </ActionButton>
      </form>
    </>
  );
}
