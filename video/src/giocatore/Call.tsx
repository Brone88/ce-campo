import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut, ramp, springAt } from "../anim";
import { CALL_TIMER_START, TEXT, Timeline } from "../script-giocatore";
import { Handset, ManagerIcon, ManagerPhoneIcon, Mood } from "../components/Actors";

/** Il gestore dei Tre Pioppi: busto -> telefono che squilla e vibra -> cornetta verde della risposta -> busto (centrato nell'origine). */
export const PhoneMorph: React.FC<{ t: number; frame: number; tl: Timeline; size: number; mood: Mood; prev?: Mood; k?: number; tilt?: number; sparkle?: number }> = ({ t, frame, tl, size, mood, prev, k, tilt, sparkle }) => {
  const s = tl.s3;
  const morphIn = ramp(t, s.morphIn, s.morphIn + 10 / FPS);
  const morphOut = ramp(t, tl.s4.morphOut, tl.s4.morphOut + 10 / FPS);
  const phoneO = Math.min(morphIn, 1 - morphOut);
  const bustO = 1 - morphIn + morphOut;

  // vibrazione: +-5 gradi e +-6 px a 20 Hz, raffiche da 0.8 s
  const vib = s.bursts.some((b) => t >= b && t < b + 0.8) && t < tl.s4.answer;
  const rot = vib ? 5 * Math.sin(2 * Math.PI * 20 * t) : 0;
  const dx = vib ? 6 * Math.cos(2 * Math.PI * 20 * t) : 0;

  const ringing = t >= s.ringFrom && t < tl.s4.answer;
  const arcK = (frame % 12) / 12;
  const answerF = Math.round(tl.s4.answer * FPS);
  const sp = springAt(frame, answerF);
  const answerShow = t >= tl.s4.answer && t < tl.s4.answer + 0.5;
  const answerO = answerShow ? clamp((tl.s4.answer + 0.5 - t) / 0.15) : 0;
  const half = size / 2;

  return (
    <div style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0 }}>
      <div style={{ position: "absolute", left: -half, top: -half, opacity: bustO }}>
        <ManagerIcon size={size} mood={mood} prev={prev} k={k} tilt={tilt} sparkle={sparkle} uid="call" />
      </div>
      {phoneO > 0 && (
        <div style={{ position: "absolute", left: -48, top: -84, opacity: phoneO, transform: `translateX(${dx}px) rotate(${rot}deg) scale(${0.85 + 0.15 * phoneO})` }}>
          <ManagerPhoneIcon />
        </div>
      )}
      {ringing &&
        [-1, 1].map((side) => (
          <svg key={side} width="60" height="120" viewBox="0 0 60 120" style={{ position: "absolute", left: side * 82 - 30, top: -60, opacity: 1 - arcK, transform: `scaleX(${side}) scale(${0.8 + 0.4 * arcK})` }}>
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

/** Pill della chiamata 348x64 centrata in (1610,424), timer da CALL_TIMER_START (si entra a chiamata già iniziata), riaggancio. */
export const CallPill: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const s = tl.s4;
  const inK = easeOut(clamp((t - s.answer) / (10 / FPS)));
  if (inK <= 0) return null;
  const endK = clamp((t - (s.hangup + 12 / FPS)) / (8 / FPS));
  if (endK >= 1) return null;
  const hung = t >= s.hangup;
  const bg = hung ? C.hangup : C.bg;
  const fg = hung ? "#fff" : C.text;
  const timer = mmss(t - s.answered + CALL_TIMER_START);
  return (
    <div
      style={{
        position: "absolute",
        left: 1610 - 174,
        top: 424 - 32 + 16 * (1 - inK),
        width: 348,
        height: 64,
        borderRadius: 32,
        boxSizing: "border-box",
        padding: "0 18px",
        background: bg,
        color: fg,
        fontFamily: FONT,
        fontWeight: 700,
        display: "flex",
        alignItems: "center",
        gap: 10,
        opacity: inK * (1 - endK),
        transform: `scale(${1 - 0.3 * endK})`,
      }}
    >
      <div style={{ width: 36, height: 36, borderRadius: 18, background: hung ? "rgba(255,255,255,0.18)" : C.green, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Handset size={20} color="#fff" rotate={hung ? 135 : 0} />
      </div>
      {hung ? (
        <span style={{ fontSize: 20 }}>{TEXT.call.ended}</span>
      ) : (
        <>
          <span style={{ fontSize: 18, flex: 1 }}>{TEXT.call.pill}</span>
          <span style={{ fontSize: 20, fontVariantNumeric: "tabular-nums" }}>{timer}</span>
        </>
      )}
    </div>
  );
};
