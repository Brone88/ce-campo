import type { CopyKey } from "../copy/it";

type T = (key: CopyKey) => string;

/** Motivo di un problema in parole: il testo scritto dal gestore se c'è, altrimenti l'etichetta (al giocatore «Già occupato», al gestore «Prenotazione esterna»). */
export function conflictReasonText(t: T, reason: { code: string | null; details: string | null } | null, audience: "player" | "gestore"): string | null {
  if (!reason) return null;
  if (reason.details?.trim()) return reason.details.trim();
  switch (reason.code) {
    case "already_busy":
      return audience === "gestore" ? t("conflict.reasonExternal") : t("action.gia-occupato");
    case "closure":
      return t("action.chiusura");
    case "other":
      // «Altro» senza testo (righe storiche): al giocatore non dice nulla, meglio nessuna riga
      return audience === "gestore" ? t("action.altro") : null;
    default:
      return null;
  }
}
