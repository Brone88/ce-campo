import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../components/Toast/Toast";
import { useCopy } from "../../lib/useCopy";
import { api, errorCode, newIdempotencyKey } from "../api";

/**
 * «Sì, prenota», «No, continua» e «Interrompi la ricerca» della scheda fissata (UC05–UC10, UC11). «Sì, prenota» usa una
 * Idempotency-Key generata una volta per opzione e riusata se la richiesta viene ripetuta.
 */
export function useSearchActions(searchId: string, onStopped?: () => void) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const keys = useRef(new Map<string, string>());

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["search"] });
    void qc.invalidateQueries({ queryKey: ["bookings"] });
  };
  const accept = useMutation({
    mutationFn: (optionId: string) => {
      const key = keys.current.get(optionId) ?? newIdempotencyKey();
      keys.current.set(optionId, key);
      return api.player.acceptOption(searchId, optionId, key);
    },
    onSuccess: (_r, optionId) => {
      keys.current.delete(optionId);
      toast(t("result.simultaneous.ci-vediamo-in-campo"));
      refresh();
    },
    onError: (e, optionId) => {
      if (errorCode(e) === "not_available") {
        keys.current.delete(optionId);
        toast(t("progress.notAvailable"));
        refresh();
      } else toast(t("err.generic"));
    },
  });
  const decline = useMutation({
    mutationFn: (optionId: string) => api.player.declineOption(searchId, optionId),
    onSuccess: refresh,
    onError: () => toast(t("err.generic")),
  });
  const stop = useMutation({
    mutationFn: () => api.player.cancelSearch(searchId),
    onSuccess: () => {
      toast(t("search.change.ricerca-interrotta"));
      refresh();
      onStopped?.();
    },
    onError: () => toast(t("err.generic")),
  });
  return { accept, decline, stop };
}
