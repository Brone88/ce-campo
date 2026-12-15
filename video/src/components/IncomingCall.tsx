import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut, ramp, springAt } from "../anim";
import { Timeline, TEXT } from "../script";
import { Handset, ManagerIcon, ManagerPhoneIcon } from "./Actors";
import { NODE } from "./Flight";

/** Il gestore: busto -> telefono che squilla e vibra -> cornetta verde della risposta -> busto. */
export const ManagerNode: React.FC<{ t: number; frame: number; tl: Timeline }> = ({ t, frame, tl }) => {
  const s = tl.s4;
  const n = NODE.gestore;
  const morphIn = ramp(t, s.morphIn, s.morphIn + 10 / FPS);
  const morphOut = ramp(t, s.morphOut, s.morphOut + 10 / FPS);
  const phoneO = Math.min(morphIn, 1 - morphOut);
  const bustO = 1 - morphIn + morphOut;

  // vibrazione: +-5 gradi e +-6 px a 20 Hz, raffiche da 0.8 s on / 0.4 s off, due volte
  const ph = t - s.ringFrom;
  const vib = ph >= 0 && ((ph < 0.8) || (ph >= 1.2 && ph < 2.0));
  const osc = Math.sin(2 * Math.PI * 20 * t);
  const rot = vib ? 5 * osc : 0;
  const dx = vib ? 6 * Math.cos(2 * Math.PI * 20 * t) : 0;

  // archi lime ai lati ogni 12 frame
  const ringing = t >= s.ringFrom && t < s.ringTo;
  const arcK = ((frame % 12) / 12);
  const answerF = Math.round(s.answer * FPS);
  const sp = springAt(frame, answerF);
  const answerShow = t >= s.answer && t < s.answer + 0.5;
  const answerO = answerShow ? clamp((s.answer + 0.5 - t) / 0.15) : 0;

  return (
    <div style={{ position: "absolute", left: n.x, top: n.y, width: 0, height: 0 }}>
      <div style={{ position: "absolute", left: -100, top: -100, opacity: bustO }}>
        <ManagerIcon size={200} />
      </div>
      {phoneO > 0 && (
        <div style={{ position: "absolute", left: -48, top: -84, opacity: phoneO, transform: `translateX(${dx}px) rotate(${rot}deg) scale(${0.85 + 0.15 * phoneO})` }}>
          <ManagerPhoneIcon />
        </div>
      )}
      {ringing &&
        [-1, 1].map((side) => (
          <svg key={side} width="60" height="120" viewBox="0 0 60 120" style={{ position: "absolute", left: side * 100 - 30, top: -60, opacity: 1 - arcK, transform: `scaleX(${side}) scale(${0.8 + 0.4 * arcK})` }}>
            <path d="M10 30 Q35 60 10 90" stroke={C.lime} strokeWidth="6" fill="none" strokeLinecap="round" />
            <path d="M28 14 Q65 60 28 106" stroke={C.lime} strokeWidth="6" fill="none" strokeLinecap="round" opacity="0.6" />
          </svg>
        ))}
      {answerO > 0 && (
        <div style={{ position: "absolute", left: -36, top: -36, width: 72, height: 72, borderRadius: 36, background: C.green, display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${sp})`, opacity: answerO }}>
          <Handset size={40} color="#fff" rotate={135 * (1 - sp)} />
        </div>
      )}
    </div>
  );
};

const mmss = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** Pill della chiamata 360x72 centrata in (1644,610), timer da 00:00, riaggancio. */
export const CallPill: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const s = tl.s4;
  const inK = easeOut(clamp((t - s.answer) / (10 / FPS)));
  if (inK <= 0) return null;
  const endK = clamp((t - (s.hangup + 12 / FPS)) / (8 / FPS));
  if (endK >= 1) return null;
  const hung = t >= s.hangup;
  const bg = hung ? C.hangup : C.bg;
  const fg = hung ? "#fff" : C.text;
  const timer = mmss(t - s.answered);
  return (
    <div
      style={{
        position: "absolute",
        left: 1604 - 180,
        top: 610 - 36 + 16 * (1 - inK),
        width: 360,
        height: 72,
        borderRadius: 36,
        boxSizing: "border-box",
        padding: "0 20px",
        background: bg,
        color: fg,
        fontFamily: FONT,
        fontWeight: 700,
        display: "flex",
        alignItems: "center",
        gap: 12,
        opacity: inK * (1 - endK),
        transform: `scale(${1 - 0.3 * endK})`,
      }}
    >
      <div style={{ width: 40, height: 40, borderRadius: 20, background: hung ? "rgba(255,255,255,0.18)" : C.green, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Handset size={22} color="#fff" rotate={hung ? 135 : 0} />
      </div>
      {hung ? (
        <span style={{ fontSize: 22 }}>{TEXT.call.ended}</span>
      ) : (
        <>
          <span style={{ fontSize: 20, flex: 1 }}>{TEXT.call.pill}</span>
          <span style={{ fontSize: 22, fontVariantNumeric: "tabular-nums" }}>{timer}</span>
        </>
      )}
    </div>
  );
};
