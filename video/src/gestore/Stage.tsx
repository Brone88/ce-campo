import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut, mix, ramp } from "../anim";
import { FLIGHT_S, FlightDef, LINES } from "../script-common";
import { LINE_ORDER, ReqDef, ReqState, TEXT, Timeline } from "../script-gestore";
import { JokerIcon, ManagerIcon, PlayerIcon, type Mood } from "../components/Actors";
import { Nodes } from "../components/Flight";
import { PhoneFrame } from "../components/Phone";
import { MoneyRain, ScenePill } from "../components/Overlays";
import { SpeakingBars } from "../components/SpeakingBars";
import { PhoneScreenGestore } from "./GestoreScreen";

/** Nodi della colonna del Joker (x 528-1392, centro 960): il Joker e i due gestori. L'Airone non è un nodo. */
export const GNODES = {
  joker: { x: 960, y: 330, r: 76 },
  roggia: { x: 760, y: 600, r: 54 },
  pioppi: { x: 1160, y: 600, r: 54 },
} satisfies Nodes;

const PHONE_X = { roggia: 96, pioppi: 1392 };
const PHONE_TOP = 20;
const PHONE_SCALE = 0.9;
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
    <div style={{ position: "absolute", left: 1160 - 111, top: 780 - 26, width: 222, height: 52, opacity: ap.opacity as number, transform: `${ap.transform} scale(${pop})` }}>
      <div style={{ width: 222, height: 52, boxSizing: "border-box", borderRadius: 26, border: saved ? `1.5px solid ${C.primary}` : `1.5px dashed ${C.lime}`, background: saved ? C.lime : "#fff", color: C.text, fontFamily: FONT, fontWeight: 700, fontSize: 15, lineHeight: "18px", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
        {saved && <span style={{ fontSize: 20, lineHeight: 1, color: C.primary }}>✓</span>}
        <span style={{ textAlign: "left" }}>{l1}<br />{l2}</span>
      </div>
    </div>
  );
};

/** Flusso «Richieste dei giocatori» sopra il Joker: due corsie (La Roggia a sinistra, i Tre Pioppi a destra), al massimo tre pillole per corsia. */
const LANE_X = { roggia: GNODES.roggia.x, pioppi: GNODES.pioppi.x };
const PILL_W = 280;
const PILL_H = 40;
const rankY = (r: number) => (r <= 2 ? 196 - 46 * r : 104 - 20 * (r - 2));
const rankO = (r: number) => (r <= 1 ? 1 - 0.2 * r : r <= 2 ? 0.8 - 0.25 * (r - 1) : 0.55 * clamp(3 - r));
const stateOfReq = (r: ReqDef, t: number): ReqState => r.steps.reduce<ReqState>((st, x) => (t >= x.at ? x.state : st), "new");

const Requests: React.FC<{ t: number; tl: Timeline; call: number }> = ({ t, tl, call }) => {
  const reqs = tl.requests;
  const alive = (r: ReqDef) => t >= r.at && (r.leaveAt === undefined || t < r.leaveAt + 0.4);
  const first = reqs[0].at;
  if (t < first) return null;
  return (
    <>
      <div style={{ position: "absolute", left: 960 - 200, width: 400, top: 74, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: 16, color: mix(C.text2, "#b9c4ae", call), opacity: clamp((t - first) / 0.3) }}>{TEXT.requests.title}</div>
      {reqs.map((r, i) => {
        if (!alive(r)) return null;
        // posto: ogni richiesta più recente della stessa corsia spinge le altre su di un posto in 6 frame
        let rank = 0;
        reqs.forEach((o, j) => {
          if (j !== i && o.lane === r.lane && (o.at > r.at || (o.at === r.at && j > i)) && alive(o)) rank += easeOut(clamp((t - o.at) / (6 / FPS)));
        });
        if (rank >= 3) return null;
        const appear = clamp((t - r.at) / (6 / FPS));
        const out = r.leaveAt !== undefined ? clamp((r.leaveAt + 0.4 - t) / 0.4) : 1;
        const x = r.split !== undefined ? 960 + (LANE_X[r.lane] - 960) * easeInOut(clamp((t - r.split) / 0.4)) : LANE_X[r.lane];
        const st = stateOfReq(r, t);
        const autoAt = r.steps.find((x2) => x2.state === "auto")?.at;
        const pop = autoAt !== undefined && t >= autoAt ? 1 + 0.08 * Math.sin(Math.PI * clamp((t - autoAt) / (8 / FPS))) : 1;
        const auto = st === "auto";
        const sign = st === "ask" ? "\u2026" : st === "yes" || auto ? "✓" : st === "no" ? "✕" : "";
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x - PILL_W / 2,
              top: rankY(rank) + (1 - easeOut(appear)) * 12,
              width: PILL_W,
              height: PILL_H,
              boxSizing: "border-box",
              borderRadius: PILL_H / 2,
              background: auto ? C.lime : C.white,
              border: auto ? "none" : st === "ask" ? `1.5px dashed ${C.accent}` : `1px solid ${C.line}`,
              opacity: rankO(rank) * appear * out,
              transform: `scale(${pop})`,
              display: "flex",
              alignItems: "center",
              fontFamily: FONT,
              fontWeight: 700,
              fontSize: 20,
              color: st === "no" ? C.text2 : C.text,
              whiteSpace: "nowrap",
            }}
          >
            <div style={{ marginLeft: 6, width: 28, height: 28, flex: "none" }}>
              <PlayerIcon size={28} />
            </div>
            <span style={{ marginLeft: 10 }}>{r.label}</span>
            <span style={{ marginLeft: "auto", marginRight: 14, minWidth: 22, textAlign: "right", fontSize: 20, lineHeight: 1, color: st === "yes" ? C.green : st === "no" ? C.hangup : st === "ask" ? C.accent : C.primary }}>{sign}</span>
          </div>
        );
      })}
    </>
  );
};

/** Scena a tre colonne: telefono della Roggia, colonna del Joker (con il flusso delle richieste), telefono dei Tre Pioppi. Il registro dell'Airone è solo in S0 (LedgerPanel). */
export const Stage: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const t = frame / FPS;
  const fin = clamp((t - tl.S1b.from) / 0.6);
  const rise = 600 * (1 - easeOut(fin));
  const fout = clamp((tl.S5.to - t) / (12 / FPS));
  const call = ramp(t, tl.S3.from, tl.S3.from + 0.4) * (1 - ramp(t, tl.T4, tl.T4 + 0.4));
  const roggiaO = 1 - 0.55 * call;
  const colBg = mix(C.panel, C.primary, call);
  const joker = GNODES.joker;

  let speaker: "joker" | "gestore" | null = null;
  for (const id of LINE_ORDER) {
    const l = tl.line[id];
    if (t >= l.start && t < l.end) speaker = LINES[id].speaker as "joker" | "gestore";
  }
  const arrivals: { node: keyof typeof GNODES; at: number }[] = [
    ...tl.flights.map((f: FlightDef) => ({ node: f.to as keyof typeof GNODES, at: f.start + FLIGHT_S })),
    ...tl.requests.map((r) => ({ node: "joker" as const, at: r.at + 0.2 })),
    ...tl.pulses.map((p) => ({ node: p.to, at: p.at })),
  ];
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
  const colO = fin * fout;
  const winP = level(tl.winPioppi, t);
  const winR = level(tl.winRoggia, t);
  const winPAt = tl.winPioppi.find((x) => x.n === winP)?.at ?? 0;
  const winRAt = tl.winRoggia.find((x) => x.n === winR)?.at ?? 0;
  const repl = level(tl.repliesRoggia, t);

  return (
    <div style={{ position: "absolute", inset: 0, opacity: fout }}>
      {/* telefoni: La Roggia scende al 45% durante la chiamata */}
      <div style={{ opacity: fin * roggiaO, transform: `translateY(${rise}px)` }}>
        <PhoneFrame left={PHONE_X.roggia} top={PHONE_TOP} scale={PHONE_SCALE}>
          <PhoneScreenGestore t={t} tl={tl} who="roggia" speaker={speaker} scale={452 / 390} />
        </PhoneFrame>
      </div>
      <div style={{ opacity: fin, transform: `translateY(${rise}px)` }}>
        <PhoneFrame left={PHONE_X.pioppi} top={PHONE_TOP} scale={PHONE_SCALE}>
          <PhoneScreenGestore t={t} tl={tl} who="pioppi" speaker={speaker} scale={452 / 390} />
        </PhoneFrame>
      </div>

      <div style={{ opacity: colO }}>
        <div style={{ position: "absolute", left: 528, top: 20, width: 864, height: 882, borderRadius: 40, background: colBg }} />
        <svg width="1920" height="1080" style={{ position: "absolute", left: 0, top: 0 }}>
          {(["roggia", "pioppi"] as const).map((id) => (
            <line key={id} x1={joker.x} y1={joker.y} x2={GNODES[id].x} y2={GNODES[id].y} stroke={mix("#d4dbcb", C.green, call)} strokeWidth="2" strokeDasharray="4 10" opacity={id === "roggia" ? 1 - 0.55 * call : 1} />
          ))}
          {tl.pulses.map((p, i) => {
            if (t < p.from || t > p.at) return null;
            const a = joker;
            const b = GNODES[p.to];
            const d = Math.hypot(b.x - a.x, b.y - a.y);
            const k = easeInOut(clamp((t - p.from) / (p.at - p.from)));
            const x0 = a.x + ((b.x - a.x) / d) * a.r;
            const y0 = a.y + ((b.y - a.y) / d) * a.r;
            const x1 = b.x - ((b.x - a.x) / d) * b.r;
            const y1 = b.y - ((b.y - a.y) / d) * b.r;
            return <circle key={i} cx={x0 + (x1 - x0) * k} cy={y0 + (y1 - y0) * k} r="7" fill={C.accent} />;
          })}
        </svg>
        <Requests t={t} tl={tl} call={call} />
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
        {speaker === "gestore" && <SpeakingBars t={t} cx={GNODES.pioppi.x} cy={GNODES.pioppi.y - GNODES.pioppi.r - 38} />}
        {/* contatori */}
        <div style={{ opacity: 1 - 0.55 * call }}>
          {winR > 0 && lime(TEXT.labels.win(winR), clamp((t - winRAt) / (6 / FPS)), GNODES.roggia.x, 724, 1 + 0.15 * Math.sin(Math.PI * clamp((t - winRAt) / (6 / FPS))))}
        </div>
        {/* non attenuato: resta leggibile anche sul fondo scuro della chiamata */}
        {repl > 0 && <ScenePill t={t} at={tl.repliesRoggia[0].at} until={tl.repliesFade} text={TEXT.labels.replies(repl)} x={GNODES.roggia.x} y={770} />}
        {winP > 0 && lime(TEXT.labels.win(winP), clamp((t - winPAt) / (6 / FPS)), GNODES.pioppi.x, 724, 1 + 0.15 * Math.sin(Math.PI * clamp((t - winPAt) / (6 / FPS))))}
        <Chip t={t} tl={tl} />
        <MoneyRain t={t} from={tl.rain.from} dur={tl.rain.dur} dx={-171} dy={8} />
      </div>
    </div>
  );
};
