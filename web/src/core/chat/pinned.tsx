/**
 * Le barre fissate in cima ai tab del giocatore (Trello #129). Lo stato «quale pratica è aperta» sta sopra le pagine
 * (`PinnedProvider`, nel layout dei giocatori): passando da Chat a Calendario la barra aperta resta aperta. Fisarmonica:
 * una sola barra aperta alla volta. Senza provider (pagine montate da sole) lo stato è uno solo per il modulo.
 */
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Outlet } from "react-router-dom";
import { PinnedStatus } from "./PinnedStatus";
import { practiceKey } from "./practiceKey";
import { setStandalone, standaloneSnapshot, subscribeStandalone } from "./pinnedStandalone";
import styles from "./PinnedStatus.module.css";
import type { PinnedData } from "./useBookingGroups";

interface PinnedOpen {
  /** `search:<id>` o `booking:<id>`; `null` = tutte chiuse. */
  openGroup: string | null;
  setOpenGroup: (group: string | null) => void;
}

const PinnedContext = createContext<PinnedOpen | null>(null);

export function PinnedProvider({ children }: { children: ReactNode }) {
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const value = useMemo(() => ({ openGroup, setOpenGroup }), [openGroup]);
  return <PinnedContext.Provider value={value}>{children}</PinnedContext.Provider>;
}

/** Layout route dei giocatori: resta montato tra una pagina e l'altra. */
export function PinnedLayout() {
  return (
    <PinnedProvider>
      <Outlet />
    </PinnedProvider>
  );
}

export function usePinnedOpen(): PinnedOpen {
  const shared = useContext(PinnedContext);
  const alone = useSyncExternalStore(subscribeStandalone, standaloneSnapshot, () => null);
  const fallback = useMemo(() => ({ openGroup: alone, setOpenGroup: setStandalone }), [alone]);
  return shared ?? fallback;
}

/** Le barre una sotto l'altra, ognuna chiusa tranne al più una. */
export function PinnedBars({ practices }: { practices: PinnedData[] }) {
  const { openGroup, setOpenGroup } = usePinnedOpen();
  const onOpenChange = useCallback((group: string, open: boolean) => setOpenGroup(open ? group : null), [setOpenGroup]);

  return (
    <div className={styles.stack}>
      {practices.map((p) => (
        <PinnedStatus key={practiceKey(p)} pinned={p} open={openGroup === p.group || openGroup === practiceKey(p)} onOpenChange={(open) => onOpenChange(p.group, open)} />
      ))}
    </div>
  );
}
