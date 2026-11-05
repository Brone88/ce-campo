import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type Structure } from "../api";
import { Card, ErrorBox, ui } from "../ui";

type Form = Record<"name" | "street" | "streetNumber" | "city" | "province" | "postalCode" | "country" | "lat" | "lng" | "internalNotes", string>;

const toForm = (s: Structure): Form => ({
  name: s.name,
  street: s.street ?? "",
  streetNumber: s.streetNumber ?? "",
  city: s.city ?? "",
  province: s.province ?? "",
  postalCode: s.postalCode ?? "",
  country: s.country,
  lat: s.lat == null ? "" : String(s.lat),
  lng: s.lng == null ? "" : String(s.lng),
  internalNotes: s.internalNotes ?? "",
});

const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

/** Tab «Anagrafica»: PATCH con `version` (409 se la scheda è cambiata nel frattempo). */
export function Registry({ structure }: { structure: Structure }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(() => toForm(structure));
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const save = useMutation({
    mutationFn: () => {
      const lat = form.lat.trim() === "" ? null : Number(form.lat.replace(",", "."));
      const lng = form.lng.trim() === "" ? null : Number(form.lng.replace(",", "."));
      return adminApi.updateStructure(structure.id, {
        name: form.name.trim(),
        street: orNull(form.street),
        streetNumber: orNull(form.streetNumber),
        city: orNull(form.city),
        province: orNull(form.province),
        postalCode: orNull(form.postalCode),
        country: form.country.trim() || "IT",
        lat,
        lng,
        coordinatesVerified: lat !== null && lng !== null,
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
    save.mutate();
  };

  return (
    <Card title={t("adm.reg.title")}>
      <form onSubmit={onSubmit} className={ui.stack}>
        <div className={ui.formGrid}>
          <FieldBox label={t("adm.reg.name")}>{(id) => <FieldInput id={id} required value={form.name} onChange={set("name")} />}</FieldBox>
          <FieldBox label={t("adm.reg.street")}>{(id) => <FieldInput id={id} value={form.street} onChange={set("street")} />}</FieldBox>
          <FieldBox label={t("adm.reg.number")}>{(id) => <FieldInput id={id} value={form.streetNumber} onChange={set("streetNumber")} />}</FieldBox>
          <FieldBox label={t("adm.reg.city")}>{(id) => <FieldInput id={id} value={form.city} onChange={set("city")} />}</FieldBox>
          <FieldBox label={t("adm.reg.province")}>{(id) => <FieldInput id={id} maxLength={3} value={form.province} onChange={set("province")} />}</FieldBox>
          <FieldBox label={t("adm.reg.zip")}>{(id) => <FieldInput id={id} inputMode="numeric" pattern="[0-9]{5}" value={form.postalCode} onChange={set("postalCode")} />}</FieldBox>
          <FieldBox label={t("adm.reg.country")}>{(id) => <FieldInput id={id} maxLength={2} value={form.country} onChange={set("country")} />}</FieldBox>
          <FieldBox label={t("adm.reg.lat")}>{(id) => <FieldInput id={id} inputMode="decimal" value={form.lat} onChange={set("lat")} />}</FieldBox>
          <FieldBox label={t("adm.reg.lng")}>{(id) => <FieldInput id={id} inputMode="decimal" value={form.lng} onChange={set("lng")} />}</FieldBox>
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
