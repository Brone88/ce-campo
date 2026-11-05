import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { GestoreStructureResponse, StructureUpdate } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldTextarea } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { StructurePicker } from "./Account";
import g from "./Gestore.module.css";
import { useActiveStructure, useStructureData } from "./hooks";

/** «Via Roma 12» -> via e numero civico (l'API li tiene in due campi). */
export function splitStreet(value: string): { street: string; streetNumber: string | null } {
  const v = value.trim();
  const m = v.match(/^(.*?)[,\s]+(\d+[A-Za-z]?(?:\/\w+)?)$/);
  return m && m[1] ? { street: m[1].trim(), streetNumber: m[2] ?? null } : { street: v, streetNumber: null };
}
export const joinStreet = (street: string | null, number: string | null): string => [street, number].filter(Boolean).join(" ");

function StructureForm({ data }: { data: GestoreStructureResponse["structure"] }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(data.name);
  const [address, setAddress] = useState(joinStreet(data.street, data.streetNumber));
  const [postalCode, setPostalCode] = useState(data.postalCode ?? "");
  const [city, setCity] = useState(data.city ?? "");
  const [province, setProvince] = useState(data.province ?? "");
  const [notes, setNotes] = useState(data.entranceNotes ?? "");

  const save = useMutation({
    mutationFn: (body: StructureUpdate) => api.gestore.updateStructure(body, data.id),
    onSuccess: () => {
      toast(t("gestore.structure.saved"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (e) => toast(errorCode(e) === "structure_name_taken" ? t("gestore.structure.nameTaken") : t("err.generic")),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { street, streetNumber } = splitStreet(address);
    save.mutate({ name, street, streetNumber, postalCode, city, province: province.trim() || null, entranceNotes: notes.trim() || null });
  };

  return (
    <form className={g.stack} onSubmit={submit}>
      <FieldBox label={t("gestore.structure.nome-della-struttura")}>
        {(id) => <FieldInput id={id} required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />}
      </FieldBox>
      <p className={g.heading}>{t("gestore.structure.indirizzo-della-struttura")}</p>
      <FieldBox label={t("gestore.structure.via-piazza-e-numero-civico")}>
        {(id) => <FieldInput id={id} required autoComplete="street-address" value={address} onChange={(e) => setAddress(e.target.value)} />}
      </FieldBox>
      <div className={g.pair}>
        <FieldBox label={t("gestore.structure.cap")}>
          {(id) => <FieldInput id={id} required inputMode="numeric" pattern="\d{5}" maxLength={5} autoComplete="postal-code" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />}
        </FieldBox>
        <FieldBox label={t("gestore.structure.provincia-sigla")}>
          {(id) => <FieldInput id={id} maxLength={3} value={province} onChange={(e) => setProvince(e.target.value.toUpperCase())} />}
        </FieldBox>
      </div>
      <FieldBox label={t("gestore.structure.comune")}>
        {(id) => <FieldInput id={id} required autoComplete="address-level2" value={city} onChange={(e) => setCity(e.target.value)} />}
      </FieldBox>
      <FieldBox label={t("gestore.structure.indicazioni-per-l-ingresso-facoltati")}>
        {(id) => <FieldTextarea id={id} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </FieldBox>
      {!data.geocoded && <InfoNote>{t("gestore.structure.noGeocode")}</InfoNote>}
      <ActionButton type="submit" disabled={save.isPending}>
        {t("gestore.structure.salva-dati-struttura")}
      </ActionButton>
    </form>
  );
}

/** UC27 «Dati della struttura»: l'indirizzo è condiviso da tutti i campi. */
export function GestoreStructure() {
  const t = useCopy();
  const { active } = useActiveStructure();
  const q = useStructureData(active?.id);
  return (
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{t("gestore.structure.dati-della-struttura")}</h1>
        <p className={page.lede}>{t("gestore.structure.l-indirizzo-e-condiviso-da-tutti-i-c")}</p>
      </section>
      <div className={g.stack}>
        <StructurePicker />
        {q.data ? <StructureForm key={`${q.data.structure.id}`} data={q.data.structure} /> : <p className={page.lede}>{t("common.loading")}</p>}
        <ActionButton variant="secondary" to="/gestore/account">
          {t("gestore.structure.torna-all-account")}
        </ActionButton>
      </div>
    </GestoreFrame>
  );
}

