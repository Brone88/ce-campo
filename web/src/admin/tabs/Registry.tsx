import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { AddressCombobox, addressParts, needsPick, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type Structure } from "../api";
import { Card, ErrorBox, ui } from "../ui";

type Form = Record<"name" | "city" | "province" | "postalCode" | "country" | "internalNotes", string>;

const toForm = (s: Structure): Form => ({
  name: s.name,
  city: s.city ?? "",
  province: s.province ?? "",
  postalCode: s.postalCode ?? "",
  country: s.country,
  internalNotes: s.internalNotes ?? "",
});

const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

/** Tab «Anagrafica»: PATCH con `version` (409 se la scheda è cambiata nel frattempo). */
export function Registry({ structure }: { structure: Structure }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(() => toForm(structure));
  // l'indirizzo salvato vale come scelto solo se ha le coordinate; altrimenti va riscelto dall'elenco
  const [initial] = useState(() => savedAddress(structure));
  const [address, setAddressState] = useState<AddressValue>(initial);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  // Comune, CAP e provincia arrivano dal suggerimento scelto; cambiare scelta li rimpiazza, toglierla li svuota.
  const setAddress = (next: AddressValue) => {
    setAddressState(next);
    if (next.picked === address.picked) return;
    setForm((f) => ({ ...f, city: next.picked?.city ?? "", province: next.picked?.province ?? "", postalCode: next.picked?.postalCode ?? "" }));
  };
  // un campo resta modificabile solo se il suggerimento scelto non lo porta
  const editable = (k: "postalCode" | "city" | "province") => address.picked !== null && !address.picked[k];

  const save = useMutation({
    mutationFn: () => {
      const parts = addressParts(address);
      // scelto: via, civico e coordinate dal suggerimento (il server le segna verificate); svuotato: indirizzo azzerato; intatto: non si tocca
      const addressBody = parts
        ? { street: parts.street, streetNumber: parts.streetNumber, city: orNull(form.city), province: orNull(form.province), postalCode: orNull(form.postalCode), lat: parts.lat, lng: parts.lng }
        : address.text.trim() === ""
          ? { street: null, streetNumber: null, city: null, province: null, postalCode: null, lat: null, lng: null }
          : {};
      return adminApi.updateStructure(structure.id, {
        name: form.name.trim(),
        ...addressBody,
        country: form.country.trim() || "IT",
        internalNotes: orNull(form.internalNotes),
        version: structure.version,
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin"] });
      toast(t("adm.reg.saved"));
    },
  });

  const info = save.isError ? errorInfo(save.error) : null;
  const message = info ? (info.code === "version_conflict" ? t("adm.reg.conflict") : info.code === "name_taken" ? t("adm.reg.nameTaken") : t("adm.reg.invalid")) : null;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // testo cambiato ma non scelto dall'elenco: niente salvataggio dell'indirizzo
    if (needsPick(address) && address.text.trim() !== initial.text.trim()) return setTriedSubmit(true);
    save.mutate();
  };

  return (
    <Card title={t("adm.reg.title")}>
      <form onSubmit={onSubmit} className={ui.stack}>
        <div className={ui.formGrid}>
          <FieldBox label={t("adm.reg.name")}>{(id) => <FieldInput id={id} required value={form.name} onChange={set("name")} />}</FieldBox>
          <AddressCombobox
            kind="address"
            label={t("adm.reg.street")}
            value={address}
            onChange={setAddress}
            search={adminApi.geo.suggest}
            error={triedSubmit && needsPick(address) ? t("address.pick-from-list") : undefined}
          />
          <FieldBox label={t("adm.reg.number")}>{(id) => <FieldInput id={id} readOnly value={address.number ?? ""} />}</FieldBox>
          <FieldBox label={t("adm.reg.city")}>{(id) => <FieldInput id={id} readOnly={!editable("city")} value={form.city} onChange={set("city")} />}</FieldBox>
          <FieldBox label={t("adm.reg.province")}>{(id) => <FieldInput id={id} maxLength={3} readOnly={!editable("province")} value={form.province} onChange={set("province")} />}</FieldBox>
          <FieldBox label={t("adm.reg.zip")}>
            {(id) => <FieldInput id={id} inputMode="numeric" pattern="[0-9]{5}" readOnly={!editable("postalCode")} value={form.postalCode} onChange={set("postalCode")} />}
          </FieldBox>
          <FieldBox label={t("adm.reg.country")}>{(id) => <FieldInput id={id} maxLength={2} value={form.country} onChange={set("country")} />}</FieldBox>
          <FieldBox label={t("adm.reg.tz")} value={structure.timezone} />
        </div>
        <FieldBox label={t("adm.reg.notes")}>{(id) => <FieldTextarea id={id} rows={4} value={form.internalNotes} onChange={set("internalNotes")} />}</FieldBox>
        <p className={ui.small}>{t("adm.reg.notesHint")}</p>
        {message && <ErrorBox>{message}</ErrorBox>}
        <div className={ui.actions}>
          <ActionButton type="submit" className={ui.compact} disabled={save.isPending}>
            {t("adm.reg.save")}
          </ActionButton>
        </div>
      </form>
    </Card>
  );
}
