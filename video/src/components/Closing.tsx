import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { TEXT } from "../script-common";

/** Chiusura: fade-in 12 frame con scorrimento, ultimi 15 frame dissolvenza sul fondo carta. `lead`/`accent`: frase su fondo scuro. */
export const Closing: React.FC<{ frame: number; from: number; to: number; lead?: string; accent?: string }> = ({ frame, from, to, lead = TEXT.closing.lead, accent = TEXT.closing.accent }) => {
  const s = from * FPS;
  const e = to * FPS;
  if (frame < s) return null;
  const lf = frame - s;
  const fin = easeOut(clamp(lf / 12));
  const fade = clamp((e - frame) / 15);
  return (
    <div style={{ position: "absolute", inset: 0, opacity: fin }}>
      <div style={{ position: "absolute", inset: 0, background: C.primary, opacity: fade }} />
      <div style={{ position: "absolute", inset: 0, opacity: fade, transform: `translateY(${40 * (1 - fin)}px)`, fontFamily: FONT }}>
        <div style={{ position: "absolute", left: 160, top: 470, transform: "translateY(-50%)", fontWeight: 700, fontSize: 132, letterSpacing: -6, lineHeight: 1.04, color: "#fff", whiteSpace: "nowrap" }}>
          {lead}
          <span style={{ color: C.lime }}>{accent}</span>
        </div>
        <div style={{ position: "absolute", left: 160, top: 650, fontSize: 34, color: C.line }}>{TEXT.channels}</div>
        <div style={{ position: "absolute", left: 160, bottom: 90, fontWeight: 700, fontSize: 44, color: "#fff" }}>
          <span style={{ color: C.lime }}>●</span> {TEXT.logo}
        </div>
      </div>
    </div>
  );
};
