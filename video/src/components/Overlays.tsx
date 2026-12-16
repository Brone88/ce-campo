import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp } from "../anim";

const pill: React.CSSProperties = { position: "absolute", fontFamily: FONT, fontWeight: 700, fontSize: 20, padding: "8px 18px", borderRadius: 999, whiteSpace: "nowrap", transform: "translate(-50%,-50%)" };

/** Etichetta di scena (pill grigia): «3 richieste in attesa» accanto al registro dell'Airone, «Controlla sul registro» sul bordo della sua card. */
export const ScenePill: React.FC<{ t: number; at: number; until?: number; text: string; x: number; y: number }> = ({ t, at, until, text, x, y }) => {
  if (t < at || (until !== undefined && t >= until + 6 / FPS)) return null;
  const a = appearStyle(t, at);
  const out = until !== undefined ? clamp((until + 6 / FPS - t) / (6 / FPS)) : 1;
  return <div style={{ ...pill, left: x, top: y, background: "#e4e8dc", border: `1px solid ${C.line}`, color: C.text2, opacity: (a.opacity as number) * out, transform: `translate(-50%,-50%) ${a.transform}` }}>{text}</div>;
};

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const RAIN_N = 30;
const DROPS = (() => {
  const r = rng(7);
  // 18 monete e 12 banconote mescolate, partenze distribuite su 2.0 s
  return Array.from({ length: RAIN_N }, (_, i) => ({ coin: i % 5 !== 1 && i % 5 !== 3 ? true : false, x: 1225 + r() * 210, delay: (i * 2.0) / RAIN_N, ph: r() * 6.28 }));
})();

/** Pioggia (culmine di S5): 30 elementi, 18 monete e 12 banconote; cade sul gestore tra il contatore (sopra) e l'etichetta (sotto). */
const RAIN_X = 1236;
const RAIN_Y = 368;
const RAIN_H = 166;
export const MoneyRain: React.FC<{ t: number; from: number; dur: number; dx?: number; dy?: number }> = ({ t, from, dur, dx = 0, dy = 0 }) => {
  const dt = t - from;
  if (dt < 0 || dt > dur + 0.1) return null;
  const H = RAIN_H;
  return (
    <div style={{ position: "absolute", left: RAIN_X + dx, top: RAIN_Y + dy, width: 190, height: H, overflow: "hidden", WebkitMaskImage: "linear-gradient(to bottom, transparent, #000 20px, #000 " + (H - 20) + "px, transparent)", maskImage: "linear-gradient(to bottom, transparent, #000 20px, #000 " + (H - 20) + "px, transparent)" }}>
      {DROPS.map((d, i) => {
        const k = (dt - d.delay) / (27 / FPS);
        if (k < 0 || k > 1) return null;
        const y = (H + 20) * k * k - 26;
        const x = 1272 + ((d.x - 1225) / 210) * 118 - RAIN_X;
        if (d.coin) {
          return (
            <div key={i} style={{ position: "absolute", left: x - 13, top: y, width: 26, height: 26, borderRadius: 13, boxSizing: "border-box", background: "#f0c24b", border: "2px solid #c9962a", color: "#7a5a12", fontFamily: FONT, fontWeight: 700, fontSize: 15, lineHeight: "22px", textAlign: "center", transform: `scaleX(${Math.cos(6 * Math.PI * k)})` }}>
              €
            </div>
          );
        }
        return (
          <div key={i} style={{ position: "absolute", left: x - 22 + 14 * Math.sin(d.ph + k * 5), top: y, width: 44, height: 24, borderRadius: 4, boxSizing: "border-box", background: "#8fb66b", border: "2px solid #3a6745", display: "flex", alignItems: "center", justifyContent: "center", transform: `rotate(${25 * Math.sin(d.ph + k * 8)}deg)` }}>
            <div style={{ width: 14, height: 14, borderRadius: 7, background: "#e3efd4", color: "#3a6745", fontFamily: FONT, fontWeight: 700, fontSize: 10, lineHeight: "14px", textAlign: "center" }}>€</div>
          </div>
        );
      })}
    </div>
  );
};
