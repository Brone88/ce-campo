import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { PasswordInput } from "../../components/PasswordInput/PasswordInput";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo } from "../../admin/api";
import { AdminCentered } from "../../admin/AdminLayout";
import { Card, ErrorBox, Heading, ui } from "../../admin/ui";
import type { CopyKey } from "../../copy/it";

const ERRORS: Record<string, CopyKey> = {
  invalid_credentials: "adm.login.errInvalid",
  invalid_code: "adm.login.errCode",
  invalid_mfa_token: "adm.login.errExpired",
  locked: "adm.login.errLocked",
  admin_not_configured: "adm.login.notConfigured",
};

/** /admin/accesso: email + password, poi codice TOTP (docs/06 §3 e §4.1). */
export function AdminLogin() {
  const t = useCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ["admin", "config"], queryFn: () => adminApi.config(), retry: false });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [error, setError] = useState<CopyKey | null>(null);
  const [busy, setBusy] = useState(false);

  const notConfigured = config.data?.configured === false;
  const fail = (e: unknown) => {
    const code = errorInfo(e).code;
    setError((code && ERRORS[code]) || "adm.login.errGeneric");
    if (code === "invalid_mfa_token") {
      setMfaToken(null);
      setCode("");
    }
  };

  const onPassword = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await adminApi.login({ email, password });
      setMfaToken(r.mfaToken);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const onCode = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      const r = await adminApi.mfa({ mfaToken, code });
      qc.setQueryData(["admin", "me"], r);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(from && from.startsWith("/admin") ? from : "/admin", { replace: true });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminCentered>
      <Card>
        <Heading eyebrow={t("adm.login.eyebrow")} title={t("adm.login.title")} lede={t("adm.login.lede")} />
        {notConfigured && <ErrorBox>{t("adm.login.notConfigured")}</ErrorBox>}
        {error && !notConfigured && <ErrorBox>{t(error)}</ErrorBox>}
        {mfaToken === null ? (
          <form onSubmit={onPassword} className={ui.stack}>
            <FieldBox label={t("adm.login.email")}>
              {(id) => <FieldInput id={id} type="email" required autoComplete="username" placeholder={t("adm.login.emailPlaceholder")} value={email} onChange={(e) => setEmail(e.target.value)} disabled={notConfigured} />}
            </FieldBox>
            <FieldBox label={t("adm.login.password")}>
              {(id) => <PasswordInput id={id} required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={notConfigured} />}
            </FieldBox>
            <ActionButton size="sm" block type="submit" disabled={busy || notConfigured || config.isPending}>
              {t("adm.login.continue")}
            </ActionButton>
          </form>
        ) : (
          <form onSubmit={onCode} className={ui.stack}>
            <h2 className={ui.cardTitle}>{t("adm.login.mfaTitle")}</h2>
            <FieldBox label={t("adm.login.code")}>
              {(id) => (
                <FieldInput id={id} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required placeholder={t("adm.login.codeHint")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              )}
            </FieldBox>
            <ActionButton size="sm" block type="submit" disabled={busy || code.length !== 6}>
              {t("adm.login.submit")}
            </ActionButton>
          </form>
        )}
        <p className={ui.small}>{t("adm.login.small")}</p>
      </Card>
    </AdminCentered>
  );
}
