import React from "react";
import { C, FONT } from "../theme";
import { TEXT } from "../script";
import { JokerIcon } from "./Actors";

/** Cornice 480x980 a (110,50); schermo 452x952: header 76, chat 792, compositore 84. */
export const Phone: React.FC<{ chat: React.ReactNode; typed: string | null; caret: boolean }> = ({ chat, typed, caret }) => (
  <div style={{ position: "absolute", left: 110, top: 50, width: 480, height: 980, boxSizing: "border-box", border: `14px solid ${C.phoneBody}`, borderRadius: 56, background: C.bg, overflow: "hidden", boxShadow: "0 20px 50px rgba(18,60,46,0.25)" }}>
    <div style={{ height: 76, boxSizing: "border-box", display: "flex", alignItems: "center", gap: 12, padding: "0 20px", borderBottom: `1px solid ${C.line}`, fontFamily: FONT, fontWeight: 700, fontSize: 26, color: C.text }}>
      <JokerIcon size={44} />
      {TEXT.phoneHeader}
    </div>
    <div style={{ height: 792, position: "relative", overflow: "hidden" }}>{chat}</div>
    <div style={{ height: 84, boxSizing: "border-box", padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, borderTop: `1px solid ${C.line}`, background: C.bg }}>
      <div style={{ flex: 1, height: 56, borderRadius: 28, background: "#fff", border: `1px solid ${C.line}`, boxSizing: "border-box", padding: "0 20px", display: "flex", alignItems: "center", fontFamily: FONT, fontSize: 22, color: typed ? C.text : C.text2, overflow: "hidden", whiteSpace: "nowrap" }}>
        {typed ? (
          <>
            {typed}
            {caret && <span style={{ width: 2, height: 26, background: C.text, marginLeft: 2 }} />}
          </>
        ) : (
          TEXT.composerPlaceholder
        )}
      </div>
      <div style={{ width: 56, height: 56, borderRadius: 28, background: C.primary, display: "flex", alignItems: "center", justifyContent: "center", opacity: typed ? 1 : 0.55 }}>
        <svg width="26" height="26" viewBox="0 0 24 24">
          <path d="M3 20l18-8L3 4v6l12 2-12 2z" fill={C.lime} />
        </svg>
      </div>
    </div>
  </div>
);
