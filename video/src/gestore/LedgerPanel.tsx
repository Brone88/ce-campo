import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { Handset, Ledger, ManagerIcon, PlayerAvatar, SweatDrop, type Mood } from "../components/Actors";
import { TEXT, Timeline, ledgerFlips } from "../script-gestore";

/** Scena «Il vecchio modo» a tutto schermo (solo in S0): telefono, L'Airone che arriva di corsa, registro di carta, giocatori in fila. Fuori dall'app. */
const SLOT_X = [1010, 1210, 1410, 1610];
const AV = 84;
const AVY = 560;
const FILLS = ["#cfd6c4", "#b9c4ae", "#c2cbd0", "#d9d2bf"];
const AIRONE = { x: 500, y: 330, size: 220 };
const LEDGER = { x: 500, y: 640 };

const Pen: React.FC<{ t: number; at: number }> = ({ t, at }) => {
  const k = (t - (at - 0.1)) / 0.9;
  if (k < 0 || k > 1) return null;
  const x = LEDGER.x + 40 + 70 * k + 8 * Math.sin(k * 40);
  const y = LEDGER.y + 18 + 4 * Math.sin(k * 52);
  return (
    <svg width="60" height="60" viewBox="0 0 60 60" style={{ position: "absolute", left: x - 6, top: y - 52, opacity: Math.min(1, k * 8) * Math.min(1, (1 - k) * 8), transform: "scale(1.6)", transformOrigin: "6px 52px" }}>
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
  const fout = clamp((tl.S0.to - t) / (tl.S0.to - L.fadeFrom));
  const flips = ledgerFlips(tl);

  // arrivo de L'Airone: dissolvenza e scala con rimbalzo, un po' di tremolio e fiatone
  const ak = clamp((t - L.arriveFrom) / (L.arriveTo - L.arriveFrom));
  const here = t >= L.arriveFrom;
  const settle = clamp((t - L.arriveTo) / 0.6);
  const aScale = 0.55 + 0.45 * easeOut(ak) + 0.1 * Math.sin(Math.PI * ak) + 0.03 * Math.sin(settle * Math.PI * 3) * (1 - settle);
  const shake = (ak < 1 ? 1 - ak * 0.5 : 0.5 * (1 - settle)) * 7 * Math.sin(t * 38);
  const pant = t >= L.arriveTo && t < L.pantAt + 1.6 ? 0.025 * Math.sin((t - L.arriveTo) * 16) : 0;

  let mood: Mood = "busy";
  let prev: Mood | undefined;
  let mk = 1;
  let sad = 0;
  if (t >= L.sadAt) {
    prev = "busy";
    mood = "sad";
    mk = clamp((t - L.sadAt) / (6 / FPS));
    sad = clamp((t - L.sadAt) / (12 / FPS));
  } else if (t < L.openAt) {
    mood = "neutral";
  } else if (t < L.openAt + 0.2) {
    prev = "neutral";
    mk = clamp((t - L.openAt) / 0.2);
  }
  const sadStyle: React.CSSProperties = sad > 0 ? { filter: `saturate(${1 - 0.7 * sad})`, opacity: 1 - 0.2 * sad, transform: `translateY(${8 * sad}px)` } : {};
  const sweatPhase = (t - L.sweatAt) % 1.2;
  const sweatOn = t >= L.sweatAt && sweatPhase < 0.6;

  // registro: chiuso sulla scrivania finché non lo apre
  const openK = easeOut(clamp((t - L.openAt) / 0.3));
  const ringing = t >= L.ringAt && t < L.ringEnd;
  // conta solo chi si vede già (il fumetto entra in 8 frame), esce 0.5 s dopo l'inizio della svolta
  const here_q = tl.queue.filter((q) => t >= q.at + 3 / FPS && t < (q.leaveAt ?? Infinity) + 0.5);
  const present = here_q.length;
  const pillX = present ? here_q.reduce((a, q) => a + SLOT_X[q.slot], 0) / present : SLOT_X[0];

  return (
    <div style={{ position: "absolute", inset: 0, opacity: fin * fout, fontFamily: FONT }}>
      <div style={{ position: "absolute", left: 60, top: 24, width: 1800, height: 862, borderRadius: 40, background: "#f3ecdc", border: `1px solid ${C.line}`, boxSizing: "border-box" }} />
      <div style={{ position: "absolute", left: 0, right: 0, top: 60, textAlign: "center", fontWeight: 700, fontSize: 22, letterSpacing: 1.5, color: C.text2 }}>
        <span style={{ color: C.accent }}>●</span> {TEXT.ledger.eyebrow}
      </div>

      {here && (
        <>
          <div style={{ position: "absolute", left: AIRONE.x - AIRONE.size / 2, top: AIRONE.y - AIRONE.size / 2, width: AIRONE.size, height: AIRONE.size, opacity: clamp(ak * 2.5), transform: `translateX(${shake}px) scale(${(aScale + pant).toFixed(4)})`, transformOrigin: "50% 100%" }}>
            <div style={{ width: AIRONE.size, height: AIRONE.size, ...sadStyle }}>
              <ManagerIcon size={AIRONE.size} mood={mood} prev={prev} k={mk} sad={sad} uid="airone" />
              {sweatOn && (
                <div style={{ position: "absolute", left: 50, top: 38 + (14 * sweatPhase) / 0.6, opacity: 1 - sweatPhase / 0.6, transform: "scale(1.5)", transformOrigin: "0 0" }}>
                  <SweatDrop />
                </div>
              )}
            </div>
          </div>
          <div style={{ position: "absolute", left: AIRONE.x - 200, width: 400, top: 456, textAlign: "center", fontWeight: 700, fontSize: 32, color: C.text, opacity: clamp((t - L.arriveTo + 0.2) / 0.3) }}>{TEXT.ledger.name}</div>
        </>
      )}

      <div style={{ position: "absolute", left: LEDGER.x - 66, top: LEDGER.y - 38, width: 132, height: 76, transform: "scale(2.6)", transformOrigin: "50% 50%" }}>
        {t < L.openAt ? (
          <div style={{ position: "absolute", left: 33, top: 0, width: 66, height: 76, borderRadius: 6, background: "#776138", boxShadow: "inset 5px 0 0 #5a4a2a" }}>
            <div style={{ position: "absolute", left: 16, top: 22, width: 36, height: 26, borderRadius: 3, background: "#e6d9b4" }} />
          </div>
        ) : (
          <div style={{ transform: `scaleX(${0.5 + 0.5 * openK})` }}>
            <Ledger t={t} flips={flips} />
          </div>
        )}
      </div>
      <Pen t={t} at={L.pen1} />
      <Pen t={t} at={L.pen2} />

      {tl.queue.map((q, i) => {
        const leave = q.leaveAt ?? Infinity;
        const out = clamp((leave + 0.5 - t) / 0.5);
        const inK = easeOut(clamp((t - (q.phone ? L.ringAt : q.at)) / (8 / FPS)));
        const bubbleK = easeOut(clamp((t - q.at) / (8 / FPS)));
        if (inK <= 0 || out <= 0) return null;
        const x = SLOT_X[q.slot];
        const turning = t >= leave ? clamp((t - leave) / 0.5) : 0;
        const dots = q.phone && t >= L.write1 ? Math.floor((t * 3) % 4) : -1;
        const shakeP = q.phone && ringing ? 10 * Math.sin(t * 60) : 0;
        return (
          <React.Fragment key={i}>
            {bubbleK > 0 && (
              <div style={{ position: "absolute", left: x - 88, top: 400, width: 176, opacity: bubbleK * out, transform: `translateY(${(1 - bubbleK) * 14}px)` }}>
                <div style={{ minHeight: 66, boxSizing: "border-box", padding: "10px 12px", borderRadius: 18, background: "#fff", border: `1px solid ${C.line}`, color: C.text, fontWeight: 700, fontSize: 18, lineHeight: "22px", textAlign: "center", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                  {q.text}
                  {dots >= 0 && (
                    <div style={{ height: 10, display: "flex", justifyContent: "center", gap: 5, marginTop: 4 }}>
                      {[0, 1, 2].map((d) => (
                        <span key={d} style={{ width: 8, height: 8, borderRadius: 4, background: C.text2, opacity: d < dots ? 1 : 0.2 }} />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div style={{ position: "absolute", left: x - AV / 2, top: AVY - AV / 2, width: AV, height: AV, opacity: q.phone ? 1 : inK * out, transform: `scaleX(${1 - turning})` }}>
              {q.phone ? (
                <div style={{ width: AV, height: AV, borderRadius: "50%", background: C.primary, display: "flex", alignItems: "center", justifyContent: "center", transform: `rotate(${shakeP}deg)` }}>
                  <Handset size={46} color={C.white} />
                </div>
              ) : (
                <PlayerAvatar size={AV} fill={FILLS[i % 4]} />
              )}
            </div>
          </React.Fragment>
        );
      })}
      {t >= L.ringAt && t < L.askAt && (
        <div style={{ position: "absolute", left: SLOT_X[0] - AV / 2 - 14, top: AVY - AV / 2 - 14, width: AV + 28, height: AV + 28, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.primary}`, opacity: 0.5 * (1 - ((t - L.ringAt) % 0.5) / 0.5), transform: `scale(${1 + 0.3 * (((t - L.ringAt) % 0.5) / 0.5)})` }} />
      )}
      {t >= L.openAt && present > 0 && (
        <div style={{ position: "absolute", left: pillX - 250, width: 500, top: 640, textAlign: "center" }}>
          <span style={{ display: "inline-block", padding: "10px 24px", borderRadius: 999, background: "#e4e8dc", border: `1px solid ${C.line}`, color: C.text2, fontWeight: 700, fontSize: 22 }}>{TEXT.ledger.waiting(present)}</span>
        </div>
      )}
    </div>
  );
};
