import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import styles from "./ChatBubble.module.css";

interface ChatBubbleProps {
  /** `agent` = «Chat / {agentName}», `player` = «Chat / Giocatore». */
  from: "agent" | "player";
  children: ReactNode;
}

export function ChatBubble({ from, children }: ChatBubbleProps) {
  return <div className={cx(styles.bubble, from === "agent" ? styles.agent : styles.player)}>{children}</div>;
}
