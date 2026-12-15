import React from "react";
import { C, FONT } from "../theme";
import { clamp } from "../anim";

/** Eyebrow in alto nel pannello (x+48, y+44). */
export const StepTitle: React.FC<{ text: string; from: number; to: number; t: number; color?: string; dotColor?: string; fade?: number }> = ({ text, from, to, t, color = C.text2, dotColor = C.accent, fade = 1 }) => {
  const f = 4 / 30;
  const o = clamp((t - from) / f) * clamp((to - t) / f) * fade;
  if (o <= 0) return null;
  return (
    <div style={{ position: "absolute", left: 680 + 48, top: 50 + 44, opacity: o, fontFamily: FONT, fontWeight: 700, fontSize: 22, letterSpacing: 1.5, textTransform: "uppercase", color }}>
      <span style={{ color: dotColor }}>●</span> {text}
    </div>
  );
};
