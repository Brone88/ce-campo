import React from "react";
import { C, FONT } from "../theme";
import { clamp } from "../anim";
import { CaptionDef } from "../script-common";

/** Box centrato a x=1252, fascia y=880-1030. Cambio didascalia: dissolvenza di 4 frame. */
export const Caption: React.FC<{ cap: CaptionDef; t: number; cx?: number; bottom?: number; maxWidth?: number; size?: number }> = ({ cap, t, cx = 1252, bottom = 50, maxWidth = 1080, size = 38 }) => {
  const fade = 4 / 30;
  const o = clamp((t - cap.from) / fade) * clamp((cap.to - t) / fade);
  if (o <= 0) return null;
  return (
    <div style={{ position: "absolute", left: cx, bottom, transform: "translateX(-50%)", opacity: o }}>
      <div
        style={{
          width: "max-content",
          maxWidth,
          boxSizing: "border-box",
          padding: size < 38 ? "13px 28px" : "17px 32px",
          borderRadius: 20,
          background: "rgba(18,60,46,0.94)",
          color: "#fff",
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: size,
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
