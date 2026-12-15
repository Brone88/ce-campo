import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, mix, ramp } from "../anim";
import { LINE_ORDER, LINES, NodeId, Timeline, TEXT } from "../script";
import { JokerIcon, PlayerIcon } from "./Actors";
import { NODE } from "./Flight";
import { ManagerNode, CallPill } from "./IncomingCall";
import { SpeakingBars } from "./SpeakingBars";
import { Phone } from "./Phone";
import { Chat } from "./Chat";
import { FlightDef } from "../script";

const ordered: NodeId[] = ["player", "joker", "gestore"];

/** Telefono + pannello con i tre nodi (S2-S5). Il pannello si scurisce in S4 (400 ms). */
export const Stage: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const t = frame / FPS;
  // dissolvenza in/out con scorrimento di 40 px
  const fin = clamp((t - tl.S2.from) / (12 / FPS));
  const fout = clamp((tl.S5.to - t) / (12 / FPS));
  const o = fin * fout;
  const slide = 40 * (1 - fin) - 40 * (1 - fout);
  const dark = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, tl.S5.from, tl.S5.from + 0.4));
  const panelBg = mix(C.panel, C.primary, dark);

  // chi parla
  let speaker: NodeId | null = null;
  for (const id of LINE_ORDER) {
    const l = tl.line[id];
    if (t >= l.start && t < l.end) speaker = LINES[id].speaker === "joker" ? "joker" : "gestore";
  }
  const inVoice = t >= tl.line.M0.start && t < tl.s4.hangup;

  // arrivi dei voli (impulso del nodo e anello lime)
  const arrivals = tl.flights.map((f: FlightDef) => ({ node: f.to, at: f.start + 22 / FPS }));

  const typed =
    t >= tl.chat.typeFrom && t < tl.chat.send
      ? TEXT.player.slice(0, Math.floor(((t - tl.chat.typeFrom) * FPS) / 1.5))
      : null;

  return (
    <div style={{ position: "absolute", inset: 0, opacity: o, transform: `translateY(${slide}px)` }}>
      <Phone chat={<Chat t={t} tl={tl} />} typed={typed} caret={Math.floor(t * 2.5) % 2 === 0} />
      <div style={{ position: "absolute", left: 680, top: 50, width: 1144, height: 800, borderRadius: 40, background: panelBg }} />
      {/* linea tratteggiata tra i nodi */}
      <svg width="1920" height="1080" style={{ position: "absolute", left: 0, top: 0 }}>
        <line x1={NODE.player.x} y1="400" x2={NODE.gestore.x} y2="400" stroke={mix("#b9c4ae", C.green, dark)} strokeWidth="2" strokeDasharray="4 10" />
      </svg>
      {ordered.map((id) => {
        const n = NODE[id];
        const arr = arrivals.filter((a) => a.node === id);
        let pulse = 1;
        let ringK = -1;
        for (const a of arr) {
          const dt = (t - a.at) * FPS;
          if (dt >= 0 && dt < 8) pulse = 1 + 0.08 * Math.sin((Math.PI * dt) / 8);
          if (dt >= 0 && dt < 12) ringK = dt / 12;
        }
        const speaking = speaker === id;
        const dim = inVoice && id !== "player" && !speaking ? 0.6 : inVoice && id === "player" ? 0.6 : 1;
        return (
          <React.Fragment key={id}>
            {dim < 1 && <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2, borderRadius: "50%", background: panelBg }} />}
            {id === "joker" && dark > 0 && <div style={{ position: "absolute", left: n.x - n.r - 3, top: n.y - n.r - 3, width: n.r * 2 + 6, height: n.r * 2 + 6, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.lime}`, opacity: dark * dim }} />}
            <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2, opacity: dim, transform: `scale(${pulse})` }}>
              {id === "player" && <PlayerIcon size={n.r * 2} />}
              {id === "joker" && <JokerIcon size={n.r * 2} />}
            </div>
            {id === "gestore" && (
              <div style={{ opacity: dim }}>
                <ManagerNode t={t} frame={frame} tl={tl} />
              </div>
            )}
            {speaking && <div style={{ position: "absolute", left: n.x - n.r - 6, top: n.y - n.r - 6, width: n.r * 2 + 12, height: n.r * 2 + 12, borderRadius: "50%", boxSizing: "border-box", border: `6px solid ${C.lime}` }} />}
            {ringK >= 0 && (
              <div style={{ position: "absolute", left: n.x - n.r - 30 * ringK, top: n.y - n.r - 30 * ringK, width: n.r * 2 + 60 * ringK, height: n.r * 2 + 60 * ringK, borderRadius: "50%", boxSizing: "border-box", border: `4px solid ${C.lime}`, opacity: 1 - ringK }} />
            )}
            <div style={{ position: "absolute", left: n.x - 150, width: 300, top: n.y + n.r + 12, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: 28, color: dim < 1 ? mix(C.primary, "#ffffff", 0.75) : mix(C.text, "#ffffff", dark) }}>
              {TEXT.nodes[id]}
            </div>
            {speaking && <SpeakingBars t={t} cx={n.x} cy={700} />}
          </React.Fragment>
        );
      })}
      <CallPill t={t} tl={tl} />
    </div>
  );
};
