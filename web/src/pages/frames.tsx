import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { chatApi } from "../core/api";
import { AppHeader } from "../components/AppHeader/AppHeader";
import { BottomNav } from "../components/BottomNav/BottomNav";
import { Composer } from "../components/Composer/Composer";
import { Screen } from "../components/Screen/Screen";
import { useMe } from "../core/session";
import { Bell } from "./gestore/Bell";
import { PlayerBell } from "./player/PlayerBell";

interface FrameProps {
  /** `false` = niente composer (schermate non conversazionali). */
  composer?: "default" | "info" | false;
  children: ReactNode;
}

function Bottom({ variant, composer, onSubmit }: { variant: "player" | "gestore"; composer: FrameProps["composer"]; onSubmit?: (text: string) => void }) {
  return (
    <div>
      {composer !== false && <Composer variant={composer ?? "default"} onSubmit={onSubmit} />}
      <BottomNav variant={variant} />
    </div>
  );
}

export function PlayerFrame({ composer = false, tabs, children }: FrameProps & { tabs?: ReactNode }) {
  // la route `*` monta questo frame anche per anonimi e gestori: la campanella è solo del giocatore
  const isPlayer = useMe().data?.user.role === "player";
  return (
    <Screen header={<AppHeader bell={isPlayer ? <PlayerBell /> : undefined} tabs={tabs} />} bottom={<Bottom variant="player" composer={composer} />}>
      {children}
    </Screen>
  );
}

export function GestoreFrame({ composer = false, children }: FrameProps) {
  const navigate = useNavigate();
  // il composer fuori dalla chat porta il messaggio nella stessa conversazione e vi apre la chat
  const send = (text: string) => void chatApi.post({ text }).finally(() => navigate("/gestore"));
  return (
    <Screen header={<AppHeader variant="gestore" bell={<Bell />} />} bottom={<Bottom variant="gestore" composer={composer} onSubmit={send} />}>
      {children}
    </Screen>
  );
}

/** Accesso, registrazione, admin: intestazione senza navigazione. */
export function PlainFrame({ children }: { children: ReactNode }) {
  return <Screen header={<AppHeader />}>{children}</Screen>;
}
