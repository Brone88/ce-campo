import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DelegationPreviewResponse, DelegationSpecInput } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode, newIdempotencyKey } from "../../core/api";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import g from "./Gestore.module.css";
import { formatLongDay, localParts } from "./time";

type PreviewSlot = DelegationPreviewResponse["slots"][number];

const EXCLUDED: Record<string, CopyKey> = {
  external: "delegation.multi.occupazione-esterna-escluso",
  booked: "gestore.revoke.prenotato-servicename-escluso",
  closed: "gestore.excluded.closed",
  past: "gestore.excluded.past",
  already_delegated: "gestore.excluded.delegated",
};

/** Una riga del riepilogo: fascia oraria, esito (incluso / escluso) e giorno. */
export function SlotRow({ slot, tz, included }: { slot: PreviewSlot; tz: string; included: CopyKey }) {
  const t = useCopy();
  const from = localParts(slot.startAt, tz);
  const to = localParts(slot.endAt, tz);
  const state = slot.status === "included" ? t(included) : t(EXCLUDED[slot.reason ?? ""] ?? "gestore.excluded.other");
  return <Row indicator={from.time} title={state} subtitle={`${formatLongDay(from.date)} · ${from.time}–${to.time}`} />;
}

interface DelegationDialogProps {
  spec: DelegationSpecInput;
  tz: string;
  /** Nome del campo (riepilogo «Campo»). */
  fieldName?: string;
  onClose: () => void;
}

/** UC31 / UC32: «Stai affidando a {agentName}» → «Conferma delega» → «Delega attiva». Si monta solo con una selezione. */
export function DelegationDialog({ spec, tz, fieldName, onClose }: DelegationDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const key = useRef<string | undefined>(undefined);
  const [done, setDone] = useState(false);
  const single = spec.kind === "single";

  const preview = useQuery({ queryKey: ["gestore", "delegation-preview", spec], queryFn: () => api.gestore.previewDelegation(spec), gcTime: 0, retry: false });
  const create = useMutation({
    mutationFn: () => {
      key.current ??= newIdempotencyKey();
      return api.gestore.createDelegation(spec, key.current);
    },
    onSuccess: () => {
      setDone(true);
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: (e) => {
      key.current = undefined;
      toast(errorCode(e) === "nothing_to_delegate" ? t("gestore.delegation.failed") : t("err.generic"));
    },
  });

  const p = preview.data;
  const included: CopyKey = single ? "delegation.single.libero-e-selezionato" : "delegation.multi.libero-incluso";

  return (
    <Dialog
      open
      title={done ? t("delegation.single.delega-attiva") : t("delegation.single.stai-affidando-a-agentname")}
      onClose={onClose}
      actions={
        done ? undefined : (
          <ActionButton disabled={create.isPending || !p || p.included === 0} onClick={() => create.mutate()}>
            {t("action.conferma-delega")}
          </ActionButton>
        )
      }
    >
      {done ? (
        <div className={g.stack}>
          <InfoNote>{t("delegation.single.la-delega-e-salvata-e-sincronizzata")}</InfoNote>
          {!single && <InfoNote>{t("delegation.multi.nessuna-modifica-alle-occupazioni-pr")}</InfoNote>}
        </div>
      ) : (
        <div className={g.stack}>
          {fieldName && <FieldBox label={t("delegation.single.campo")} value={fieldName} />}
          {preview.isError && <p className={g.muted}>{t("err.generic")}</p>}
          {p && (
            <>
              <p className={g.muted}>{t("gestore.slots", { n: p.slots.length })}</p>
              <div className={g.stack}>
                {p.slots.map((s) => (
                  <SlotRow key={`${s.fieldId}${s.startAt}`} slot={s} tz={tz} included={included} />
                ))}
              </div>
              {single && p.excluded === 0 && <p className={g.muted}>{t("delegation.single.nessuna-occupazione-esistente")}</p>}
              <InfoNote>{t("delegation.single.agentname-potra-prenotarlo-senza-chi")}</InfoNote>
              {!single && p.excluded > 0 && <InfoNote>{t("delegation.multi.prima-di-prendere-prenotazioni-ester")}</InfoNote>}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

interface RevokeDialogProps {
  delegationId: string;
  slots: number;
  onClose: () => void;
}

/** UC28: «Riprendi controllo» — vale per le occorrenze future e ancora libere; le prenotate restano escluse. */
export function RevokeDialog({ delegationId, slots, onClose }: RevokeDialogProps) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [result, setResult] = useState<{ revoked: number; keptBooked: number } | null>(null);

  const revoke = useMutation({
    mutationFn: () => api.gestore.revokeDelegation(delegationId),
    onSuccess: (r) => {
      setResult({ revoked: r.revoked, keptBooked: r.keptBooked });
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: () => toast(t("err.generic")),
  });

  return (
    <Dialog
      open
      title={result ? t("gestore.revoke.controllo-ripreso") : t("gestore.revoke.riprendi-controllo")}
      onClose={onClose}
      actions={
        result ? undefined : (
          <>
            <ActionButton disabled={revoke.isPending} onClick={() => revoke.mutate()}>
              {t("action.conferma-revoca")}
            </ActionButton>
            <ActionButton variant="secondary" onClick={onClose}>
              {t("action.annulla")}
            </ActionButton>
          </>
        )
      }
    >
      <div className={g.stack}>
        {result ? (
          <>
            <Row indicator={t("gestore.slots", { n: result.revoked })} title={t("gestore.revoke.futuri-e-liberi-revocabili")} />
            {result.keptBooked > 0 && <Row indicator={t("gestore.slots", { n: result.keptBooked })} title={t("gestore.revoke.prenotato-servicename-escluso")} />}
          </>
        ) : (
          <>
            <Row indicator={t("gestore.slots", { n: slots })} title={t("gestore.revoke.futuri-e-liberi-revocabili")} />
            <InfoNote>{t("gestore.revoke.dopo-la-revoca-agentname-verifichera")}</InfoNote>
          </>
        )}
      </div>
    </Dialog>
  );
}
