import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { TEXT, Timeline } from "../script";

/** S1 apertura: logo + hero su tre righe sfalsate di 6 frame, terza riga in accento. */
export const S1: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const end = tl.S1.to * FPS;
  if (frame >= end) return null;
  const out = clamp((end - frame) / 12);
  return (
    <div style={{ position: "absolute", inset: 0, background: C.bg, opacity: out, transform: `translateY(${-40 * (1 - out)}px)` }}>
      <div style={{ position: "absolute", left: 160, top: 120, fontFamily: FONT, fontWeight: 700, fontSize: 44, color: C.text }}>
        <span style={{ color: C.accent }}>●</span> {TEXT.logo}
      </div>
      <div style={{ position: "absolute", left: 160, top: 540, transform: "translateY(-50%)", fontFamily: FONT, fontWeight: 700, fontSize: 132, letterSpacing: -6, lineHeight: 1.04 }}>
        {TEXT.hero.map((l, i) => {
          const k = easeOut(clamp((frame - i * 6) / 14));
          return (
            <div key={l} style={{ color: i === 2 ? C.accent : C.text, opacity: k, transform: `translateY(${40 * (1 - k)}px)`, whiteSpace: "nowrap" }}>
              {l}
            </div>
          );
        })}
      </div>
    </div>
  );
};
