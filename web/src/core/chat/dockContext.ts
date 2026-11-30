import { createContext, useCallback, useContext, type MutableRefObject } from "react";
import { SHELL_QUERY, useMediaQuery } from "../../lib/useMediaQuery";

export interface DockState {
  /** La chat fissa è montata: il frame toglie il composer della pagina e lascia lo spazio a destra. */
  docked: boolean;
  /** Bozza condivisa tra chat fissa e chat grande (del layout). Assente fuori dal layout. */
  draft: MutableRefObject<string> | null;
  /** Il layout segnala già `data-chat-busy` (la chat fissa può sparire a invio in corso): le chat non lo fanno. */
  busyManaged: boolean;
  /** Avviso «richiesta di eliminazione annullata» da mostrare nella chat fissa (solo sulla prima pagina). */
  deletionCancelled: boolean;
}

/** Fuori dal layout (StubPage, registrazione, test di pagina): nessuna chat fissa e nessuna bozza. */
export const DockContext = createContext<DockState>({ docked: false, draft: null, busyManaged: false, deletionCancelled: false });

export const useDock = (): DockState => useContext(DockContext);

/**
 * Props della bozza per un `Composer`. `always`: la chat fissa (esiste solo da 1280px);
 * altrimenti vale solo da 1024px, e sotto non si passa niente.
 */
export function useDraftProps(always = false): { initialText?: string; onTextChange?: (text: string) => void } {
  const { draft } = useDock();
  const desktop = useMediaQuery(SHELL_QUERY);
  const onTextChange = useCallback(
    (text: string) => {
      if (draft) draft.current = text;
    },
    [draft],
  );
  if (!draft || !(always || desktop)) return {};
  return { initialText: draft.current, onTextChange };
}
