import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeOut, mix, ramp } from "../anim";
import { FlightDef, LINES } from "../script-common";
import { LINE_ORDER, TEXT, Timeline } from "../script-gestore";
import { JokerIcon, ManagerIcon, PlayerIcon, type Mood } from "../components/Actors";
import { Nodes } from "../components/Flight";
import { PhoneFrame } from "../components/Phone";
import { MoneyRain, ScenePill } from "../components/Overlays";
import { SpeakingBars } from "../components/SpeakingBars";
import { PhoneScreenGestore } from "./GestoreScreen";

/** Nodi della colonna del Joker (x 892-1402): il Joker, i due gestori e il giocatore. L'Airone non è un nodo. */
export const GNODES = {
  joker: { x: 1147, y: 290, r: 70 },
  roggia: { x: 1000, y: 560, r: 50 },
  pioppi: { x: 1294, y: 560, r: 50 },
  guest: { x: 1147, y: 150, r: 28 },
} satisfies Nodes;

const PHONE_X = { roggia: 470, pioppi: 1402 };
const PHONE_SCALE = 0.88;
const level = (list: { at: number; n: number }[], t: number) => list.reduce((n, x) => (t >= x.at ? x.n : n), 0);
const MOODS: Mood[] = ["neutral", "smile1", "smile2", "smile3", "smile4"];

const lime = (text: string, o: number, x: number, y: number, k = 1): React.ReactNode => (
  <div style={{ position: "absolute", left: x, top: y, transform: `translate(-50%,-50%) scale(${k})`, opacity: o, fontFamily: FONT, fontWeight: 700, fontSize: 18, padding: "6px 14px", borderRadius: 999, background: C.lime, color: C.primary, whiteSpace: "nowrap" }}>{text}</div>
);

const Chip: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  if (t < tl.chipAt.dashed) return null;
  const saved = t >= tl.chipAt.full;
  const ap = appearStyle(t, tl.chipAt.dashed);
  const pop = saved ? 1 + 0.08 * Math.sin(Math.PI * clamp((t - tl.chipAt.full) / (8 / FPS))) : 1;
  const [l1, l2] = TEXT.chip.dashed;
  return (
    <div style={{ position: "absolute", left: 1280 - 111, top: 738 - 26, width: 222, height: 52, opacity: ap.opacity as number, transform: `${ap.transform} scale(${pop})` }}>
      <div style={{ width: 222, height: 52, boxSizing: "border-box", borderRadius: 26, border: saved ? `1.5px solid ${C.primary}` : `1.5px dashed ${C.lime}`, background: saved ? C.lime : "#fff", color: C.text, fontFamily: FONT, fontWeight: 700, fontSize: 15, lineHeight: "18px", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
        {saved && <span style={{ fontSize: 20, lineHeight: 1, color: C.primary }}>✓</span>}
        <span style={{ textAlign: "left" }}>{l1}<br />{l2}</span>
      </div>
    </div>
  );
};

const Guest: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    {tl.guests.map((gst, i) => {
      if (t < gst.at - 0.05 || t >= gst.to + 0.2) return null;
      const o = clamp((t - gst.at) / (6 / FPS)) * clamp((gst.to + 0.2 - t) / (6 / FPS));
      const n = GNODES.guest;
      return (
        <div key={i} style={{ opacity: o }}>
          <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2 }}>
            <PlayerIcon size={n.r * 2} />
          </div>
          <div style={{ position: "absolute", left: n.x - n.r - 14 - 240, width: 240, textAlign: "right", top: n.y - 12, fontFamily: FONT, fontWeight: 700, fontSize: 20, color: C.text2 }}>{gst.label}</div>
          {gst.bubble && (
            <div style={{ position: "absolute", left: n.x + n.r + 14, top: n.y - 20, padding: "8px 14px", borderRadius: 18, background: "#fff", border: `1px solid ${C.line}`, fontFamily: FONT, fontWeight: 700, fontSize: 15, color: C.text, width: 190, boxSizing: "border-box" }}>{gst.bubble}</div>
          )}
        </div>
      );
    })}
  </>
);

/** Scena a tre colonne: (il riquadro del registro è a parte), telefono della Roggia, colonna del Joker, telefono dei Tre Pioppi. */
export const Stage: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const t = frame / FPS;
  const fin = clamp((t - tl.S1b.from) / 0.6);
  const rise = 600 * (1 - easeOut(fin));
  const fout = clamp((tl.S5.to - t) / (12 / FPS));
  const call = ramp(t, tl.S3.from, tl.S3.from + 0.4) * (1 - ramp(t, tl.T4, tl.T4 + 0.4));
  // S4e: telefoni e colonna del Joker al 60%
  const e60 = 1 - 0.4 * ramp(t, tl.S4e.from, tl.S4e.from + 0.4) * (1 - ramp(t, tl.S5.from, tl.S5.from + 0.4));
  const roggiaO = (1 - 0.55 * call) * e60;
  const colBg = mix(C.panel, C.primary, call);
  const joker = GNODES.joker;

  let speaker: "joker" | "gestore" | null = null;
  for (const id of LINE_ORDER) {
    const l = tl.line[id];
    if (t >= l.start && t < l.end) speaker = LINES[id].speaker;
  }
  const arrivals = tl.flights.map((f: FlightDef) => ({ node: f.to, at: f.start + 22 / FPS }));
  const pulseOf = (id: keyof typeof GNODES) => {
    let pulse = 1;
    for (const a of arrivals.filter((x) => x.node === id)) {
      const dt = (t - a.at) * FPS;
      if (dt >= 0 && dt < 8) pulse = 1 + 0.08 * Math.sin((Math.PI * dt) / 8);
    }
    return pulse;
  };
  const lvl = level(tl.smile.pioppi, t);
  const lvlAt = tl.smile.pioppi.find((x) => x.n === lvl)?.at ?? 0;
  const pMood = MOODS[lvl];
  const pPrev = MOODS[Math.max(0, lvl - 1)];
  const pK = clamp((t - lvlAt) / (4 / FPS));
  const rSmile = t >= tl.smile.roggia;
  const rK = clamp((t - tl.smile.roggia) / (6 / FPS));
  const labelColor = (isJoker: boolean) => mix(C.text, isJoker ? "#ffffff" : "#b9c4ae", call);
  const mgr = (id: "roggia" | "pioppi") => GNODES[id];
  const colO = fin * fout * e60;
  const winP = level(tl.winPioppi, t);
  const winR = level(tl.winRoggia, t);
  const winPAt = tl.winPioppi.find((x) => x.n === winP)?.at ?? 0;
  const winRAt = tl.winRoggia.find((x) => x.n === winR)?.at ?? 0;
  const repl = level(tl.repliesRoggia, t);

  return (
    <div style={{ position: "absolute", inset: 0, opacity: fout }}>
      {/* telefoni: La Roggia scende al 45% durante la chiamata, entrambi al 60% in S4e */}
      <div style={{ opacity: fin * roggiaO, transform: `translateY(${rise}px)` }}>
        <PhoneFrame left={PHONE_X.roggia} top={24} scale={PHONE_SCALE}>
          <PhoneScreenGestore t={t} tl={tl} who="roggia" speaker={speaker} scale={452 / 390} />
        </PhoneFrame>
      </div>
      <div style={{ opacity: fin * e60, transform: `translateY(${rise}px)` }}>
        <PhoneFrame left={PHONE_X.pioppi} top={24} scale={PHONE_SCALE}>
          <PhoneScreenGestore t={t} tl={tl} who="pioppi" speaker={speaker} scale={452 / 390} />
        </PhoneFrame>
      </div>

      <div style={{ opacity: colO }}>
        <div style={{ position: "absolute", left: 892, top: 24, width: 510, height: 862, borderRadius: 40, background: colBg }} />
        <svg width="1920" height="1080" style={{ position: "absolute", left: 0, top: 0 }}>
          {(["roggia", "pioppi"] as const).map((id) => (
            <line key={id} x1={joker.x} y1={joker.y} x2={GNODES[id].x} y2={GNODES[id].y} stroke={mix("#d4dbcb", C.green, call)} strokeWidth="2" strokeDasharray="4 10" opacity={id === "roggia" ? 1 - 0.55 * call : 1} />
          ))}
        </svg>
        <Guest t={t} tl={tl} />
        {/* il Joker */}
        <div style={{ position: "absolute", left: joker.x - joker.r, top: joker.y - joker.r, width: joker.r * 2, height: joker.r * 2, transform: `scale(${pulseOf("joker")})` }}>
          <JokerIcon size={joker.r * 2} />
        </div>
        {speaker === "joker" && <div style={{ position: "absolute", left: joker.x - joker.r - 6, top: joker.y - joker.r - 6, width: joker.r * 2 + 12, height: joker.r * 2 + 12, borderRadius: "50%", boxSizing: "border-box", border: `6px solid ${C.lime}` }} />}
        {call > 0 && speaker !== "joker" && <div style={{ position: "absolute", left: joker.x - joker.r - 3, top: joker.y - joker.r - 3, width: joker.r * 2 + 6, height: joker.r * 2 + 6, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.lime}`, opacity: call }} />}
        <div style={{ position: "absolute", left: joker.x - 150, width: 300, top: joker.y + joker.r + 12, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: 24, color: labelColor(true) }}>{TEXT.nodes.joker}</div>
        {speaker === "joker" && <SpeakingBars t={t} cx={joker.x} cy={joker.y + joker.r + 70} />}
        {/* La Roggia */}
        {(["roggia", "pioppi"] as const).map((id) => {
          const n = mgr(id);
          const speaking = id === "pioppi" && speaker === "gestore";
          return (
            <React.Fragment key={id}>
              <div style={{ opacity: id === "roggia" ? 1 - 0.55 * call : 1 }}>
                <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2, transform: `scale(${pulseOf(id)})` }}>
                  {id === "roggia" ? (
                    <ManagerIcon size={n.r * 2} mood={rSmile ? "smile2" : "neutral"} prev="neutral" k={rSmile ? rK : 1} uid="roggia" />
                  ) : (
                    <ManagerIcon size={n.r * 2} mood={pMood} prev={pPrev} k={pK} uid="pioppi" />
                  )}
                </div>
                {speaking && <div style={{ position: "absolute", left: n.x - n.r - 6, top: n.y - n.r - 6, width: n.r * 2 + 12, height: n.r * 2 + 12, borderRadius: "50%", boxSizing: "border-box", border: `6px solid ${C.lime}` }} />}
                <div style={{ position: "absolute", left: n.x - 100, width: 200, top: n.y + n.r + 10, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: 22, color: labelColor(id === "pioppi") }}>{TEXT.nodes[id === "roggia" ? "mWa" : "mCall"]}</div>
              </div>
            </React.Fragment>
          );
        })}
        {speaker === "gestore" && <SpeakingBars t={t} cx={GNODES.pioppi.x} cy={GNODES.pioppi.y - 78} />}
        {/* contatori */}
        <div style={{ opacity: 1 - 0.55 * call }}>
          {winR > 0 && lime(TEXT.labels.win(winR), clamp((t - winRAt) / (6 / FPS)), GNODES.roggia.x, 670, 1 + 0.15 * Math.sin(Math.PI * clamp((t - winRAt) / (6 / FPS))))}
        </div>
        {/* non attenuato: resta leggibile anche sul fondo scuro della chiamata */}
        {repl > 0 && <ScenePill t={t} at={tl.repliesRoggia[0].at} until={tl.repliesFade} text={TEXT.labels.replies(repl)} x={GNODES.roggia.x} y={712} />}
        {winP > 0 && lime(TEXT.labels.win(winP), clamp((t - winPAt) / (6 / FPS)), GNODES.pioppi.x, 670, 1 + 0.15 * Math.sin(Math.PI * clamp((t - winPAt) / (6 / FPS))))}
        <Chip t={t} tl={tl} />
        <MoneyRain t={t} from={tl.rain.from} dur={tl.rain.dur} dx={-37} dy={-40} />
      </div>
    </div>
  );
};
