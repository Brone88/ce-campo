import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut, springAt } from "../anim";
import { TEXT, Timeline } from "../script";

/** Card del messaggio di verifica (mWa, mTg): 348 px, centrata in verticale sulla riga. Non imita l'interfaccia delle app. */
export const MsgCard: React.FC<{
  t: number;
  kind: "wa" | "tg";
  channel: string;
  structure: string;
  at: number;
  glyph: React.ReactNode;
  cy: number;
  /** Tocco su «No, occupato» (solo WhatsApp). */
  tapNo?: number;
  /** Istante in cui la card si spegne senza risposta (Telegram). */
  offAt?: number;
}> = ({ t, channel, structure, at, glyph, cy, tapNo, offAt }) => {
  const c = TEXT.check;
  const D = 1 / FPS;
  const pressed = tapNo !== undefined ? clamp((t - tapNo) / (4 * D)) : 0;
  const off = offAt !== undefined ? clamp((t - offAt) / (8 * D)) : 0;
  const answered = pressed > 0 ? clamp((t - tapNo!) / (4 * D)) : 0;
  const cardO = 1 - 0.15 * answered - 0.6 * off;
  const dotOn = 1 - Math.max(answered > 0 ? 1 : 0, off);
  const pulse = 1 + 0.3 * (0.5 - 0.5 * Math.cos(2 * Math.PI * (((t * FPS) % 36) / 36)));
  const tapK = tapNo !== undefined ? clamp((t - tapNo) / (8 * D)) : 0;
  const press = tapNo === undefined || t < tapNo ? 1 : t < tapNo + 3 * D ? 1 - 0.04 * ((t - tapNo) / (3 * D)) : 0.96 + 0.04 * clamp((t - tapNo - 3 * D) / (3 * D));
  const btn: React.CSSProperties = { width: 152, height: 40, borderRadius: 20, boxSizing: "border-box", border: `1.5px solid ${C.primary}`, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 16, color: C.primary, position: "relative" };
  if (t < at) return null;
  return (
    <div style={{ position: "absolute", left: 1436, top: cy, width: 348, transform: "translateY(-50%)" }}>
      <div style={{ ...appearStyle(t, at), position: "relative" }}>
        <div>
          <div style={{ opacity: cardO, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, padding: 16, boxSizing: "border-box", fontFamily: FONT, color: C.text }}>
            <div style={{ height: 28, display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ width: 22, height: 22 }}>{glyph}</div>
              <span style={{ fontSize: 16, fontWeight: 700, color: C.text2 }}>{channel}</span>
              <span style={{ fontSize: 14, color: C.text2 }}>{c.head}</span>
            </div>
            <div style={{ marginTop: 10, fontSize: 15, lineHeight: 1.35 }}>
              <div>{c.line1(structure)}</div>
              <div>{c.line2}</div>
              <div>{c.line3}</div>
              <div>{c.line4}</div>
            </div>
            <div style={{ marginTop: 14, display: "flex", gap: 12 }}>
              <div style={{ ...btn, opacity: 1 - 0.65 * pressed }}>{c.yes}</div>
              <div style={{ ...btn, background: pressed > 0 ? C.primary : "transparent", color: pressed > 0 ? "#fff" : C.primary, transform: `scale(${press})` }}>
                {c.no}
                {tapK > 0 && tapK < 1 && <div style={{ position: "absolute", left: "50%", top: "50%", width: 56, height: 56, marginLeft: -28, marginTop: -28, borderRadius: 28, background: C.primary, opacity: 0.25 * (1 - tapK), transform: `scale(${easeOut(tapK)})` }} />}
              </div>
            </div>
          </div>
          {dotOn > 0 && <div style={{ position: "absolute", right: -5, top: -5, width: 14, height: 14, borderRadius: 7, background: C.lime, border: "2px solid #fff", boxSizing: "content-box", marginRight: -2, marginTop: -2, opacity: dotOn, transform: `scale(${pulse})` }} />}
        </div>
      </div>
    </div>
  );
};

const pill: React.CSSProperties = { position: "absolute", fontFamily: FONT, fontWeight: 700, fontSize: 20, padding: "8px 18px", borderRadius: 999, whiteSpace: "nowrap", transform: "translate(-50%,-50%)" };

/** «Partita persa»: pill centrata in (1610,700), sopra la card spenta. */
export const LostTag: React.FC<{ t: number; at: number }> = ({ t, at }) => {
  if (t < at) return null;
  const a = appearStyle(t, at);
  return <div style={{ ...pill, left: 1610, top: 700, background: "#e4e8dc", border: `1px solid ${C.line}`, color: C.text2, opacity: a.opacity, transform: `translate(-50%,-50%) ${a.transform}` }}>{TEXT.tags.lost}</div>;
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
export const MoneyRain: React.FC<{ t: number; from: number; dur: number }> = ({ t, from, dur }) => {
  const dt = t - from;
  if (dt < 0 || dt > dur + 0.1) return null;
  const H = RAIN_H;
  return (
    <div style={{ position: "absolute", left: RAIN_X, top: RAIN_Y, width: 190, height: H, overflow: "hidden", WebkitMaskImage: "linear-gradient(to bottom, transparent, #000 20px, #000 " + (H - 20) + "px, transparent)", maskImage: "linear-gradient(to bottom, transparent, #000 20px, #000 " + (H - 20) + "px, transparent)" }}>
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

/** Mazzo degli avvisi al vincitore (348x92, centro (1610,450)): la card nuova entra da sopra e copre le precedenti. */
export const NoticeDeck: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const first = tl.T + 4.33;
  const cards = [
    { at: first, line2: TEXT.noticeCard[1] },
    ...tl.montage.landings.map((at, i) => ({ at, line2: `Campo B · ${TEXT.montage[i].date} 21:00 · ${TEXT.montage[i].code}` })),
  ];
  const arrived = cards.filter((c) => t >= c.at);
  return (
    <>
      {arrived.map((c, j) => {
        const age = arrived.length - 1 - j;
        if (age > 2) return null;
        const k = easeOut(clamp((t - c.at) / (6 / FPS)));
        const ap = j === 0 ? appearStyle(t, c.at) : null;
        // la card nuova entra da sopra, opaca, e copre le precedenti che restano dietro, 6 px in basso a destra a testa
        const dy = ap ? 0 : -18 * (1 - k);
        return (
          <div key={j} style={{ position: "absolute", left: 1610 - 174 + 6 * age, top: 450 - 46 + 6 * age, width: 348, height: 92, zIndex: 10 - age, opacity: ap ? (ap.opacity as number) : 1, transform: ap ? (ap.transform as string) : `translateY(${dy}px)` }}>
            <div style={{ width: 348, height: 92, boxSizing: "border-box", background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, padding: "12px 16px", fontFamily: FONT, color: C.text, boxShadow: "0 4px 14px rgba(18,60,46,0.12)" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.text2, letterSpacing: 1 }}>C'È CAMPO</div>
              <div style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>{TEXT.noticeCard[0]}</div>
              <div style={{ fontSize: 16, marginTop: 2, whiteSpace: "nowrap" }}>{c.line2}</div>
            </div>
          </div>
        );
      })}
    </>
  );
};

/** Contatore «+N partite» in (1330,345): resta, pop a 1.15 a ogni arrivo, scala di riposo da 1.0 a 1.4. */
export const Counter: React.FC<{ t: number; frame: number; tl: Timeline }> = ({ t, frame, tl }) => {
  const from = tl.T + 4.6;
  const end = tl.rec.fadeAt + 8 / FPS;
  if (t < from || t >= end) return null;
  const landed = tl.montage.landings.filter((x) => t >= x);
  const n = 1 + landed.length;
  const last = landed.length ? landed[landed.length - 1] : from;
  const sp = Math.min(1, springAt(frame, Math.round(from * FPS)));
  const pop = landed.length ? 1 + 0.15 * Math.sin(Math.PI * clamp((t - last) / (6 / FPS))) : 1;
  const rest = 1 + (0.4 * (n - 1)) / 8;
  const o = clamp((t - from) / (6 / FPS)) * clamp((end - t) / (8 / FPS));
  return <div style={{ ...pill, left: 1330, top: 400 - 56 * sp, background: C.lime, color: C.primary, opacity: o, fontSize: 18, lineHeight: "18px", padding: "6px 14px", transform: `translate(-50%,-50%) scale(${rest * pop})` }}>{TEXT.tags.win(n)}</div>;
};

/** Chip della ricorrenza (348x44) in (1610,358): proposta (tratteggiato) da J1c, salvata (lime) da J2, resta fino alla fine del montaggio. */
export const RecurrenceChip: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const r = tl.rec;
  if (t < r.propose) return null;
  const end = r.fadeAt + 8 / FPS;
  if (t >= end) return null;
  const saved = t >= r.save;
  const popK = saved ? clamp((t - r.save) / (8 / FPS)) : 0;
  const ap = appearStyle(t, r.propose);
  const o = (ap.opacity as number) * clamp((end - t) / (8 / FPS));
  return (
    <div style={{ position: "absolute", left: 1610 - 174, top: 358 - 22, width: 348, height: 44, opacity: o, transform: `${ap.transform} scale(${1 + 0.08 * Math.sin(Math.PI * popK)})` }}>
      <div
        style={{
          width: 348,
          height: 44,
          borderRadius: 22,
          boxSizing: "border-box",
          border: saved ? `1.5px solid ${C.primary}` : `1.5px dashed ${C.lime}`,
          background: saved ? C.lime : "#fff",
          color: C.text,
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: 16,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          whiteSpace: "nowrap",
        }}
      >
        {saved ? (
          <span style={{ fontSize: 20, lineHeight: 1, color: C.primary }}>✓</span>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={C.primary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 12a8 8 0 0 1 13.5-5.8L20 8.5" />
            <path d="M20 4v4.5h-4.5" />
            <path d="M20 12a8 8 0 0 1-13.5 5.8L4 15.5" />
            <path d="M4 20v-4.5h4.5" />
          </svg>
        )}
        {TEXT.recurrenceChip}
      </div>
    </div>
  );
};
