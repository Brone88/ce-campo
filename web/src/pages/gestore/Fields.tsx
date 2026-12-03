import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FieldInput, type GestoreStructureResponse } from "@cecampo/shared";
import { BackLink } from "../../components/BackLink/BackLink";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { CheckField } from "../../components/CheckField/CheckField";
import { FieldBox, FieldInput as TextInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { FieldPhotoInput, type PhotoChange } from "../../components/FieldPhotoInput/FieldPhotoInput";
import { FieldVisual } from "../../components/FieldVisual/FieldVisual";
import { Icon } from "../../components/Icon/Icon";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import { GestoreFrame } from "../frames";
import page from "../Page.module.css";
import { StructurePicker } from "./Account";
import g from "./Gestore.module.css";
import { useActiveStructure, useStructureData } from "./hooks";

type Field = GestoreStructureResponse["fields"][number];
const euros = (cents: number): string => (cents / 100).toFixed(2).replace(".", ",");

/** Il campo è salvato ma la foto no: l'errore si mostra nell'hint, non in un toast. */
class PhotoUploadError extends Error {}

interface FieldDialogProps {
  structureId: string;
  field: Field | null;
  onClose: () => void;
}

/** «Aggiungi campo» / «Modifica campo»: Foto del campo, Nome, Giocatori per squadra, Ambiente, Superficie, Prezzo per 90 minuti (€). */
function FieldDialog({ structureId, field, onClose }: FieldDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  // campo già creato su questo dialog: un nuovo «Salva campo» lo aggiorna invece di ricrearlo
  const [current, setCurrent] = useState<Field | null>(field);
  const [photo, setPhoto] = useState<PhotoChange>({ file: null, removed: false });
  const [uploadFailed, setUploadFailed] = useState<string | null>(null);
  const [preferred, setPreferred] = useState(field?.preferred ?? false);
  const [name, setName] = useState(field?.name ?? "");
  const [size, setSize] = useState<FieldInput["footballType"]>(field?.footballType ?? 5);
  const [environment, setEnvironment] = useState<FieldInput["environment"]>(field?.environment ?? "outdoor");
  const [surface, setSurface] = useState(field?.surface ?? "");
  const [price, setPrice] = useState(field ? String(field.price90Cents / 100) : "");

  const cents = Math.round(Number(price.replace(",", ".")) * 100);
  const valid = name.trim().length > 0 && Number.isFinite(cents) && cents >= 0 && price.trim() !== "";

  const save = useMutation({
    mutationFn: async () => {
      const body: FieldInput = { name: name.trim(), footballType: size, environment, surface: surface.trim() || null, price90Cents: cents, preferred };
      setUploadFailed(null);
      let saved: Field;
      if (current) saved = (await api.gestore.updateField(current.id, body)).field;
      else {
        saved = (await api.gestore.createField(body, structureId)).field;
        setCurrent(saved);
      }
      try {
        if (photo.file) await api.gestore.uploadFieldPhoto(saved.id, photo.file);
        else if (photo.removed) await api.gestore.deleteFieldPhoto(saved.id);
      } catch (e) {
        setUploadFailed(errorCode(e) ?? "failed");
        throw new PhotoUploadError();
      }
    },
    onSuccess: () => {
      toast(t("gestore.fields.saved"));
      onClose();
    },
    onError: (e) => {
      if (e instanceof PhotoUploadError) return; // lo dice l'hint sotto l'anteprima
      toast(errorCode(e) === "field_name_taken" ? t("gestore.fields.nameTaken") : t("err.generic"));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["gestore"] }),
  });

  return (
    <Dialog
      open
      title={current ? t("gestore.structure.modifica-campo") : t("gestore.fields.addTitle")}
      onClose={onClose}
      locked={save.isPending}
      actions={
        <>
          <ActionButton disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {t("gestore.structure.salva-campo")}
          </ActionButton>
          <ActionButton variant="tertiary" disabled={save.isPending} onClick={onClose}>
            {t("gestore.structure.annulla")}
          </ActionButton>
        </>
      }
    >
      <div className={g.stack}>
        <FieldPhotoInput footballType={size} photoUrl={current?.photoUrl ?? null} value={photo} onChange={setPhoto} busy={save.isPending} failed={uploadFailed} />
        <FieldBox label={t("gestore.structure.nome-del-campo")}>
          {(id) => <TextInput id={id} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}
        </FieldBox>
        <FieldBox label={t("gestore.structure.giocatori-per-squadra")}>
          {(id) => (
            <FieldSelect id={id} value={size} onChange={(e) => setSize(Number(e.target.value) as FieldInput["footballType"])}>
              {FOOTBALL_TYPES.map((n) => (
                <option key={n} value={n}>
                  {t("gestore.fields.versusLong", { n })}
                </option>
              ))}
            </FieldSelect>
          )}
        </FieldBox>
        <CheckField checked={preferred} onChange={setPreferred} label={t("gestore.fields.preferred", { n: size })} hint={t("gestore.fields.preferredHint", { n: size })} />
        <FieldBox label={t("gestore.structure.ambiente")}>
          {(id) => (
            <FieldSelect id={id} value={environment} onChange={(e) => setEnvironment(e.target.value as FieldInput["environment"])}>
              <option value="indoor">{t("form.indoor")}</option>
              <option value="outdoor">{t("form.outdoor")}</option>
            </FieldSelect>
          )}
        </FieldBox>
        <FieldBox label={t("gestore.structure.superficie")}>
          {(id) => <TextInput id={id} maxLength={60} value={surface} onChange={(e) => setSurface(e.target.value)} placeholder={t("gestore.structure.sintetico")} />}
        </FieldBox>
        <FieldBox label={t("gestore.structure.prezzo-per-90-minuti")}>
          {(id) => <TextInput id={id} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={t("gestore.structure.65")} />}
        </FieldBox>
      </div>
    </Dialog>
  );
}

/** UC27 «I campi della struttura»: elenco, «+ Aggiungi campo» e modifica. Le ricerche già inviate non cambiano. */
export function GestoreFields() {
  const t = useCopy();
  const { active } = useActiveStructure();
  const q = useStructureData(active?.id);
  const [editing, setEditing] = useState<Field | "new" | null>(null);
  const fields = q.data?.fields ?? [];

  return (
    <GestoreFrame width="wide">
      <BackLink to="/gestore/account">{t("account.back")}</BackLink>
      <section>
        <h1 className={page.title}>{t("gestore.structure.i-campi-della-struttura")}</h1>
        <p className={page.lede}>{t("gestore.structure.tipologia-ambiente-superficie-e-prez")}</p>
      </section>
      <div className={`${g.stack} ${g.cols}`}>
        <StructurePicker />
        <ActionButton disabled={!active} onClick={() => setEditing("new")}>
          {t("gestore.structure.aggiungi-campo")}
        </ActionButton>
        <div className={`${g.stack} ${g.colsGrid}`}>
          {fields.map((f) => (
            <Row
              key={f.id}
              visual={<FieldVisual variant="row" footballType={f.footballType} photoUrl={f.photoUrl} preferred={f.preferred} />}
              title={f.name}
              subtitle={[
                t("gestore.fields.meta", { n: f.footballType, env: t(f.environment === "indoor" ? "form.indoor" : "form.outdoor"), surface: f.surface ?? "" }).replace(/ · $/, ""),
                t("gestore.fields.price", { price: euros(f.price90Cents) }),
              ].join(" · ")}
              controls={
                <button type="button" className={g.iconBtn} aria-label={t("gestore.structure.modifica-campo")} onClick={() => setEditing(f)}>
                  <span className={g.iconBtnIcon}>
                    <Icon name="edit" />
                  </span>
                </button>
              }
            />
          ))}
        </div>
      </div>
      {editing && active && <FieldDialog key={editing === "new" ? "new" : editing.id} structureId={active.id} field={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </GestoreFrame>
  );
}
