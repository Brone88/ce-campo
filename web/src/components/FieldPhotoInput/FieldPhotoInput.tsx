import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useCopy } from "../../lib/useCopy";
import { FieldVisual } from "../FieldVisual/FieldVisual";
import styles from "./FieldPhotoInput.module.css";

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];

/** Cosa l'utente ha deciso per la foto: un file nuovo, o togliere quella che c'è. */
export interface PhotoChange {
  file: File | null;
  removed: boolean;
}

interface FieldPhotoInputProps {
  footballType: number;
  /** Foto già salvata sul server. */
  photoUrl: string | null;
  value: PhotoChange;
  onChange: (change: PhotoChange) => void;
  /** Salvataggio in corso: i controlli si bloccano e l'hint diventa «Caricamento…». */
  busy?: boolean;
  /** L'ultimo caricamento è fallito: il codice d'errore del server (`invalid_photo`, `photo_too_large`) o un valore qualsiasi per l'errore generico. */
  failed?: string | null;
}

/** Blocco «Foto del campo»: anteprima, scelta del file (tipo e peso controllati qui), sostituzione e rimozione. */
export function FieldPhotoInput({ footballType, photoUrl, value, onChange, busy, failed }: FieldPhotoInputProps) {
  const t = useCopy();
  const labelId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState<"type" | "size" | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!value.file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(value.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value.file]);

  const shown = value.removed ? null : (value.file ? preview : photoUrl);

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) return setInvalid("type");
    if (file.size > MAX_PHOTO_BYTES) return setInvalid("size");
    setInvalid(null);
    onChange({ file, removed: false });
  };

  const remove = () => {
    setInvalid(null);
    onChange({ file: null, removed: !!photoUrl });
  };

  const serverMessage = failed === "invalid_photo" ? t("gestore.fields.photoBadType") : failed === "photo_too_large" ? t("gestore.fields.photoTooBig") : t("gestore.fields.photoFailed");
  const message = invalid === "type" ? t("gestore.fields.photoBadType") : invalid === "size" ? t("gestore.fields.photoTooBig") : failed ? serverMessage : null;
  const uploading = !!busy && !!value.file;
  const showError = !busy && !!message;

  return (
    <div className={styles.block}>
      <span id={labelId} className={styles.label}>
        {t("gestore.fields.photoLabel")}
      </span>
      <FieldVisual variant="preview" footballType={footballType} photoUrl={shown} />
      <input ref={input} type="file" hidden accept={ACCEPTED.join(",")} aria-labelledby={labelId} onChange={pick} />
      <div className={styles.actions}>
        <button type="button" className={styles.upload} disabled={busy} onClick={() => input.current?.click()}>
          {shown ? t("gestore.fields.photoReplace") : t("gestore.fields.photoUpload")}
        </button>
        {shown && (
          <button type="button" className={styles.remove} disabled={busy} onClick={remove}>
            {t("gestore.fields.photoRemove")}
          </button>
        )}
      </div>
      <p className={showError ? styles.error : styles.hint} role={showError ? "alert" : undefined}>
        {uploading ? t("gestore.fields.photoUploading") : showError ? message : t("gestore.fields.photoHint")}
      </p>
    </div>
  );
}
