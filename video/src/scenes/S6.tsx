import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { TEXT, Timeline } from "../script";

/** S6 chiusura: fade-in 12 frame con scorrimento, ultimi 15 frame dissolvenza sul fondo carta. */
export const S6: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const s = tl.S6.from * FPS;
  const e = tl.S6.to * FPS;
  if (frame < s) return null;
  const lf = frame - s;
  const fin = easeOut(clamp(lf / 12));
  const fade = clamp((e - frame) / 15);
  return (
    <div style={{ position: "absolute", inset: 0, opacity: fin }}>
      <div style={{ position: "absolute", inset: 0, background: C.primary, opacity: fade }} />
      <div style={{ position: "absolute", inset: 0, opacity: fade, transform: `translateY(${40 * (1 - fin)}px)`, fontFamily: FONT }}>
        <div style={{ position: "absolute", left: 160, top: 470, transform: "translateY(-50%)", fontWeight: 700, fontSize: 132, letterSpacing: -6, lineHeight: 1.04, color: "#fff", whiteSpace: "nowrap" }}>
          Ci vediamo in <span style={{ color: C.lime }}>campo.</span>
        </div>
        <div style={{ position: "absolute", left: 160, top: 650, fontSize: 34, color: C.line }}>{TEXT.channels}</div>
        <div style={{ position: "absolute", left: 160, bottom: 90, fontWeight: 700, fontSize: 44, color: "#fff" }}>
          <span style={{ color: C.lime }}>●</span> {TEXT.logo}
        </div>
      </div>
    </div>
  );
};
