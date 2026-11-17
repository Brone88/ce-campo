import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FieldInput, type GestoreStructureResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput as TextInput, FieldSelect } from "../../components/FieldBox/FieldBox";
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

interface FieldDialogProps {
  structureId: string;
  field: Field | null;
  onClose: () => void;
}

/** «Modifica campo»: Nome, Giocatori per squadra, Ambiente, Superficie, Prezzo per 90 minuti (€). */
function FieldDialog({ structureId, field, onClose }: FieldDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(field?.name ?? "");
  const [size, setSize] = useState<FieldInput["footballType"]>(field?.footballType ?? 5);
  const [environment, setEnvironment] = useState<FieldInput["environment"]>(field?.environment ?? "outdoor");
  const [surface, setSurface] = useState(field?.surface ?? "");
  const [price, setPrice] = useState(field ? String(field.price90Cents / 100) : "");

  const cents = Math.round(Number(price.replace(",", ".")) * 100);
  const valid = name.trim().length > 0 && Number.isFinite(cents) && cents >= 0 && price.trim() !== "";

  const save = useMutation({
    mutationFn: () => {
      const body: FieldInput = { name: name.trim(), footballType: size, environment, surface: surface.trim() || null, price90Cents: cents };
      return field ? api.gestore.updateField(field.id, body) : api.gestore.createField(body, structureId);
    },
    onSuccess: () => {
      toast(t("gestore.fields.saved"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
      onClose();
    },
    onError: (e) => toast(errorCode(e) === "field_name_taken" ? t("gestore.fields.nameTaken") : t("err.generic")),
  });

  return (
    <Dialog
      open
      title={t("gestore.structure.modifica-campo")}
      onClose={onClose}
      actions={
        <ActionButton disabled={!valid || save.isPending} onClick={() => save.mutate()}>
          {t("gestore.structure.salva-campo")}
        </ActionButton>
      }
    >
      <div className={g.stack}>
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
    <GestoreFrame>
      <section>
        <h1 className={page.title}>{t("gestore.structure.i-campi-della-struttura")}</h1>
        <p className={page.lede}>{t("gestore.structure.tipologia-ambiente-superficie-e-prez")}</p>
      </section>
      <div className={g.stack}>
        <StructurePicker />
        <ActionButton variant="secondary" disabled={!active} onClick={() => setEditing("new")}>
          {t("gestore.structure.aggiungi-campo")}
        </ActionButton>
        {fields.map((f) => (
          <Row
            key={f.id}
            indicator={t("gestore.fields.versus", { n: f.footballType })}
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
        <ActionButton variant="secondary" to="/gestore/account">
          {t("gestore.structure.torna-all-account")}
        </ActionButton>
      </div>
      {editing && active && <FieldDialog key={editing === "new" ? "new" : editing.id} structureId={active.id} field={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </GestoreFrame>
  );
}
