import React from "react";
import { C } from "../theme";
import { Timeline } from "../script";
import { PhoneScreen, SCREEN_H, SCREEN_W } from "../app-ui/PhoneScreen";

/** Cornice 480x980 a (110,50); schermo 452x952: la PWA reale a 390 px CSS, scalata. */
export const Phone: React.FC<{ t: number; tl: Timeline; typed: string | null }> = ({ t, tl, typed }) => (
  <div style={{ position: "absolute", left: 110, top: 50, width: 480, height: 980, boxSizing: "border-box", border: `14px solid ${C.phoneBody}`, borderRadius: 56, background: C.bg, overflow: "hidden", boxShadow: "0 20px 50px rgba(18,60,46,0.25)" }}>
    <div style={{ width: SCREEN_W, height: SCREEN_H, position: "relative" }}>
      <PhoneScreen t={t} tl={tl} typed={typed} />
    </div>
  </div>
);
