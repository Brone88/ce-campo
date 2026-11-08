import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { GestoreStructureResponse, StructureUpdate } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { AddressCombobox, addressParts, needsPick, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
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

function StructureForm({ data }: { data: GestoreStructureResponse["structure"] }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(data.name);
  // l'indirizzo salvato vale come scelto solo se ha le coordinate; altrimenti va riscelto dall'elenco
  const [initial] = useState(() => savedAddress(data));
  const [address, setAddressState] = useState<AddressValue>(initial);
  // anche un indirizzo senza coordinate mostra CAP, Comune e Provincia salvati (sola lettura finche' non si sceglie)
  const [postalCode, setPostalCode] = useState(data.postalCode ?? "");
  const [city, setCity] = useState(data.city ?? "");
  const [province, setProvince] = useState(data.province ?? "");
  const [triedSubmit, setTriedSubmit] = useState(false);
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

  // CAP, Comune e Provincia arrivano dal suggerimento scelto; cambiare scelta li rimpiazza, toglierla li svuota.
  const setAddress = (next: AddressValue) => {
    setAddressState(next);
    if (next.picked === address.picked) return;
    setPostalCode(next.picked?.postalCode ?? "");
    setCity(next.picked?.city ?? "");
    setProvince(next.picked?.province ?? "");
  };
  // un campo resta modificabile solo se il suggerimento scelto non lo porta
  const editable = (k: "postalCode" | "city" | "province") => address.picked !== null && !address.picked[k];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const base = { name, entranceNotes: notes.trim() || null };
    const parts = addressParts(address);
    if (parts) {
      const { street, streetNumber, lat, lng } = parts;
      save.mutate({ ...base, street, streetNumber, postalCode, city, province: province.trim() || null, lat, lng });
    } else if (address.text.trim() === initial.text.trim()) {
      // indirizzo mai geocodificato e non toccato: si salva il resto, l'indirizzo resta com'è
      save.mutate(base);
    } else {
      setTriedSubmit(true);
    }
  };

  return (
    <form className={g.stack} onSubmit={submit}>
      <FieldBox label={t("gestore.structure.nome-della-struttura")}>
        {(id) => <FieldInput id={id} required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />}
      </FieldBox>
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
          {(id) => <FieldInput id={id} required={address.picked !== null} inputMode="numeric" pattern="\d{5}" maxLength={5} autoComplete="postal-code" readOnly={!editable("postalCode")} value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />}
        </FieldBox>
        <FieldBox label={t("gestore.structure.provincia-sigla")}>
          {(id) => <FieldInput id={id} maxLength={3} readOnly={!editable("province")} value={province} onChange={(e) => setProvince(e.target.value.toUpperCase())} />}
        </FieldBox>
      </div>
      <FieldBox label={t("gestore.structure.comune")}>
        {(id) => <FieldInput id={id} required={address.picked !== null} autoComplete="address-level2" readOnly={!editable("city")} value={city} onChange={(e) => setCity(e.target.value)} />}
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

