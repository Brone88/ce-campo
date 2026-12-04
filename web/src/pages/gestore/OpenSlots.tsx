import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DelegationCreatedResponse, DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";
import { GK } from "./hooks";

/** Chiave dell'anteprima di «Segna disponibile»: sta sotto «gestore/calendar», così un evento realtime la rilegge a dialogo aperto. */
export const OPEN_PREVIEW_KEY = [...GK.calendar, "open-preview"] as const;
export const isOpenPreviewKey = (key: readonly unknown[]) => OPEN_PREVIEW_KEY.every((k, i) => key[i] === k);

/** Testo del toast dopo «Segna disponibile»: «Slot disponibili» e, se ci sono prenotazioni annullate, quante. */
export function useOpenedToastText() {
  const t = useCopy();
  return (r: DelegationCreatedResponse) => {
    const n = r.preview.included;
    const c = r.cancelledBookingIds?.length ?? 0;
    const base = t(n === 1 ? "gestore.open.doneOne" : "gestore.open.done");
    return c > 0 ? `${base}. ${t(c === 1 ? "gestore.open.cancelledOne" : "gestore.open.cancelled", { n: c })}` : base;
  };
}

interface OpenSlotsDialogProps {
  /** Selezione fissata al tocco: sempre `multi`, con `overwrite`. */
  spec: DelegationSpecInput;
  /** Anteprima già letta al tocco (con prenotazioni da annullare): il dialogo parte da questa e la rilegge solo se cambia qualcosa. */
  initialPreview: DelegationPreviewResponse;
  onClose: () => void;
  onDone: () => void;
}

/**
 * Trello #103: «Segna disponibile» con prenotazioni da annullare. Chiede solo conferma; senza prenotazioni il Calendario apre subito, senza dialogo.
 * Le prenotazioni si annullano solo con il codice dell'anteprima: se cambiano il server risponde 409 e si conferma di nuovo.
 */
export function OpenSlotsDialog({ spec, initialPreview, onClose, onDone }: OpenSlotsDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const openedText = useOpenedToastText();
  // stessa chiave a un nuovo tentativo dopo un errore di rete (il server rende il risultato salvato); nuova solo dopo un 409 o una chiave riusata
  const [idempotencyKey, setKey] = useState(newIdempotencyKey);
  const [changed, setChanged] = useState(false);

  // niente cache oltre il dialogo; l'anteprima del tocco vale finché un evento realtime o un 409 non la rileggono
  const preview = useQuery({
    queryKey: [...OPEN_PREVIEW_KEY, spec],
    queryFn: () => api.gestore.previewDelegation(spec),
    initialData: initialPreview,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  // a 409 il pulsante di conferma si spegne: il focus passa alla riga di stato (non resta sul corpo della pagina)
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (changed) statusRef.current?.focus();
  }, [changed]);

  const open = useMutation({
    // il codice è letto al clic: il pulsante è spento mentre l'anteprima si rilegge
    mutationFn: () => api.gestore.createDelegation({ ...spec, ...(preview.data?.previewToken ? { previewToken: preview.data.previewToken } : {}) }, idempotencyKey),
    onSuccess: (r) => {
      toast(openedText(r));
      void qc.invalidateQueries({ queryKey: ["gestore"], predicate: (q) => !isOpenPreviewKey(q.queryKey) });
      onDone();
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : undefined;
      if (e instanceof ApiError && e.status === 409 && (code === "preview_changed" || code === "preview_required")) {
        // le prenotazioni non sono più quelle viste: nulla è stato scritto, si rilegge e si conferma di nuovo
        setChanged(true);
        setKey(newIdempotencyKey());
        void preview.refetch();
        return;
      }
      if (e instanceof ApiError && e.status === 409 && code === "key_reused") {
        setKey(newIdempotencyKey());
        toast(t("err.generic"));
        return;
      }
      if (e instanceof ApiError && e.status === 422 && code === "nothing_to_open") {
        toast(t("gestore.open.none"));
        void qc.invalidateQueries({ queryKey: ["gestore"] });
        onClose();
        return;
      }
      toast(t("err.generic"));
      void qc.invalidateQueries({ queryKey: GK.calendar });
    },
  });

  const included = preview.data?.included ?? 0;
  const bookings = preview.data?.bookings ?? 0;
  const previewCode = preview.error instanceof ApiError ? preview.error.code : undefined;
  // le prenotazioni sono cambiate anche senza un 409 (evento realtime): codice diverso o prenotazioni sparite
  const shifted = !!preview.data && (preview.data.previewToken !== initialPreview.previewToken || ((initialPreview.bookings ?? 0) > 0) !== (bookings > 0));

  return (
    <Dialog
      open
      title={t("action.segna-aperto")}
      onClose={onClose}
      locked={open.isPending}
      actions={
        <>
          <ActionButton disabled={!preview.isSuccess || preview.isFetching || included === 0 || open.isPending} onClick={() => open.mutate()}>
            {t("action.conferma-apertura")}
          </ActionButton>
          <ActionButton variant="tertiary" onClick={onClose}>
            {t("action.annulla")}
          </ActionButton>
        </>
      }
    >
      <div className={g.stack}>
        {(changed || shifted) && (
          <p ref={statusRef} tabIndex={-1} className={page.lede} role="status">
            {t("gestore.open.previewChanged")}
          </p>
        )}
        {preview.isFetching ? (
          <p className={page.lede} role="status">
            {t("common.loading")}
          </p>
        ) : preview.isError ? (
          <p className={page.lede}>{t(previewCode === "nothing_to_open" ? "gestore.open.none" : "err.generic")}</p>
        ) : included === 0 ? (
          <p className={page.lede}>{t("gestore.open.none")}</p>
        ) : (
          bookings > 0 && (
            <p className={form.error} role="alert">
              {t("gestore.open.confirmBooked")}
            </p>
          )
        )}
      </div>
    </Dialog>
  );
}
