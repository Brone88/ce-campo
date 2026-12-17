import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { GestoreStructureResponse, StructureUpdate } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { StructureAddress, addressParts, needsPick, sameAddress, savedAddress, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { CheckField } from "../../components/CheckField/CheckField";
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
  const [address, setAddress] = useState<AddressValue>(initial);
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [notes, setNotes] = useState(data.entranceNotes ?? "");
  const savedVisible = data.playerCalendarVisible ?? true;
  const [calendarVisible, setCalendarVisible] = useState(savedVisible);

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
    const base = { name, entranceNotes: notes.trim() || null, ...(calendarVisible !== savedVisible ? { playerCalendarVisible: calendarVisible } : {}) };
    // indirizzo non toccato (anche se mai geocodificato): si salva il resto, l'indirizzo resta com'è
    if (sameAddress(address, initial)) return save.mutate(base);
    const parts = addressParts(address);
    if (!parts) return setTriedSubmit(true);
    const { street, streetNumber, postalCode, city, province, lat, lng } = parts;
    save.mutate({ ...base, street, streetNumber, postalCode, city, province, lat, lng });
  };

  return (
    <form className={`${g.stack} ${g.cols}`} onSubmit={submit}>
      {/* due colonne su desktop: nome e indirizzo a sinistra, ingresso e calendario a destra; su mobile la stessa pila */}
      <div className={`${g.stack} ${g.colsGrid}`}>
        <div className={g.stack}>
          <FieldBox label={t("gestore.structure.nome-della-struttura")}>
            {(id) => <FieldInput id={id} required maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />}
          </FieldBox>
          <div className={g.section}>
            <p className={g.heading}>{t("gestore.structure.indirizzo-della-struttura")}</p>
            <StructureAddress
              labels={{ address: t("gestore.structure.address"), civico: t("gestore.structure.civico"), cap: t("gestore.structure.cap") }}
              required
              value={address}
              initial={initial}
              onChange={setAddress}
              error={triedSubmit && needsPick(address) ? t("address.pick-from-list") : undefined}
            />
          </div>
        </div>
        <div className={g.stack}>
          <FieldBox label={t("gestore.structure.indicazioni-per-l-ingresso-facoltati")}>
            {(id) => <FieldTextarea id={id} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
          </FieldBox>
          <CheckField checked={calendarVisible} onChange={setCalendarVisible} label={t("gestore.structure.calendarPublic")} hint={t("gestore.structure.calendarPublicInfo")} />
        </div>
      </div>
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
    <GestoreFrame width="wide">
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <section>
        <h1 className={page.title}>{t("gestore.structure.dati-della-struttura")}</h1>
        <p className={page.lede}>{t("gestore.structure.l-indirizzo-e-condiviso-da-tutti-i-c")}</p>
      </section>
      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        {q.data ? <StructureForm key={`${q.data.structure.id}`} data={q.data.structure} /> : <p className={page.lede}>{t("common.loading")}</p>}
      </div>
    </GestoreFrame>
  );
}

