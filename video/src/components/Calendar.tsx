import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut, mix } from "../anim";
import { Timeline, TEXT } from "../script";
import { Handset } from "./Actors";

const D = 1 / FPS;
const AV = { bg: "#f1f7e7", line: "#80a15c", dark: "#15352b", sub: "#52665d" };
const BK = { bg: "#3a6745", date: "#ffffff", sub: "#e3efd4" };

/** Casella del calendario (108x54): «Disponibile» o «Prenotato» (verde pieno, leggibile da lontano); b = 0..1 tra i due stati. */
export const Cell: React.FC<{ date: string; b: number; scale?: number }> = ({ date, b, scale = 1 }) => (
  <div
    style={{
      width: 108,
      height: 54,
      transform: scale === 1 ? undefined : `scale(${scale})`,
      transformOrigin: "0 0",
      boxSizing: "border-box",
      borderRadius: 12,
      overflow: "hidden",
      position: "relative",
      fontFamily: FONT,
      background: mix(AV.bg, BK.bg, b),
      border: `1px solid ${mix(AV.line, BK.bg, b)}`,
      padding: "6px 10px 6px 15px",
      display: "flex",
      flexDirection: "column",
      justifyContent: "center",
    }}
  >
    <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 5, background: mix(AV.line, BK.bg, b) }} />
    <div style={{ fontSize: 16, fontWeight: 700, lineHeight: "20px", color: mix(AV.dark, BK.date, b), whiteSpace: "nowrap" }}>{date}</div>
    <div style={{ fontSize: 13, fontWeight: 700, lineHeight: "17px", color: mix(AV.sub, BK.sub, b), whiteSpace: "nowrap" }}>{b > 0.5 ? TEXT.grid.booked : TEXT.grid.available}</div>
  </div>
);

export const CELL_X = [1436, 1556, 1676];
export const CELL_Y = [390, 452, 514];
const cellXY = (k: number) => ({ x: CELL_X[k % 3], y: CELL_Y[Math.floor(k / 3)] });
const dateOf = (k: number) => (k === 0 ? TEXT.grid.first : TEXT.grid.dates[k - 1]);

/** Istante in cui la casella k diventa «Prenotato» (0: il vincitore di oggi; k: arrivo L_k). */
export const bookedAt = (tl: Timeline, k: number) => (k === 0 ? tl.montage.from : tl.montage.landings[k - 1]);
const appearAt = (tl: Timeline, k: number) => (k === 0 ? tl.montage.from : tl.montage.from + 0.2 + (k - 1) * 2 * D);

export const bookedK = (t: number, tl: Timeline, k: number) => clamp((t - bookedAt(tl, k)) / (4 * D));

/** Calendario dei giovedì: 9 caselle sotto il chip. La 0 nasce dalla card dell'avviso, le altre salgono da sotto il chip. */
export const ThursdayGrid: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  if (t < tl.montage.from) return null;
  const ring = clamp((t - tl.montage.ex.check) / (tl.montage.landings[0] - tl.montage.ex.check));
  return (
    <>
      {Array.from({ length: 9 }, (_, k) => {
        const at = appearAt(tl, k);
        if (t < at) return null;
        const p = cellXY(k);
        const e = k === 0 ? easeInOut(clamp((t - at) / (10 * D))) : easeOut(clamp((t - at) / (8 * D)));
        const b = k === 0 ? 1 : bookedK(t, tl, k);
        const pop = k === 0 ? 1 : 1 + 0.12 * Math.sin(Math.PI * clamp((t - bookedAt(tl, k)) / (6 * D)));
        const dy = k === 0 ? 0 : (358 - (p.y + 27)) * (1 - e);
        const sc = k === 0 ? 1 : 0.6 + 0.4 * e;
        const showRing = k === 1 && t >= tl.montage.ex.check && t < tl.montage.landings[0];
        const ringO = 0.65 + 0.35 * Math.cos(2 * Math.PI * (ring * 2));
        return (
          <div key={k} style={{ position: "absolute", left: p.x, top: p.y, width: 108, height: 54, opacity: e, transform: `translateY(${dy}px) scale(${sc * pop})` }}>
            <Cell date={dateOf(k)} b={b} />
            {showRing && <div style={{ position: "absolute", left: -4, top: -4, right: -4, bottom: -4, borderRadius: 16, border: `3px solid ${C.lime}`, opacity: ringO }} />}
          </div>
        );
      })}
    </>
  );
};

/** Casella specchio sopra il Joker (scala 1.25, punta in basso): la stessa «gio 7 gen» della griglia, cambia stato nello stesso frame. */
export const MirrorCell: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const m = tl.montage;
  if (t < m.ex.check || t >= m.ex.mirrorEnd + 8 * D) return null;
  const ap = appearStyle(t, m.ex.check);
  const out = clamp((m.ex.mirrorEnd + 8 * D - t) / (8 * D));
  const b = bookedK(t, tl, 1);
  const pop = 1 + 0.12 * Math.sin(Math.PI * clamp((t - m.landings[0]) / (6 * D)));
  return (
    <div style={{ position: "absolute", left: 1010 - 67.5, top: 278, width: 135, height: 68, opacity: (ap.opacity as number) * out, transform: `${ap.transform} scale(${pop})` }}>
      <div style={{ boxShadow: "0 4px 14px rgba(18,60,46,0.12)", borderRadius: 12, width: 135, height: 68 }}>
        <Cell date={TEXT.grid.dates[0]} b={b} scale={1.25} />
      </div>
      <div style={{ position: "absolute", left: 135 / 2 - 8, top: 66, width: 16, height: 16, transform: "rotate(45deg) translate(-2px,-2px)", background: mix(AV.bg, BK.bg, b), borderRight: `1px solid ${mix(AV.line, BK.bg, b)}`, borderBottom: `1px solid ${mix(AV.line, BK.bg, b)}`, clipPath: "polygon(100% 0,100% 100%,0 100%)" }} />
    </div>
  );
};

/** Fumetto della richiesta accanto al primo avatar. */
export const AskBubble: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const { ask, fly } = tl.montage.ex;
  if (t < ask || t >= fly + 4 * D) return null;
  const ap = appearStyle(t, ask);
  const shrink = clamp((t - fly) / (4 * D));
  return (
    <div style={{ position: "absolute", left: 782, top: 632, height: 40, opacity: (ap.opacity as number) * (1 - shrink), transform: `${ap.transform} scale(${1 - 0.5 * shrink})`, transformOrigin: "0 50%" }}>
      <div style={{ position: "absolute", left: -6, top: 14, width: 12, height: 12, background: "#fff", borderLeft: `1px solid ${C.line}`, borderBottom: `1px solid ${C.line}`, transform: "rotate(45deg)" }} />
      <div style={{ position: "relative", height: 40, boxSizing: "border-box", padding: "0 14px", display: "flex", alignItems: "center", background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, fontFamily: FONT, fontWeight: 700, fontSize: 18, color: AV.dark, whiteSpace: "nowrap" }}>{TEXT.ask}</div>
    </div>
  );
};

/** Pillola «Senza chiamare» sotto il Joker: pop a L1, pulsa a ogni arrivo, sfuma con il contatore. */
export const NoCallPill: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const from = tl.montage.ex.noCall;
  // sfuma prima che parta la prima prenotazione veloce (L2: avatar 30 frame prima), cosi nessuna pillola la attraversa
  const end = tl.montage.landings[1] - 30 * D;
  if (t < from || t >= end) return null;
  const ap = appearStyle(t, from);
  const last = tl.montage.landings.filter((x) => t >= x).pop()!;
  const pulse = last > from ? 1 + 0.06 * Math.sin(Math.PI * clamp((t - last) / (6 * D))) : 1;
  return (
    <div style={{ position: "absolute", left: 1010, top: 602, opacity: (ap.opacity as number) * clamp((end - t) / (8 * D)), transform: `translate(-50%,-50%) ${ap.transform} scale(${pulse})` }}>
      <div style={{ height: 30, boxSizing: "border-box", padding: "0 14px", display: "flex", alignItems: "center", gap: 8, background: "#fff", border: `1.5px solid ${C.primary}`, borderRadius: 15, fontFamily: FONT, fontWeight: 700, fontSize: 18, color: C.primary, whiteSpace: "nowrap" }}>
        <span style={{ position: "relative", width: 16, height: 16, display: "inline-block" }}>
          <Handset size={16} color="#52665d" />
          <span style={{ position: "absolute", left: -2, top: 7, width: 20, height: 2, background: C.primary, transform: "rotate(-45deg)" }} />
        </span>
        {TEXT.noCall}
      </div>
    </div>
  );
};
