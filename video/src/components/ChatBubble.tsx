import React from "react";
import { C, FONT, R } from "../theme";

export const Bubble: React.FC<{ side: "joker" | "player"; children: React.ReactNode }> = ({ side, children }) => (
  <div
    style={{
      alignSelf: side === "joker" ? "flex-start" : "flex-end",
      maxWidth: "88%",
      boxSizing: "border-box",
      padding: "16px 20px",
      fontFamily: FONT,
      fontSize: 24,
      lineHeight: 1.45,
      textWrap: "pretty",
      color: C.text,
      background: side === "joker" ? C.bubbleJoker : C.bubblePlayer,
      border: side === "joker" ? `1px solid ${C.line}` : "none",
      borderRadius: R.bubble,
      ...(side === "joker" ? { borderBottomLeftRadius: R.bubbleTail } : { borderBottomRightRadius: R.bubbleTail }),
    }}
  >
    {children}
  </div>
);

/** Puntini di digitazione del Joker (14 frame prima della bolla). */
export const TypingDots: React.FC<{ t: number }> = ({ t }) => (
  <div
    style={{
      display: "flex",
      gap: 8,
      padding: "20px 22px",
      background: C.bubbleJoker,
      border: `1px solid ${C.line}`,
      borderRadius: R.bubble,
      borderBottomLeftRadius: R.bubbleTail,
    }}
  >
    {[0, 1, 2].map((i) => (
      <div key={i} style={{ width: 11, height: 11, borderRadius: 6, background: C.text2, opacity: 0.35 + 0.65 * Math.max(0, Math.sin(t * 9 - i * 0.9)) }} />
    ))}
  </div>
);
