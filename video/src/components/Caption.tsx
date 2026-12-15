import React from "react";
import { C, FONT } from "../theme";
import { clamp } from "../anim";
import { CaptionDef } from "../script";

/** Box centrato a x=1252, fascia y=880-1030. Cambio didascalia: dissolvenza di 4 frame. */
export const Caption: React.FC<{ cap: CaptionDef; t: number }> = ({ cap, t }) => {
  const fade = 4 / 30;
  const o = clamp((t - cap.from) / fade) * clamp((cap.to - t) / fade);
  if (o <= 0) return null;
  return (
    <div style={{ position: "absolute", left: 1252, bottom: 50, transform: "translateX(-50%)", opacity: o }}>
      <div
        style={{
          width: "max-content",
          maxWidth: 1080,
          boxSizing: "border-box",
          padding: "17px 32px",
          borderRadius: 20,
          background: "rgba(18,60,46,0.94)",
          color: "#fff",
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: 38,
          lineHeight: 1.25,
          textAlign: "center",
        }}
      >
        {cap.label && (
          <div style={{ fontSize: 20, letterSpacing: 1, color: C.lime, textTransform: "uppercase", marginBottom: 0, lineHeight: 1 }}>{cap.label}</div>
        )}
        {cap.lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  );
};
