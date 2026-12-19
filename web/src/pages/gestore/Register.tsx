import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { GestoreRegisterSchema } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { StructureAddress, addressParts, emptyAddress, needsPick, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { PasswordInput } from "../../components/PasswordInput/PasswordInput";
import { TermsConsent } from "../../components/TermsConsent/TermsConsent";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, invalidNameField } from "../../core/api";
import { useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { useRevealError } from "../../lib/useRevealError";
import { PlainFrame } from "../frames";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";

/** UC27: registrazione del gestore (anonima) -> /gestore/verifiche, dove si verifica il telefono. */
export function GestoreRegister() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const setSession = useSetSession();
  const [params] = useSearchParams();
  const inviteToken = params.get("invite") ?? "";
  const invite = useQuery({
    queryKey: ["gestore", "invite", inviteToken],
    queryFn: () => api.gestore.inviteInfo(inviteToken),
    enabled: !!inviteToken,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  type Field = "structure" | "name" | "email" | "password";
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const errorOf = (f: Field) => (error?.field === f ? error.message : undefined);
  const [v, setV] = useState({ structure: "", notes: "", name: "", email: "", password: "", passwordRepeat: "" });
  const [address, setAddress] = useState<AddressValue>(emptyAddress);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [inviteGone, setInviteGone] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useRevealError(formRef, error);
  const [terms, setTerms] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => {
    setV((cur) => ({ ...cur, [k]: e.target.value }));
    setError(null);
    if (k === "password" || k === "passwordRepeat") setMismatch(false);
  };

  // Indirizzo dell'invito: precompilato una volta sola, poi il gestore lo corregge a mano.
  const prefilled = useRef(false);
  useEffect(() => {
    const d = invite.data;
    if (!d || prefilled.current) return;
    prefilled.current = true;
    // con le coordinate dell'admin l'indirizzo vale come scelto; senza, va riscelto dall'elenco
    const saved = savedAddress(d);
    setAddress(saved);
  }, [invite.data]);

  const inviteEmail = invite.data?.email;
  const inviteOk = !!inviteToken && !!invite.data;
  const email = inviteEmail ?? v.email;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!terms) return;
    const parts = addressParts(address);
    if (!parts) {
      setTriedSubmit(true);
      return;
    }
    if (v.password !== v.passwordRepeat) {
      setMismatch(true);
      return;
    }
    // caratteri non ammessi nello username (Trello #155): l'errore sta sotto il suo campo, senza passare dal server
    if (!GestoreRegisterSchema.shape.name.safeParse(v.name).success) {
      setError({ field: "name", message: t("register.invalidName") });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { street, streetNumber, postalCode, city, province, lat, lng } = parts;
      const me = await api.gestore.register({
        ...(v.name.trim() ? { name: v.name.trim() } : {}),
        email,
        password: v.password,
        terms: true,
        ...(inviteOk
          ? {
              inviteToken,
              address: {
                street,
                ...(streetNumber ? { streetNumber } : {}),
                postalCode,
                city,
                ...(province ? { province } : {}),
                lat,
                lng,
              },
            }
          : {
              structure: {
                name: v.structure,
                street,
                ...(streetNumber ? { streetNumber } : {}),
                postalCode,
                city,
                ...(province ? { province } : {}),
                lat,
                lng,
                ...(v.notes.trim() ? { entranceNotes: v.notes.trim() } : {}),
              },
            }),
      });
      setSession(me);
      // il telefono si verifica in /gestore/verifiche (numero, poi codice)
      navigate("/gestore/verifiche", { replace: true });
    } catch (err) {
      const c = err instanceof ApiError ? err.code : undefined;
      if (c === "invalid_invite" || c === "structure_has_manager") setInviteGone(true);
      else if (c === "email_in_use") setError({ field: "email", message: t("register.exists") });
      else if (invalidNameField(err) === "name") setError({ field: "name", message: t("register.invalidName") });
      else if (c === "structure_name_taken") setError({ field: "structure", message: t("gestore.register.nameTaken") });
      else if (err instanceof ApiError && err.status < 500) setError({ field: "password", message: t("gestore.register.invalid") });
      else toast(t("err.network"));
    } finally {
      setBusy(false);
    }
  };

  // Solo il 404 dice che l'invito non vale: rete, 5xx o 429 sono transitori e si riprovano.
  const inviteInvalid = inviteGone || (invite.error instanceof ApiError && invite.error.status === 404);
  if (inviteToken && (invite.isPending || invite.isError || inviteGone)) {
    return (
      <PlainFrame>
        {invite.isPending ? null : (
          <section>
            <p className={g.heading}>{t("gestore.structure.registrazione-gestore")}</p>
            <p className={page.lede}>{inviteInvalid ? t("gestore.register.inviteInvalid") : t("err.network")}</p>
            {inviteInvalid ? null : (
              <ActionButton variant="tertiary" disabled={invite.isFetching} onClick={() => void invite.refetch()}>
                {t("action.riprova")}
              </ActionButton>
            )}
          </section>
        )}
      </PlainFrame>
    );
  }

  return (
    <PlainFrame>
      <section>
        <p className={g.heading}>{t("gestore.structure.registrazione-gestore")}</p>
        <h1 className={page.title}>{t("gestore.structure.configura-la-tua-struttura")}</h1>
        <p className={page.lede}>{t("gestore.structure.telefono-verificato-obbligatorio-nes")}</p>
      </section>
      <form ref={formRef} className={form.form} onSubmit={submit}>
        {inviteOk ? (
          <FieldBox label={t("gestore.structure.nome-della-struttura")}>
            {(id) => <FieldInput id={id} readOnly value={invite.data!.structureName} />}
          </FieldBox>
        ) : (
          <FieldBox label={t("gestore.structure.nome-della-struttura")} error={errorOf("structure")}>
            {(id) => <FieldInput id={id} required maxLength={160} value={v.structure} onChange={set("structure")} />}
          </FieldBox>
        )}
        <p className={g.heading}>{t("gestore.structure.indirizzo-della-struttura")}</p>
        <StructureAddress
          labels={{ address: t("gestore.structure.address"), civico: t("gestore.structure.civico"), cap: t("gestore.structure.cap") }}
          required
          value={address}
          onChange={(a) => {
            setAddress(a);
            setError(null);
          }}
          error={triedSubmit && needsPick(address) ? t("address.pick-from-list") : undefined}
        />
        {inviteOk ? (
          <FieldBox label={t("gestore.register.invitedEmail")} error={errorOf("email")}>
            {(id) => <FieldInput id={id} readOnly type="email" autoComplete="email" value={email} />}
          </FieldBox>
        ) : (
          <FieldBox label={t("gestore.structure.indicazioni-per-l-ingresso-facoltati")}>
            {(id) => <FieldTextarea id={id} maxLength={500} value={v.notes} onChange={set("notes")} />}
          </FieldBox>
        )}
        <FieldBox label={t("gestore.register.username")} error={errorOf("name")}>
          {(id) => <FieldInput id={id} autoComplete="nickname" maxLength={120} value={v.name} onChange={set("name")} />}
        </FieldBox>
        {inviteOk ? null : (
          <FieldBox label={t("register.email")} error={errorOf("email")}>
            {(id) => <FieldInput id={id} required type="email" autoComplete="email" value={v.email} onChange={set("email")} />}
          </FieldBox>
        )}
        <FieldBox label={t("register.password")} error={errorOf("password")}>
          {(id) => <PasswordInput id={id} required autoComplete="new-password" minLength={8} value={v.password} onChange={set("password")} />}
        </FieldBox>
        <FieldBox label={t("gestore.register.passwordRepeat")} error={mismatch ? t("gestore.register.passwordMismatch") : undefined}>
          {(id) => <PasswordInput id={id} required autoComplete="new-password" minLength={8} value={v.passwordRepeat} onChange={set("passwordRepeat")} />}
        </FieldBox>
        <TermsConsent
          checked={terms}
          onChange={(c) => {
            setTerms(c);
            setError(null);
          }}
        />
        <ActionButton type="submit" disabled={busy || !terms}>
          {t("gestore.structure.continua-con-la-verifica-otp")}
        </ActionButton>
      </form>
      <ActionButton variant="tertiary" to="/accedi">
        {t("action.accedi")}
      </ActionButton>
    </PlainFrame>
  );
}
