import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { api, apiUrl, ApiError, errorBody } from "../../core/api";
import { ME_KEY } from "../../core/session";
import form from "../../pages/player/Form.module.css";
import { useCopy } from "../../lib/useCopy";
import { ActionButton } from "../ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../FieldBox/FieldBox";
import { InfoNote } from "../InfoNote/InfoNote";
import { PasswordInput } from "../PasswordInput/PasswordInput";
import { useToast } from "../Toast/Toast";
import styles from "./ContactChange.module.css";

type Step = "idle" | "identity" | "contact" | "code";

/** Quale cambio ha mandato l'utente a Google: al ritorno si riapre quello (default email). Solo sessionStorage, in try/catch. */
const GOOGLE_KIND_KEY = "cecampo.contactChangeKind";
function rememberKind(kind: "email" | "phone"): void {
  try {
    sessionStorage.setItem(GOOGLE_KIND_KEY, kind);
  } catch {
    /* si ricade sull'email */
  }
}
function rememberedKind(): "email" | "phone" {
  try {
    return sessionStorage.getItem(GOOGLE_KIND_KEY) === "phone" ? "phone" : "email";
  } catch {
    return "email";
  }
}

interface ContactChangeProps {
  kind: "email" | "phone";
  role: "player" | "gestore";
  /** Email o telefono attuali dell'account. */
  current: string;
  /** WhatsApp oggi collegato: conta solo per il telefono (l'email segue da sola il nuovo indirizzo). */
  channelLinked: boolean;
  channelsPath: string;
  hasPassword: boolean;
  /** Email non ancora verificata: niente valore attuale, solo «Cambia email» sotto il modulo del codice. */
  hideCurrent?: boolean;
  /** Senza password e con email non verificata: la conferma d'identità passa da Google, nessun codice all'email. */
  googleConfirm?: boolean;
  /** Avvisa la pagina quando il cambio si apre o si chiude, per nascondere il modulo del codice. Deve essere stabile. */
  onOpenChange?: (open: boolean) => void;
}

interface DoneState {
  text: string;
  unlinked: boolean;
}

const DEFAULT_COOLDOWN = 60;

/** Per il confronto «uguale all'attuale»: senza spazi, trattini, punti e parentesi; senza prefisso vale +39. */
export function normalizePhone(p: string): string {
  const s = p.replace(/[\s\-.()]/g, "");
  if (s.startsWith("+")) return s;
  if (s.startsWith("00")) return `+${s.slice(2)}`;
  return `+39${s}`;
}

/** Cambio di email o telefono dall'account: conferma d'identità, nuovo recapito, codice sul nuovo recapito. */
export function ContactChange({ kind, role, current, channelLinked, channelsPath, hasPassword, hideCurrent, googleConfirm: googleProp, onOpenChange }: ContactChangeProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const googleConfirm = !!googleProp && !hasPassword;
  const baseMode = googleConfirm ? "google" : hasPassword ? "password" : "code";
  const [params, setParams] = useSearchParams();
  const conferma = params.get("conferma");
  // al ritorno da Google si parte già dal passo giusto, senza mostrare per un istante quello chiuso
  const [step, setStep] = useState<Step>(() => {
    if (!googleConfirm || !conferma || rememberedKind() !== kind) return "idle";
    if (conferma === "ok") return "contact";
    return conferma === "altro-account" || conferma === "errore" ? "identity" : "idle";
  });
  const [modeState, setMode] = useState<"password" | "code" | "google">(baseMode);
  const mode = googleConfirm ? "google" : modeState;
  const [password, setPassword] = useState("");
  const [idCode, setIdCode] = useState("");
  const [value, setValue] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [done, setDone] = useState<DoneState | null>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLElement>(null);
  const busyRef = useRef(false);
  const refocusChange = useRef(false);
  const focusDone = useRef(false);

  const open = step !== "idle";
  // prima del disegno: la pagina nasconde il modulo del codice senza lampeggio
  useLayoutEffect(() => {
    if (!open) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);

  // conto alla rovescia del «nuovo codice»
  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  // il fuoco segue il passo
  useEffect(() => {
    if (step === "idle") {
      if (refocusChange.current) changeRef.current?.focus();
      if (focusDone.current) doneRef.current?.focus();
      refocusChange.current = false;
      focusDone.current = false;
      return;
    }
    flowRef.current?.querySelector("input")?.focus();
  }, [step, done]);

  // dopo un errore sul campo il fuoco resta lì, col contenuto selezionato
  useEffect(() => {
    if (!error) return;
    const input = flowRef.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [error]);

  // ritorno da Google (?conferma=...): il parametro si toglie sempre, il flusso si riapre solo se la modalità google è applicabile
  useEffect(() => {
    if (!conferma || rememberedKind() !== kind) return;
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete("conferma");
        return n;
      },
      { replace: true },
    );
    if (!googleConfirm) return;
    if (conferma === "ok") {
      setDone(null);
      setError(undefined);
      setStep("contact");
    } else if (conferma === "altro-account" || conferma === "errore") {
      setDone(null);
      setStep("identity");
      setError(t(conferma === "altro-account" ? "contactChange.err.googleMismatch" : "contactChange.err.googleFailed"));
    }
  }, [conferma, kind, googleConfirm, setParams, t]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const cancel = () => {
    if (busyRef.current) return;
    setStep("idle");
    setPassword("");
    setIdCode("");
    setValue("");
    setCode("");
    setError(undefined);
    setLocked(false);
    refocusChange.current = true;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    cancel();
  };

  const status = (e: unknown) => (e instanceof ApiError ? e.status : 0);
  const code_ = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
  const retryAfter = (e: unknown) => errorBody<{ retryAfterSeconds?: number }>(e)?.retryAfterSeconds ?? DEFAULT_COOLDOWN;
  const generic = (e: unknown) => toast(e instanceof ApiError ? t("err.generic") : t("err.network"));

  // codice di conferma alla email attuale (solo chi non ha la password); parte dal clic su «Cambia»
  const sendIdentityCode = async (): Promise<boolean> => {
    try {
      await api.auth.reauthOtpRequest();
      setCooldown(DEFAULT_COOLDOWN);
      return true;
    } catch (e) {
      if (status(e) === 429 && code_(e) === "cooldown") {
        setCooldown(retryAfter(e));
        return true;
      }
      if (status(e) === 429) toast(t("contactChange.err.passwordLocked"));
      else if (status(e) === 502) toast(t("gestore.otp.sendFailed"));
      else generic(e);
      return false;
    }
  };

  const start = () =>
    void run(async () => {
      setDone(null);
      setError(undefined);
      setLocked(false);
      if (mode === "code" && !(await sendIdentityCode())) return;
      setStep("identity");
    });

  const resendIdentity = () =>
    void run(async () => {
      setError(undefined);
      if (await sendIdentityCode()) setIdCode("");
    });

  const startGoogle = () => {
    rememberKind(kind);
    window.location.assign(apiUrl("/api/auth/google/start?reauth=1"));
  };

  const submitIdentity = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError(undefined);
      try {
        if (mode === "password") await api.auth.reauthPassword({ password });
        else await api.auth.reauthOtpVerify({ code: idCode });
        setPassword("");
        setIdCode("");
        setStep("contact");
      } catch (err) {
        const s = status(err);
        const c = code_(err);
        if (mode === "password") {
          if (s === 409 && c === "no_password") {
            setMode("code");
            if (googleConfirm) return;
            if (await sendIdentityCode()) setIdCode("");
          } else if (s === 400) setError(t("contactChange.err.password"));
          else if (s === 429) setError(t("contactChange.err.passwordLocked"));
          else generic(err);
          return;
        }
        if (s === 400) setError(t("gestore.otp.invalid"));
        else if (s === 410 || s === 404) setError(t("contactChange.err.expired"));
        else if (s === 429) {
          if (c === "rate_limited") toast(t("contactChange.err.passwordLocked"));
          else setError(t("contactChange.err.locked"));
        } else if (s === 502) toast(t("gestore.otp.sendFailed"));
        else generic(err);
      }
    });
  };

  const target = () => (kind === "email" ? value.trim().toLowerCase() : value.trim());

  const sameAsCurrent = () => (kind === "email" ? target() === current.trim().toLowerCase() : normalizePhone(target()) === normalizePhone(current));

  const requestContact = async (resend: boolean): Promise<boolean> => {
    setError(undefined);
    const v = target();
    try {
      if (kind === "email") await api.auth.emailOtpRequest({ email: v });
      else if (role === "gestore") await api.gestore.phoneOtpRequest({ phone: v });
      else await api.auth.phoneOtpRequest({ phone: v });
      setCooldown(DEFAULT_COOLDOWN);
      return true;
    } catch (e) {
      const s = status(e);
      const c = code_(e);
      if (s === 403) {
        toast(t("contactChange.err.confirmExpired"));
        setMode(baseMode);
        if (baseMode === "code") await sendIdentityCode();
        setStep("identity");
      } else if (s === 429 && c === "cooldown") {
        const secs = retryAfter(e);
        setCooldown(secs);
        if (resend) toast(t("contactChange.err.cooldown", { seconds: secs }));
        else setError(t("contactChange.err.cooldown", { seconds: secs }));
      } else if (s === 429) toast(t("contactChange.err.passwordLocked"));
      else if (s === 409) setError(kind === "email" ? t("contactChange.err.emailInUse") : t("gestore.otp.phoneInUse"));
      else if (s === 400) setError(kind === "email" ? t("contactChange.err.invalid.email") : t("contactChange.err.invalid.phone"));
      else if (s === 502) toast(t("gestore.otp.sendFailed"));
      else generic(e);
      return false;
    }
  };

  const submitContact = (e: FormEvent) => {
    e.preventDefault();
    if (sameAsCurrent()) {
      setError(kind === "email" ? t("contactChange.err.same.email") : t("contactChange.err.same.phone"));
      return;
    }
    void run(async () => {
      if (await requestContact(false)) {
        setCode("");
        setLocked(false);
        setStep("code");
      }
    });
  };

  const resendContact = () =>
    void run(async () => {
      if (await requestContact(true)) {
        setCode("");
        setLocked(false);
      }
    });

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    // se il canale cade lo si deduce da come stava al momento dell'invio, prima di ricaricare i dati
    const wasLinked = channelLinked;
    void run(async () => {
      setError(undefined);
      const v = target();
      try {
        if (kind === "email") await api.auth.emailOtpVerify({ email: v, code });
        else if (role === "gestore") await api.gestore.phoneOtpVerify({ phone: v, code });
        else await api.auth.phoneOtpVerify({ phone: v, code });
      } catch (err) {
        const s = status(err);
        const c = code_(err);
        if (s === 400) setError(t("gestore.otp.invalid"));
        else if (s === 410 || s === 404) setError(t("contactChange.err.expired"));
        else if (s === 429) {
          if (c === "rate_limited") toast(t("contactChange.err.passwordLocked"));
          else {
            setError(t("contactChange.err.locked"));
            setLocked(true);
          }
        } else if (s === 409) {
          setStep("contact");
          setError(kind === "email" ? t("contactChange.err.emailInUse") : t("gestore.otp.phoneInUse"));
        } else if (s === 403) {
          toast(t("contactChange.err.confirmExpired"));
          setMode(baseMode);
          if (baseMode === "code") await sendIdentityCode();
          setStep("identity");
        } else if (s === 502) toast(t("gestore.otp.sendFailed"));
        else generic(err);
        return;
      }
      const parts =
        kind === "phone"
          ? [t("contactChange.done.phone"), wasLinked && t("contactChange.done.phone.unlinked"), role === "gestore" && t("contactChange.done.phone.gestore")]
          : [t("contactChange.done.email"), hasPassword && t("contactChange.done.email.login")];
      const text = parts.filter(Boolean).join(" ");
      void qc.invalidateQueries({ queryKey: ME_KEY });
      void qc.invalidateQueries({ queryKey: ["me", "channels"] });
      if (role === "gestore") void qc.invalidateQueries({ queryKey: ["gestore", "channels"] });
      setStep("idle");
      setValue("");
      setCode("");
      setCooldown(0);
      if (hideCurrent) {
        // l'email non verificata diventa verificata: il passo si ricompone e questo componente sparisce
        toast(text);
        return;
      }
      setDone({ text, unlinked: kind === "phone" && wasLinked });
      focusDone.current = true;
    });
  };

  const cancelButton = (
    <ActionButton variant="tertiary" disabled={busy} onClick={cancel}>
      {t("action.annulla")}
    </ActionButton>
  );
  const resendLabel = cooldown > 0 ? t("contactChange.resendIn", { seconds: cooldown }) : t("action.invia-un-nuovo-codice");
  const sixDigits = (s: string) => /^\d{6}$/.test(s);
  const codeOk = (s: string) => (kind === "phone" ? /^\d{4,8}$/.test(s) : sixDigits(s));
  const codeField = (id: string, v: string, set: (s: string) => void, max: number, pattern: string) => (
    <FieldInput id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={max} pattern={pattern} value={v} onChange={(e) => set(e.target.value)} placeholder={t("register.x")} />
  );

  if (step === "idle") {
    return (
      <div className={styles.flow}>
        {hideCurrent ? (
          <ActionButton variant="tertiary" size="sm" ref={changeRef} disabled={busy} onClick={start}>
            {t(kind === "email" ? "contactChange.change.email" : "contactChange.change.phone")}
          </ActionButton>
        ) : (
          <div className={styles.current}>
            <span className={styles.value}>{current}</span>
            <ActionButton variant="tertiary" size="sm" ref={changeRef} disabled={busy} aria-label={t(kind === "email" ? "contactChange.change.email" : "contactChange.change.phone")} onClick={start}>
              {t("contactChange.change")}
            </ActionButton>
          </div>
        )}
        {done && (
          <div ref={doneRef} tabIndex={-1} role="status" className={styles.done}>
            <InfoNote>{done.text}</InfoNote>
            {done.unlinked && (
              <ActionButton variant="tertiary" to={channelsPath}>
                {t("channels.linkWhatsapp")}
              </ActionButton>
            )}
          </div>
        )}
      </div>
    );
  }

  const titleId = `cc-${kind}-title`;
  const titles: Record<Exclude<Step, "idle">, string> = {
    identity: t("contactChange.identity.title"),
    contact: t(kind === "email" ? "contactChange.new.title.email" : "contactChange.new.title.phone"),
    code: t("contactChange.code.title"),
  };

  return (
    <section ref={flowRef} className={styles.flow} aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <h3 id={titleId} className={styles.flowTitle}>
        {titles[step]}
      </h3>

      {step === "identity" && mode === "google" && (
        <div className={form.form}>
          {error && (
            <section className={form.error} role="alert">
              {error}
            </section>
          )}
          <ActionButton onClick={startGoogle}>{t("contactChange.identity.google")}</ActionButton>
          {cancelButton}
        </div>
      )}

      {step === "identity" && mode !== "google" && (
        <form className={form.form} onSubmit={submitIdentity}>
          {mode === "code" && <p className={form.stepSub}>{t("contactChange.sentTo", { target: current })}</p>}
          {mode === "password" ? (
            <FieldBox label={t("contactChange.identity.password")} error={error}>
              {(id) => <PasswordInput id={id} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
            </FieldBox>
          ) : (
            <FieldBox label={t("contactChange.identity.code")} error={error}>
              {(id) => codeField(id, idCode, setIdCode, 6, "\\d{6}")}
            </FieldBox>
          )}
          <ActionButton type="submit" disabled={busy || (mode === "password" ? password === "" : !sixDigits(idCode))}>
            {t("verify.continue")}
          </ActionButton>
          {mode === "code" && (
            <ActionButton variant="tertiary" disabled={busy || cooldown > 0} onClick={resendIdentity}>
              {resendLabel}
            </ActionButton>
          )}
          {cancelButton}
        </form>
      )}

      {step === "contact" && (
        <form className={form.form} onSubmit={submitContact}>
          <FieldBox label={t(kind === "email" ? "contactChange.new.label.email" : "contactChange.new.label.phone")} info={t("contactChange.new.info")} error={error}>
            {(id) =>
              kind === "email" ? (
                <FieldInput id={id} type="email" autoComplete="email" inputMode="email" value={value} onChange={(e) => setValue(e.target.value)} />
              ) : (
                <FieldInput id={id} type="tel" autoComplete="tel" inputMode="tel" value={value} onChange={(e) => setValue(e.target.value)} />
              )
            }
          </FieldBox>
          {kind === "phone" && channelLinked && <InfoNote>{t("contactChange.warn.whatsapp")}</InfoNote>}
          {kind === "phone" && role === "gestore" && <InfoNote>{t("contactChange.warn.gestore")}</InfoNote>}
          {kind === "email" && <InfoNote>{t("contactChange.warn.sessions")}</InfoNote>}
          <ActionButton type="submit" disabled={busy || (kind === "phone" ? value.trim().length < 6 : value.trim() === "")}>
            {t("verify.sendCode")}
          </ActionButton>
          {cancelButton}
        </form>
      )}

      {step === "code" && (
        <form className={form.form} onSubmit={submitCode}>
          <p className={form.stepSub}>{t("contactChange.sentTo", { target: value.trim() })}</p>
          <FieldBox label={t("register.codice")} error={error}>
            {(id) => codeField(id, code, setCode, kind === "phone" ? 8 : 6, kind === "phone" ? "\\d{4,8}" : "\\d{6}")}
          </FieldBox>
          <ActionButton type="submit" disabled={busy || locked || !codeOk(code)}>
            {t("action.verifica-codice")}
          </ActionButton>
          <div className={form.actions}>
            <ActionButton variant="tertiary" size="sm" disabled={busy || cooldown > 0} onClick={resendContact}>
              {resendLabel}
            </ActionButton>
            <ActionButton
              variant="tertiary"
              size="sm"
              disabled={busy}
              onClick={() => {
                setCode("");
                setError(undefined);
                setLocked(false);
                setStep("contact");
              }}
            >
              {t(kind === "email" ? "contactChange.fix.email" : "contactChange.fix.phone")}
            </ActionButton>
          </div>
          {cancelButton}
        </form>
      )}
    </section>
  );
}
