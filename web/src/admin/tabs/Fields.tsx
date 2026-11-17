import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FootballType } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { CheckField } from "../../components/CheckField/CheckField";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { FieldPhotoInput, type PhotoChange } from "../../components/FieldPhotoInput/FieldPhotoInput";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type StructureField } from "../api";
import { centsToEuros, eurosToCents, formatCents } from "../format";
import { Badge, Card, ErrorBox, ui } from "../ui";

export const FIELD_STATE_KEY: Record<StructureField["status"], CopyKey> = {
  active: "adm.fld.stActive",
  unavailable: "adm.fld.stUnavailable",
  disabled: "adm.fld.stDisabled",
};

/** Scelta Outdoor / Indoor: obbligatoria, due schede (titolo e sottotitolo), nessun valore predefinito inventato. */
export function EnvironmentRadios({ value, onChange }: { value: StructureField["environment"] | ""; onChange: (v: StructureField["environment"]) => void }) {
  const t = useCopy();
  const id = useId();
  return (
    <div className={ui.env}>
      <span id={id} className={ui.envLabel}>
        {t("adm.fld.env")}
      </span>
      <div role="radiogroup" aria-labelledby={id} className={ui.envGroup}>
        {(["outdoor", "indoor"] as const).map((env) => (
          <label key={env} className={cx(ui.envCard, value === env && ui.envCardOn)}>
            <input type="radio" name={id} value={env} checked={value === env} onChange={() => onChange(env)} />
            <span className={ui.envText}>
              <b>{t(`adm.fld.${env}`)}</b>
              <span>{t(`adm.fld.${env}Sub`)}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

interface Draft {
  name: string;
  footballType: number;
  environment: StructureField["environment"] | "";
  price: string;
  status: StructureField["status"];
  preferred: boolean;
}

/** Il campo è salvato ma la foto no: lo dice l'hint sotto l'anteprima. */
class PhotoUploadError extends Error {}

const NO_PHOTO: PhotoChange = { file: null, removed: false };

/** Tab «Campi»: tabella e modale di aggiunta/modifica. */
export function Fields({ structureId, fields }: { structureId: string; fields: StructureField[] }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<StructureField | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>({ name: "", footballType: 5, environment: "", price: "", status: "active", preferred: false });
  const [photo, setPhoto] = useState<PhotoChange>(NO_PHOTO);
  const [uploadFailed, setUploadFailed] = useState<string | null>(null);

  const open = (f: StructureField | "new") => {
    setEditing(f);
    setPhoto(NO_PHOTO);
    setUploadFailed(null);
    setDraft(f === "new" ? { name: "", footballType: 5, environment: "", price: "", status: "active", preferred: false } : { name: f.name, footballType: f.footballType, environment: f.environment, price: centsToEuros(f.price90Cents), status: f.status, preferred: f.preferred });
  };

  const cents = eurosToCents(draft.price);
  const valid = draft.name.trim() !== "" && draft.environment !== "" && Number.isFinite(cents);

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: draft.name.trim(), footballType: draft.footballType as FootballType, environment: draft.environment as "indoor", price90Cents: cents, status: draft.status, preferred: draft.preferred };
      setUploadFailed(null);
      let saved: StructureField;
      if (editing === "new") {
        saved = (await adminApi.addField(structureId, body)).field;
        setEditing(saved); // da qui un nuovo salvataggio aggiorna: niente seconda creazione
      } else saved = (await adminApi.updateField((editing as StructureField).id, body)).field;
      try {
        if (photo.file) await adminApi.uploadFieldPhoto(structureId, saved.id, photo.file);
        else if (photo.removed) await adminApi.deleteFieldPhoto(structureId, saved.id);
      } catch (e) {
        setUploadFailed(errorInfo(e).code ?? "failed");
        throw new PhotoUploadError();
      }
    },
    onSuccess: async () => {
      setEditing(null);
      await qc.invalidateQueries({ queryKey: ["admin"] });
      toast(t("adm.fld.saved"));
    },
    onError: () => void qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) save.mutate();
  };
  const taken = save.isError && !(save.error instanceof PhotoUploadError) && errorInfo(save.error).code === "field_name_taken";

  return (
    <Card title={t("adm.fld.title")}>
      <div className={ui.actions}>
        <ActionButton className={ui.compact} onClick={() => open("new")}>
          {t("adm.fld.add")}
        </ActionButton>
      </div>
      {fields.length === 0 ? (
        <p className={ui.empty}>{t("adm.fld.empty")}</p>
      ) : (
        <div className={ui.tableWrap}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{t("adm.fld.colName")}</th>
                <th>{t("adm.fld.colType")}</th>
                <th>{t("adm.fld.colEnv")}</th>
                <th className={ui.num}>{t("adm.fld.colPrice")}</th>
                <th>{t("adm.fld.colState")}</th>
                <th>
                  <span className={ui.srOnly}>{t("adm.edit")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f) => (
                <tr key={f.id}>
                  <td>
                    {f.name}
                    {f.preferred && (
                      <>
                        {" "}
                        <Badge tone="muted">{t("adm.fld.preferredBadge")}</Badge>
                      </>
                    )}
                  </td>
                  <td>{t("adm.fld.type", { n: f.footballType })}</td>
                  <td>{t(`adm.fld.${f.environment}`)}</td>
                  <td className={ui.num}>{formatCents(f.price90Cents)}</td>
                  <td>
                    <Badge tone={f.status === "active" ? "ok" : "muted"}>{t(FIELD_STATE_KEY[f.status])}</Badge>
                  </td>
                  <td>
                    <button type="button" className={ui.segment} onClick={() => open(f)}>
                      {t("adm.edit")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <InfoNote>{t("adm.fld.note")}</InfoNote>

      <Dialog
        open={editing !== null}
        title={editing === "new" || editing === null ? t("adm.fld.addTitle") : t("adm.fld.editTitle", { name: editing.name })}
        onClose={() => setEditing(null)}
        actions={
          <ActionButton type="submit" form="admin-field-form" disabled={!valid || save.isPending}>
            {t("adm.fld.saveField")}
          </ActionButton>
        }
      >
        <form id="admin-field-form" onSubmit={onSubmit} className={ui.stack}>
          <FieldPhotoInput
            footballType={draft.footballType}
            photoUrl={editing === null || editing === "new" ? null : editing.photoUrl}
            value={photo}
            onChange={setPhoto}
            busy={save.isPending}
            failed={uploadFailed}
          />
          <FieldBox label={t("adm.fld.name")}>{(id) => <FieldInput id={id} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}</FieldBox>
          <FieldBox label={t("adm.fld.typeLabel")}>
            {(id) => (
              <FieldSelect id={id} value={draft.footballType} onChange={(e) => setDraft({ ...draft, footballType: Number(e.target.value) })}>
                {FOOTBALL_TYPES.map((n) => (
                  <option key={n} value={n}>
                    {t("adm.fld.type", { n })}
                  </option>
                ))}
              </FieldSelect>
            )}
          </FieldBox>
          <CheckField checked={draft.preferred} onChange={(preferred) => setDraft({ ...draft, preferred })} label={t("adm.fld.preferred", { n: draft.footballType })} hint={t("adm.fld.preferredHint", { n: draft.footballType })} />
          <EnvironmentRadios value={draft.environment} onChange={(environment) => setDraft({ ...draft, environment })} />
          <FieldBox label={t("adm.fld.price")}>{(id) => <FieldInput id={id} type="number" min="0" step="0.01" required value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} />}</FieldBox>
          <FieldBox label={t("adm.fld.state")}>
            {(id) => (
              <FieldSelect id={id} value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as StructureField["status"] })}>
                {(Object.keys(FIELD_STATE_KEY) as StructureField["status"][]).map((s) => (
                  <option key={s} value={s}>
                    {t(FIELD_STATE_KEY[s])}
                  </option>
                ))}
              </FieldSelect>
            )}
          </FieldBox>
          {taken && <ErrorBox>{t("adm.fld.taken")}</ErrorBox>}
        </form>
      </Dialog>
    </Card>
  );
}
