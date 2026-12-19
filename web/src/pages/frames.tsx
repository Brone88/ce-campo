import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { chatApi } from "../core/api";
import { AppHeader } from "../components/AppHeader/AppHeader";
import { BottomNav } from "../components/BottomNav/BottomNav";
import { Composer } from "../components/Composer/Composer";
import { Screen } from "../components/Screen/Screen";
import { useMe } from "../core/session";
import { SHELL_QUERY, useMediaQuery } from "../lib/useMediaQuery";
import { Bell } from "./gestore/Bell";
import { SidebarPlan } from "./gestore/TrialNotice";
import { useDock } from "../core/chat/dockContext";
import { PlayerBell } from "./player/PlayerBell";

interface FrameProps {
  /** `false` = niente composer (schermate non conversazionali). */
  composer?: "default" | "info" | false;
  children: ReactNode;
}

export function PlayerFrame({ composer = false, tabs, pinned, children }: FrameProps & { tabs?: ReactNode; pinned?: ReactNode }) {
  // la route `*` monta questo frame anche per anonimi e gestori: la campanella è solo del giocatore
  const isPlayer = useMe().data?.user.role === "player";
  return (
    <Screen header={<AppHeader bell={isPlayer ? <PlayerBell /> : undefined} tabs={tabs} />} pinned={pinned} composer={composer !== false && <Composer variant={composer} />} nav={<BottomNav variant="player" />}>
      {children}
    </Screen>
  );
}

export function GestoreFrame({ composer = false, width, children }: FrameProps & { width?: "column" | "wide" }) {
  const navigate = useNavigate();
  // con la chat fissa (da 1280px) il composer è quello della chat: la pagina non ne ha uno suo
  const { docked } = useDock();
  // da 1024px la barra laterale porta in fondo la card del piano
  const shell = useMediaQuery(SHELL_QUERY);
  // il composer fuori dalla chat porta il messaggio nella stessa conversazione e vi apre la chat
  const send = (text: string) => void chatApi.post({ text }).finally(() => navigate("/gestore"));
  return (
    <Screen header={<AppHeader variant="gestore" bell={<Bell />} />} composer={composer !== false && !docked && <Composer variant={composer} onSubmit={send} dictation="gestore" />} nav={<BottomNav variant="gestore" hideChat={docked} footer={shell ? <SidebarPlan /> : undefined} />} shell="gestore" width={width} docked={docked}>
      {children}
    </Screen>
  );
}

/** Accesso, registrazione, admin: intestazione senza navigazione. */
export function PlainFrame({ children }: { children: ReactNode }) {
  return <Screen header={<AppHeader />}>{children}</Screen>;
}
