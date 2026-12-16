import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, mix } from "../anim";

/** Eyebrow in alto nel pannello (x+48, y+44). */
export const StepTitle: React.FC<{ text: string; from: number; to: number; t: number; color?: string; dotColor?: string; fade?: number; pos?: { left: number; top: number; center?: boolean } }> = ({ text, from, to, t, color = C.text2, dotColor = C.accent, fade = 1, pos = { left: 728, top: 94 } }) => {
  const f = 4 / FPS;
  const o = clamp((t - from) / f) * clamp((to - t) / f) * fade;
  if (o <= 0) return null;
  return (
    <div style={{ position: "absolute", left: pos.left, top: pos.top, transform: pos.center ? "translateX(-50%)" : undefined, whiteSpace: "nowrap", opacity: o, fontFamily: FONT, fontWeight: 700, fontSize: 22, letterSpacing: 1.5, textTransform: "uppercase", color }}>
      <span style={{ color: dotColor }}>●</span> {text}
    </div>
  );
};

/** Tutti i titoli dei passi: lime sul pannello scuro (`dark` 0..1), sfumano con `fade`. */
export const StepTitles: React.FC<{ t: number; steps: { from: number; to: number; text: string }[]; dark: number; fade: number; pos?: { left: number; top: number; center?: boolean } }> = ({ t, steps, dark, fade, pos }) => (
  <>
    {steps.map((s, i) => (
      <StepTitle key={i} text={s.text} from={s.from} to={s.to} t={t} color={mix(C.text2, C.lime, dark)} dotColor={mix(C.accent, C.lime, dark)} fade={fade} pos={pos} />
    ))}
  </>
);
