import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { AddressCombobox, addressParts, emptyAddress, needsPick, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { useSetSession } from "../../core/session";
import { useCopy } from "../../lib/useCopy";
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
  const [error, setError] = useState<string | null>(null);
  const [v, setV] = useState({ structure: "", postalCode: "", city: "", province: "", notes: "", name: "", email: "", password: "", passwordRepeat: "" });
  const [address, setAddressState] = useState<AddressValue>(emptyAddress);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [inviteGone, setInviteGone] = useState(false);
  const [terms, setTerms] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => {
    setV((cur) => ({ ...cur, [k]: e.target.value }));
    if (k === "password" || k === "passwordRepeat") setMismatch(false);
  };

  // CAP, Comune e Provincia arrivano dal suggerimento scelto; cambiare scelta li rimpiazza, toglierla li svuota.
  const setAddress = (next: AddressValue) => {
    setAddressState(next);
    setV((cur) => (next.picked === address.picked ? cur : { ...cur, postalCode: next.picked?.postalCode ?? "", city: next.picked?.city ?? "", province: next.picked?.province ?? "" }));
  };
  // un campo resta modificabile solo se il suggerimento scelto non lo porta
  const editable = (k: "postalCode" | "city" | "province") => address.picked !== null && !address.picked[k];

  // Indirizzo dell'invito: precompilato una volta sola, poi il gestore lo corregge a mano.
  const prefilled = useRef(false);
  useEffect(() => {
    const d = invite.data;
    if (!d || prefilled.current) return;
    prefilled.current = true;
    // con le coordinate dell'admin l'indirizzo vale come scelto; senza, va riscelto dall'elenco
    const saved = savedAddress(d);
    setAddressState(saved);
    // anche senza coordinate si mostrano CAP, Comune e Provincia dell'invito (sola lettura finche' non si sceglie)
    setV((cur) => ({ ...cur, postalCode: d.postalCode ?? "", city: d.city ?? "", province: d.province ?? "" }));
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
    setBusy(true);
    setError(null);
    try {
      const { street, streetNumber, lat, lng } = parts;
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
                lat,
                lng,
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
        <AddressCombobox
          kind="address"
          label={t("gestore.structure.via-piazza-e-numero-civico")}
          required
          value={address}
          onChange={setAddress}
          error={triedSubmit && needsPick(address) ? t("address.pick-from-list") : undefined}
        />
        <div className={g.pair}>
          <FieldBox label={t("gestore.structure.cap")}>
            {(id) => <FieldInput id={id} required inputMode="numeric" pattern="\d{5}" maxLength={5} autoComplete="postal-code" readOnly={!editable("postalCode")} value={v.postalCode} onChange={set("postalCode")} />}
          </FieldBox>
          <FieldBox label={t("gestore.structure.provincia-sigla")}>
            {(id) => <FieldInput id={id} maxLength={3} readOnly={!editable("province")} value={v.province} onChange={(e) => setV((cur) => ({ ...cur, province: e.target.value.toUpperCase() }))} />}
          </FieldBox>
        </div>
        <FieldBox label={t("gestore.structure.comune")}>
          {(id) => <FieldInput id={id} required autoComplete="address-level2" readOnly={!editable("city")} value={v.city} onChange={set("city")} />}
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
