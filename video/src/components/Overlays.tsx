import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut, springAt } from "../anim";
import { S5_AT, TEXT, Timeline } from "../script";

/** Card del messaggio di verifica (mWa, mTg): 348 px, centrata in verticale sulla riga. Non imita l'interfaccia delle app.
 *  Per le richieste parallele di S5: `when` (riga «Quando»), `count` (bollino numerato), `behind` (bordi dei messaggi sotto), `until` (sostituita dalla successiva). */
export const MsgCard: React.FC<{
  t: number;
  kind: "wa" | "tg";
  channel: string;
  structure: string;
  at: number;
  glyph: React.ReactNode;
  cy: number;
  /** Tocco su un bottone (WhatsApp). */
  tapNo?: number;
  tapWhich?: "yes" | "no";
  /** Istante in cui la card si spegne senza risposta (Telegram). */
  offAt?: number;
  /** Istante in cui la card viene sostituita (dissolvenza di 5 frame). */
  until?: number;
  when?: string;
  count?: number;
  behind?: number;
  /** «Letto» al posto del puntino «non letto». */
  readAt?: number;
}> = ({ t, channel, structure, at, glyph, cy, tapNo, tapWhich = "no", offAt, until, when, count, behind = 0, readAt }) => {
  const c = TEXT.check;
  const D = 1 / FPS;
  const pressed = tapNo !== undefined ? clamp((t - tapNo) / (4 * D)) : 0;
  const off = offAt !== undefined ? clamp((t - offAt) / (8 * D)) : 0;
  const answered = pressed > 0 ? clamp((t - tapNo!) / (4 * D)) : 0;
  const read = readAt !== undefined ? clamp((t - readAt) / (4 * D)) : 0;
  const cardO = 1 - 0.15 * answered - 0.6 * off;
  const dotOn = (1 - Math.max(answered > 0 ? 1 : 0, count ? 0 : off)) * (1 - read);
  const pulse = 1 + 0.3 * (0.5 - 0.5 * Math.cos(2 * Math.PI * (((t * FPS) % 36) / 36)));
  const tapK = tapNo !== undefined ? clamp((t - tapNo) / (8 * D)) : 0;
  const press = tapNo === undefined || t < tapNo ? 1 : t < tapNo + 3 * D ? 1 - 0.04 * ((t - tapNo) / (3 * D)) : 0.96 + 0.04 * clamp((t - tapNo - 3 * D) / (3 * D));
  const btn: React.CSSProperties = { width: 152, height: 40, borderRadius: 20, boxSizing: "border-box", border: `1.5px solid ${C.primary}`, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 16, color: C.primary, position: "relative" };
  const pressedBtn: React.CSSProperties = { background: pressed > 0 ? C.primary : "transparent", color: pressed > 0 ? "#fff" : C.primary, transform: `scale(${press})` };
  const ripple = tapK > 0 && tapK < 1 && <div style={{ position: "absolute", left: "50%", top: "50%", width: 56, height: 56, marginLeft: -28, marginTop: -28, borderRadius: 28, background: C.primary, opacity: 0.25 * (1 - tapK), transform: `scale(${easeOut(tapK)})` }} />;
  if (t < at) return null;
  const gone = until !== undefined ? clamp((until - t) / (5 * D)) : 1;
  if (gone <= 0) return null;
  const yesFirst = tapWhich === "yes";
  return (
    <div style={{ position: "absolute", left: 1436, top: cy, width: 348, transform: "translateY(-50%)", opacity: gone }}>
      <div style={{ ...appearStyle(t, at), position: "relative" }}>
        <div>
          {[2, 1].filter((i) => behind >= i).map((i) => (
            <div key={i} style={{ position: "absolute", inset: 0, transform: `translate(${5 * i}px,${5 * i}px)`, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, opacity: 0.85 }} />
          ))}
          <div style={{ position: "relative", opacity: cardO, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, padding: 16, boxSizing: "border-box", fontFamily: FONT, color: C.text }}>
            <div style={{ height: 28, display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ width: 22, height: 22 }}>{glyph}</div>
              <span style={{ fontSize: 16, fontWeight: 700, color: C.text2 }}>{channel}</span>
              <span style={{ fontSize: 14, color: C.text2 }}>{c.head}</span>
            </div>
            <div style={{ marginTop: 10, fontSize: 15, lineHeight: 1.35 }}>
              <div>{c.line1(structure)}</div>
              <div>{c.line2}</div>
              <div>{when ? c.when(when) : c.line3}</div>
              <div>{c.line4}</div>
            </div>
            <div style={{ marginTop: 14, display: "flex", gap: 12 }}>
              <div style={{ ...btn, ...(yesFirst ? pressedBtn : { opacity: 1 - 0.65 * pressed }) }}>
                {c.yes}
                {yesFirst && ripple}
              </div>
              <div style={{ ...btn, ...(yesFirst ? { opacity: 1 - 0.65 * pressed } : pressedBtn) }}>
                {c.no}
                {!yesFirst && ripple}
              </div>
            </div>
          </div>
          {dotOn > 0 && count === undefined && <div style={{ position: "absolute", right: -5, top: -5, width: 14, height: 14, borderRadius: 7, background: C.lime, border: "2px solid #fff", boxSizing: "content-box", marginRight: -2, marginTop: -2, opacity: dotOn, transform: `scale(${pulse})` }} />}
          {count !== undefined && answered === 0 && <div style={{ position: "absolute", right: -9, top: -9, width: 26, height: 26, borderRadius: 13, background: C.lime, border: "2px solid #fff", boxSizing: "content-box", color: C.primary, fontWeight: 700, fontSize: 16, lineHeight: "26px", textAlign: "center", fontFamily: FONT }}>{count}</div>}
          {read > 0 && off < 1 && (
            <div style={{ position: "absolute", right: -8, top: -16, height: 28, padding: "0 10px 0 8px", borderRadius: 14, boxSizing: "border-box", background: C.primary, color: "#fff", fontFamily: FONT, fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", gap: 6, opacity: read * (1 - off), transform: `scale(${0.9 + 0.1 * read})` }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              {TEXT.tags.read}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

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

/** Avviso al vincitore (348x92, centro (1610,450)): da smile a montageFrom; poi si restringe nella casella «questo gio» del calendario. */
export const NoticeDeck: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const first = tl.T + S5_AT.notice;
  const m = tl.montage.from;
  if (t < first || t >= m + 10 / FPS) return null;
  const k = easeInOut(clamp((t - m) / (10 / FPS)));
  const ap = appearStyle(t, first);
  // verso il centro della casella 0 (1490, 417), 108x54
  const dx = (1490 - 1610) * k;
  const dy = (417 - 450) * k;
  return (
    <div style={{ position: "absolute", left: 1610 - 174, top: 450 - 46, width: 348, height: 92, opacity: (ap.opacity as number) * (1 - k), transform: `translate(${dx}px,${dy}px) ${t < m ? (ap.transform as string) : ""} scale(${1 - (1 - 108 / 348) * k}, ${1 - (1 - 54 / 92) * k})` }}>
      <div style={{ width: 348, height: 92, boxSizing: "border-box", background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, padding: "12px 16px", fontFamily: FONT, color: C.text, boxShadow: "0 4px 14px rgba(18,60,46,0.12)" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: C.text2, letterSpacing: 1 }}>C'È CAMPO</div>
        <div style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>{TEXT.noticeCard[0]}</div>
        <div style={{ fontSize: 16, marginTop: 2, whiteSpace: "nowrap" }}>{TEXT.noticeCard[1]}</div>
      </div>
    </div>
  );
};

/** Contatore «+N partite» sotto «Tre Pioppi» in (1330,586): resta, pop a 1.15 a ogni arrivo, scala di riposo da 1.0 a 1.4. */
export const Counter: React.FC<{ t: number; frame: number; tl: Timeline }> = ({ t, frame, tl }) => {
  const from = tl.T + S5_AT.plusFrom;
  const end = tl.S5.to;
  if (t < from || t >= end) return null;
  const landed = tl.montage.counts.filter((x) => t >= x);
  const n = 1 + landed.length;
  const last = landed.length ? landed[landed.length - 1] : from;
  const sp = Math.min(1, springAt(frame, Math.round(from * FPS)));
  const pop = landed.length ? 1 + 0.15 * Math.sin(Math.PI * clamp((t - last) / (6 / FPS))) : 1;
  const rest = 1 + (0.25 * (n - 1)) / 8;
  const o = clamp((t - from) / (6 / FPS)) * clamp((end - t) / (8 / FPS));
  return <div style={{ ...pill, left: 1330, top: 586 + 24 * (1 - sp), background: C.lime, color: C.primary, opacity: o, fontSize: 18, lineHeight: "18px", padding: "6px 14px", transform: `translate(-50%,-50%) scale(${rest * pop})` }}>{TEXT.tags.win(n)}</div>;
};

/** Chip della ricorrenza (348x44) in (1610,358): proposta (tratteggiato) da J1c, salvata (lime) da J2, resta fino alla fine del montaggio. */
export const RecurrenceChip: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const r = tl.rec;
  if (t < r.propose) return null;
  const popM = clamp((t - tl.montage.from) / (8 / FPS));
  const saved = t >= r.save;
  const popK = saved && t < tl.montage.from ? clamp((t - r.save) / (8 / FPS)) : 0;
  const ap = appearStyle(t, r.propose);
  const o = ap.opacity as number;
  return (
    <div style={{ position: "absolute", left: 1610 - 174, top: 358 - 22, width: 348, height: 44, opacity: o, transform: `${ap.transform} scale(${1 + 0.08 * Math.sin(Math.PI * Math.max(popK, popM) * (t >= tl.montage.from ? 1 : 1))})` }}>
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
