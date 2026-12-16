import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeInOut, easeOut } from "../anim";
import { Ledger, ManagerIcon, PlayerAvatar, SweatDrop, type Mood } from "../components/Actors";
import { TEXT, Timeline, ledgerFlips } from "../script-gestore";

/** Riquadro «Il vecchio modo» (370 x 862 nelle sue coordinate): L'Airone, il registro di carta e i giocatori in fila. Fuori dall'app: nessuna linea, nessun volo. */
const W = 370;
const H = 862;
const SLOT_X = [62, 185, 308];
const QY = 666;

const Pen: React.FC<{ t: number; at: number }> = ({ t, at }) => {
  const k = (t - (at - 0.1)) / 0.9;
  if (k < 0 || k > 1) return null;
  const x = 185 - 10 + 44 * k + 6 * Math.sin(k * 40);
  const y = 476 + 10 + 3 * Math.sin(k * 52);
  return (
    <svg width="60" height="60" viewBox="0 0 60 60" style={{ position: "absolute", left: x - 6, top: y - 52, opacity: Math.min(1, k * 8) * Math.min(1, (1 - k) * 8) }}>
      <g transform="rotate(35 6 54)">
        <rect x="2" y="2" width="9" height="46" rx="3" fill={C.primary} />
        <path d="M2 48 L11 48 L6.5 58 Z" fill="#c9962a" />
      </g>
    </svg>
  );
};

export const LedgerPanel: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const L = tl.ledger;
  const fin = clamp((t - tl.S0.from) / (12 / FPS));
  const fout = clamp((tl.S5.to - t) / (12 / FPS));
  const k = easeInOut(clamp((t - L.shrinkFrom) / (L.shrinkTo - L.shrinkFrom)));
  const sBig = 1.1;
  const scale = sBig + (1 - sBig) * k;
  const left = 960 - (W / 2) * sBig + (60 - (960 - (W / 2) * sBig)) * k;
  const top = 540 - (H / 2) * sBig + (24 - (540 - (H / 2) * sBig)) * k;
  const dim = tl.ledgerOpacity(t);

  // espressione de L'Airone: concentrato sul registro, triste quando la fila cresce, alza gli occhi alla fine
  let mood: Mood = "busy";
  let prev: Mood | undefined;
  let mk = 1;
  let sad = 0;
  if (t >= L.glanceAt) {
    mood = "neutral";
    prev = "sad";
    mk = clamp((t - L.glanceAt) / (6 / FPS));
    sad = 1 - clamp((t - L.glanceAt) / (12 / FPS));
  } else if (t >= L.sadAt) {
    mood = "sad";
    prev = "busy";
    mk = clamp((t - L.sadAt) / (6 / FPS));
    sad = clamp((t - L.sadAt) / (12 / FPS));
  } else if (t < tl.S0.from + 0.7) {
    mood = "neutral";
  }
  const sadStyle: React.CSSProperties = sad > 0 ? { filter: `saturate(${1 - 0.7 * sad})`, opacity: 1 - 0.2 * sad, transform: `translateY(${8 * sad}px)` } : {};
  // lo sguardo verso i telefoni (a destra): testa girata e leggermente alzata, tenuta fino alla fine di S5
  const glance = t >= L.glanceAt ? easeOut(clamp((t - L.glanceAt) / 0.4)) : 0;
  const sweatStart = L.sweatAt;
  const sweatPhase = (t - sweatStart) % 1.2;
  const sweatOn = t >= sweatStart && t < tl.S4d.from && sweatPhase < 0.6;
  const flips = ledgerFlips(tl);

  const waiting = tl.queue.filter((q, i) => i > 0 && t >= q.at).length - (t >= tl.queueCountDrop ? 1 : 0);
  return (
    <div style={{ position: "absolute", left, top, width: W, height: H, transformOrigin: "0 0", transform: `scale(${scale})`, opacity: fin * fout * dim, fontFamily: FONT }}>
      <div style={{ position: "absolute", inset: 0, borderRadius: 40, background: "#f3ecdc", border: `1px solid ${C.line}` }} />
      <div style={{ position: "absolute", left: 0, right: 0, top: 36, textAlign: "center", fontWeight: 700, fontSize: 16, letterSpacing: 1.5, color: C.text2 }}>
        <span style={{ color: C.accent }}>●</span> {TEXT.ledger.eyebrow}
      </div>
      <div style={{ position: "absolute", left: 185 - 75, top: 276 - 75, width: 150, height: 150, ...sadStyle, ...(glance > 0 ? { transform: `translate(${12 * glance}px, ${-10 * glance}px) scale(${1 + 0.12 * glance})` } : {}) }}>
        <ManagerIcon size={150} mood={mood} prev={prev} k={mk} sad={sad} tilt={glance * 22} uid="airone" />
        {sweatOn && (
          <div style={{ position: "absolute", left: 34, top: 26 + (10 * sweatPhase) / 0.6, opacity: 1 - sweatPhase / 0.6 }}>
            <SweatDrop />
          </div>
        )}
      </div>
      <div style={{ position: "absolute", left: 0, right: 0, top: 276 + 75 + 8, textAlign: "center", fontWeight: 700, fontSize: 24, color: C.text }}>{TEXT.ledger.name}</div>
      <div style={{ position: "absolute", left: 185 - 66, top: 476 - 38, width: 132, height: 76, transform: "scale(1.6)", transformOrigin: "50% 50%" }}>
        <Ledger t={t} flips={flips} />
      </div>
      <Pen t={t} at={L.pen1} />
      <Pen t={t} at={L.pen2} />
      {tl.queue.map((q, i) => {
        const to = q.to ?? Infinity;
        const leave = q.leaveAt ?? Infinity;
        const out = Math.min(clamp((to - t) / 0.4), clamp((leave + 0.5 - t) / 0.5));
        const inK = easeOut(clamp((t - q.at) / (8 / FPS)));
        if (inK <= 0 || out <= 0) return null;
        const x = SLOT_X[q.slot];
        const turning = t >= leave ? clamp((t - leave) / 0.5) : 0;
        const dots = i === 0 && t >= L.write1 && t < L.shrinkFrom ? Math.floor((t * 3) % 4) : -1;
        return (
          <div key={i} style={{ position: "absolute", left: x - 60, top: QY - 28 - 66, width: 120, opacity: inK * out, transform: `translateY(${(1 - inK) * 14}px)` }}>
            <div style={{ minHeight: 50, boxSizing: "border-box", padding: "6px 8px", borderRadius: 14, background: "#fff", border: `1px solid ${C.line}`, color: C.text, fontWeight: 700, fontSize: 13, lineHeight: "16px", textAlign: "center" }}>
              {q.text}
              {dots >= 0 && (
                <div style={{ height: 10, display: "flex", justifyContent: "center", gap: 4, marginTop: 2 }}>
                  {[0, 1, 2].map((d) => (
                    <span key={d} style={{ width: 6, height: 6, borderRadius: 3, background: C.text2, opacity: d < dots ? 1 : 0.2 }} />
                  ))}
                </div>
              )}
              
            </div>
            <div style={{ display: "flex", justifyContent: "center", marginTop: 6, transform: `scaleX(${1 - turning})` }}>
              <PlayerAvatar size={56} fill={["#cfd6c4", "#b9c4ae", "#c2cbd0", "#d9d2bf"][i % 4]} />
            </div>
          </div>
        );
      })}
      {waiting > 0 && (
        <div style={{ position: "absolute", left: 0, right: 0, top: 776, textAlign: "center" }}>
          <span style={{ display: "inline-block", padding: "8px 18px", borderRadius: 999, background: "#e4e8dc", border: `1px solid ${C.line}`, color: C.text2, fontWeight: 700, fontSize: 18 }}>{TEXT.ledger.waiting(waiting)}</span>
        </div>
      )}
    </div>
  );
};
