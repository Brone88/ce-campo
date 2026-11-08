import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
import { PlainFrame } from "../frames";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { splitStreet } from "./Structure";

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
  const [error, setError] = useState<string | null>(null);
  const [v, setV] = useState({ structure: "", address: "", postalCode: "", city: "", province: "", notes: "", name: "", email: "", password: "", passwordRepeat: "" });
  const [mismatch, setMismatch] = useState(false);
  const [inviteGone, setInviteGone] = useState(false);
  const [terms, setTerms] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => {
    setV((cur) => ({ ...cur, [k]: e.target.value }));
    if (k === "password" || k === "passwordRepeat") setMismatch(false);
  };

  // Indirizzo dell'invito: precompilato una volta sola, poi il gestore lo corregge a mano.
  const prefilled = useRef(false);
  useEffect(() => {
    const d = invite.data;
    if (!d || prefilled.current) return;
    prefilled.current = true;
    setV((cur) => ({
      ...cur,
      address: [d.street, d.streetNumber].filter(Boolean).join(" "),
      postalCode: d.postalCode ?? "",
      city: d.city ?? "",
      province: d.province ?? "",
    }));
  }, [invite.data]);

  const inviteEmail = invite.data?.email;
  const inviteOk = !!inviteToken && !!invite.data;
  const email = inviteEmail ?? v.email;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!terms) return;
    if (v.password !== v.passwordRepeat) {
      setMismatch(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { street, streetNumber } = splitStreet(v.address);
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
                postalCode: v.postalCode,
                city: v.city,
                ...(v.province.trim() ? { province: v.province.trim() } : {}),
              },
            }
          : {
              structure: {
                name: v.structure,
                street,
                ...(streetNumber ? { streetNumber } : {}),
                postalCode: v.postalCode,
                city: v.city,
                ...(v.province.trim() ? { province: v.province.trim() } : {}),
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
      else if (c === "email_in_use") setError(t("register.exists"));
      else if (c === "structure_name_taken") setError(t("gestore.register.nameTaken"));
      else if (err instanceof ApiError && err.status < 500) setError(t("gestore.register.invalid"));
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
              <ActionButton variant="secondary" disabled={invite.isFetching} onClick={() => void invite.refetch()}>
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
      <form className={form.form} onSubmit={submit}>
        {inviteOk ? (
          <FieldBox label={t("gestore.structure.nome-della-struttura")}>
            {(id) => <FieldInput id={id} readOnly value={invite.data!.structureName} />}
          </FieldBox>
        ) : (
          <FieldBox label={t("gestore.structure.nome-della-struttura")}>
            {(id) => <FieldInput id={id} required maxLength={160} value={v.structure} onChange={set("structure")} />}
          </FieldBox>
        )}
        <p className={g.heading}>{t("gestore.structure.indirizzo-della-struttura")}</p>
        <FieldBox label={t("gestore.structure.via-piazza-e-numero-civico")}>
          {(id) => <FieldInput id={id} required autoComplete="street-address" value={v.address} onChange={set("address")} />}
        </FieldBox>
        <div className={g.pair}>
          <FieldBox label={t("gestore.structure.cap")}>
            {(id) => <FieldInput id={id} required inputMode="numeric" pattern="\d{5}" maxLength={5} autoComplete="postal-code" value={v.postalCode} onChange={set("postalCode")} />}
          </FieldBox>
          <FieldBox label={t("gestore.structure.provincia-sigla")}>
            {(id) => <FieldInput id={id} maxLength={3} value={v.province} onChange={(e) => setV((cur) => ({ ...cur, province: e.target.value.toUpperCase() }))} />}
          </FieldBox>
        </div>
        <FieldBox label={t("gestore.structure.comune")}>
          {(id) => <FieldInput id={id} required autoComplete="address-level2" value={v.city} onChange={set("city")} />}
        </FieldBox>
        {inviteOk ? (
          <FieldBox label={t("gestore.register.invitedEmail")}>
            {(id) => <FieldInput id={id} readOnly type="email" autoComplete="email" value={email} />}
          </FieldBox>
        ) : (
          <FieldBox label={t("gestore.structure.indicazioni-per-l-ingresso-facoltati")}>
            {(id) => <FieldTextarea id={id} maxLength={500} value={v.notes} onChange={set("notes")} />}
          </FieldBox>
        )}
        <FieldBox label={t("gestore.register.username")}>
          {(id) => <FieldInput id={id} autoComplete="nickname" maxLength={120} value={v.name} onChange={set("name")} />}
        </FieldBox>
        {inviteOk ? null : (
          <FieldBox label={t("register.email")}>
            {(id) => <FieldInput id={id} required type="email" autoComplete="email" value={v.email} onChange={set("email")} />}
          </FieldBox>
        )}
        <FieldBox label={t("register.password")} error={error ?? undefined}>
          {(id) => <FieldInput id={id} required type="password" autoComplete="new-password" minLength={8} value={v.password} onChange={set("password")} />}
        </FieldBox>
        <FieldBox label={t("gestore.register.passwordRepeat")} error={mismatch ? t("gestore.register.passwordMismatch") : undefined}>
          {(id) => <FieldInput id={id} required type="password" autoComplete="new-password" minLength={8} value={v.passwordRepeat} onChange={set("passwordRepeat")} />}
        </FieldBox>
        <label className={form.check}>
          <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>{t("register.accetta-termini-e-informativa-privac")}</span>
        </label>
        <ActionButton type="submit" disabled={busy || !terms}>
          {t("gestore.structure.continua-con-la-verifica-otp")}
        </ActionButton>
      </form>
    </PlainFrame>
  );
}
