import React from "react";
import { C } from "../theme";

/** Cornice del telefono (schermo 452x952 dentro 480x980, bordo 14): il contenuto è lo schermo della PWA, scalato. */
export const PhoneFrame: React.FC<{ children: React.ReactNode; left?: number; top?: number; scale?: number; style?: React.CSSProperties }> = ({ children, left = 110, top = 50, scale = 1, style }) => (
  <div style={{ position: "absolute", left, top, width: 480, height: 980, transform: `scale(${scale})`, transformOrigin: "0 0", ...style, boxSizing: "border-box", border: `14px solid ${C.phoneBody}`, borderRadius: 56, background: C.bg, overflow: "hidden", boxShadow: "0 20px 50px rgba(18,60,46,0.25)" }}>
    <div style={{ width: 452, height: 952, position: "relative" }}>{children}</div>
  </div>
);
