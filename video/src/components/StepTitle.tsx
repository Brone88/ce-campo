import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, mix, ramp } from "../anim";
import { Timeline } from "../script";

/** Eyebrow in alto nel pannello (x+48, y+44). */
export const StepTitle: React.FC<{ text: string; from: number; to: number; t: number; color?: string; dotColor?: string; fade?: number }> = ({ text, from, to, t, color = C.text2, dotColor = C.accent, fade = 1 }) => {
  const f = 4 / FPS;
  const o = clamp((t - from) / f) * clamp((to - t) / f) * fade;
  if (o <= 0) return null;
  return (
    <div style={{ position: "absolute", left: 680 + 48, top: 50 + 44, opacity: o, fontFamily: FONT, fontWeight: 700, fontSize: 22, letterSpacing: 1.5, textTransform: "uppercase", color }}>
      <span style={{ color: dotColor }}>●</span> {text}
    </div>
  );
};

/** Tutti i titoli dei passi (tl.steps): lime sul pannello scuro di S4 (anche a metà del passo 03 e 04), sfumano con lo Stage a fine S5. */
export const StepTitles: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const dark = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, tl.T, tl.T + 0.4));
  const fade = clamp((tl.S5.to - t) / (12 / FPS));
  return (
    <>
      {tl.steps.map((s, i) => (
        <StepTitle key={i} text={s.text} from={s.from} to={s.to} t={t} color={mix(C.text2, C.lime, dark)} dotColor={mix(C.accent, C.lime, dark)} fade={fade} />
      ))}
    </>
  );
};
