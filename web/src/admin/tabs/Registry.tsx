import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { StructureAddress, addressParts, needsPick, sameAddress, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type Structure } from "../api";
import { Card, ErrorBox, ui } from "../ui";

type Form = Record<"name" | "country" | "internalNotes", string>;

const toForm = (s: Structure): Form => ({
  name: s.name,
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
  const [address, setAddress] = useState<AddressValue>(initial);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const savedVisible = structure.playerCalendarVisible ?? true;
  const [calendarVisible, setCalendarVisible] = useState(savedVisible);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const save = useMutation({
    mutationFn: () => {
      const parts = addressParts(address);
      // scelto: via, civico e coordinate dal suggerimento (il server le segna verificate); svuotato: indirizzo azzerato; intatto: non si tocca
      const addressBody = sameAddress(address, initial)
        ? {}
        : parts
          ? { street: parts.street, streetNumber: parts.streetNumber, city: parts.city, province: parts.province, postalCode: parts.postalCode, lat: parts.lat, lng: parts.lng }
          : address.text.trim() === ""
            ? { street: null, streetNumber: null, city: null, province: null, postalCode: null, lat: null, lng: null }
            : {};
      return adminApi.updateStructure(structure.id, {
        name: form.name.trim(),
        ...addressBody,
        country: form.country.trim() || "IT",
        internalNotes: orNull(form.internalNotes),
        ...(calendarVisible !== savedVisible ? { playerCalendarVisible: calendarVisible } : {}),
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
    if (!sameAddress(address, initial) && address.text.trim() !== "" && !addressParts(address)) {
      // senza una scelta utilizzabile (nessuna, o senza comune) si mostra l'errore; con la scelta buona manca solo un CAP valido, che chiede il campo
      if (needsPick(address)) setTriedSubmit(true);
      return;
    }
    save.mutate();
  };

  return (
    <Card title={t("adm.reg.title")}>
      <form onSubmit={onSubmit} className={ui.stack}>
        <div className={ui.formGrid}>
          <FieldBox label={t("adm.reg.name")}>{(id) => <FieldInput id={id} required value={form.name} onChange={set("name")} />}</FieldBox>
          <StructureAddress
            labels={{ address: t("adm.reg.street"), civico: t("adm.reg.number"), cap: t("adm.reg.zip") }}
            value={address}
            initial={initial}
            onChange={setAddress}
            search={adminApi.geo.suggest}
            error={triedSubmit && needsPick(address) ? t("address.pick-from-list") : undefined}
          />
          <FieldBox label={t("adm.reg.country")}>{(id) => <FieldInput id={id} maxLength={2} value={form.country} onChange={set("country")} />}</FieldBox>
          <FieldBox label={t("adm.reg.tz")} value={structure.timezone} />
        </div>
        <FieldBox label={t("adm.reg.notes")}>{(id) => <FieldTextarea id={id} rows={4} value={form.internalNotes} onChange={set("internalNotes")} />}</FieldBox>
        <p className={ui.small}>{t("adm.reg.notesHint")}</p>
        <CheckField checked={calendarVisible} onChange={setCalendarVisible} label={t("gestore.structure.calendarPublic")} hint={t("gestore.structure.calendarPublicInfo")} />
        {message && <ErrorBox>{message}</ErrorBox>}
        <div className={ui.actions}>
          <ActionButton size="sm" type="submit" disabled={save.isPending}>
            {t("adm.reg.save")}
          </ActionButton>
        </div>
      </form>
    </Card>
  );
}
