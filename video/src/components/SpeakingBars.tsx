import React from "react";
import { C } from "../theme";

/** 5 barre 8x(12-56) px, spazio 6, mosse da seni a 3-5 Hz sfasati. */
export const SpeakingBars: React.FC<{ t: number; cx: number; cy: number }> = ({ t, cx, cy }) => {
  const freqs = [3.2, 4.4, 3.8, 5, 3.5];
  const phases = [0, 1.3, 2.1, 0.7, 2.9];
  return (
    <div style={{ position: "absolute", left: cx - 24 - 12, top: cy - 28, width: 72, height: 56, display: "flex", gap: 6, alignItems: "center", justifyContent: "center" }}>
      {freqs.map((f, i) => {
        const h = 12 + (56 - 12) * (0.5 + 0.5 * Math.sin(2 * Math.PI * f * t + phases[i]));
        return <div key={i} style={{ width: 8, height: h, borderRadius: 4, background: C.lime }} />;
      })}
    </div>
  );
};
