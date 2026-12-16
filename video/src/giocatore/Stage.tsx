import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeInOut, easeOut, mix, ramp } from "../anim";
import { FlightDef } from "../script-common";

type NodeId = "player" | "joker" | "mWa" | "mCall" | "mTg";
import { LINE_ORDER, S5_AT, TEXT, Timeline } from "../script-giocatore";
import { LINES } from "../script-common";
import { ChannelBadge, JokerIcon, ManagerIcon, PlayerIcon } from "../components/Actors";
import { NODE } from "../components/Flight";
import { SpeakingBars } from "../components/SpeakingBars";
import { PhoneFrame } from "../components/Phone";
import { ScenePill } from "../components/Overlays";
import { CallPill, PhoneMorph } from "./Call";
import { PhoneScreen, SCREEN_W } from "../app-ui/PhoneScreen";
import { ChannelsScreen } from "../app-ui/ChannelsScreen";
import { WaChat } from "./WaChat";

const ordered: NodeId[] = ["player", "joker", "mWa", "mCall", "mTg"];
const managers: NodeId[] = ["mWa", "mCall", "mTg"];
/** Le pill di stato stanno a destra del disco del gestore (centro x). */
const PILL_X = 1560;

/** Telefono + pannello con i nodi (S1b-S5). Il pannello si scurisce in S4 (400 ms). */
export const Stage: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const t = frame / FPS;
  const T = tl.T;
  // dissolvenza in/out con scorrimento di 40 px
  const fin = clamp((t - tl.S1b.from) / (12 / FPS));
  const fout = clamp((tl.stageTo - t) / (12 / FPS));
  const slide = 40 * (1 - fin) - 40 * (1 - fout);
  const dark = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, T, T + 0.4));
  const panelBg = mix(C.panel, C.primary, dark);
  const nodesO = clamp((t - tl.S2.from) / (10 / FPS));
  const mgrO = clamp((t - tl.s3.nodes) / (10 / FPS));

  // attenuazione di S4: righe della Roggia e dell'Airone al 35%, giocatore al 60%; tornano al 100% in 12 frame all'inizio di S5
  const dimK = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, T, T + 12 / FPS));
  const rowDim: Record<NodeId, number> = { player: 1 - 0.4 * dimK, joker: 1, mWa: 1 - 0.65 * dimK, mCall: 1, mTg: 1 - 0.65 * dimK };

  // chi parla
  let speaker: NodeId | null = null;
  for (const id of LINE_ORDER) {
    const l = tl.line[id];
    if (t >= l.start && t < l.end) speaker = LINES[id].speaker === "joker" ? "joker" : "mCall";
  }
  const arrivals = tl.flights.map((f: FlightDef) => ({ node: f.to, at: f.start + 22 / FPS }));

  const typed =
    t >= tl.chat.typeFrom && t < tl.chat.send
      ? TEXT.player.slice(0, Math.floor(((t - tl.chat.typeFrom) * FPS) / (((tl.chat.typeTo - tl.chat.typeFrom) * FPS) / TEXT.player.length)))
      : null;

  // etichette: bianche sul pannello scuro (colore chiaro per le righe attenuate, senza opacità: contrasto >= 4.5:1)
  const labelColor = (id: NodeId) => mix(C.text, id === "joker" || id === "mCall" ? "#ffffff" : "#b9c4ae", dark);
  const gestoreBars = { x: 1610, y: 496 };

  return (
    <div style={{ position: "absolute", inset: 0, opacity: fin * fout, transform: `translateY(${slide}px)` }}>
      <PhoneFrame>
        {/* app (chat) -> Canali (S5w) -> chat WhatsApp: tre strati, i due nuovi montati solo quando servono */}
        <div style={{ position: "absolute", inset: 0, opacity: 1 - clamp((t - tl.wa.channelsIn) / tl.wa.fade) }}>
          <PhoneScreen t={t} tl={tl} typed={typed} />
        </div>
        {t >= tl.wa.channelsIn - tl.wa.mountLead && t < tl.wa.toChat + tl.wa.channelsTail && (
          <div style={{ position: "absolute", inset: 0, opacity: clamp((t - tl.wa.channelsIn) / tl.wa.fade), transform: `translateX(${-SCREEN_W * easeInOut(clamp((t - tl.wa.toChat) / tl.wa.fade))}px)` }}>
            <ChannelsScreen t={t} tl={tl} />
          </div>
        )}
        {t >= tl.wa.toChat - tl.wa.mountLead && (
          <div style={{ position: "absolute", inset: 0, transform: `translateX(${SCREEN_W * (1 - easeInOut(clamp((t - tl.wa.toChat) / tl.wa.fade)))}px)` }}>
            <WaChat t={t} tl={tl} />
          </div>
        )}
      </PhoneFrame>
      <div style={{ position: "absolute", left: 680, top: 50, width: 1144, height: 800, borderRadius: 40, background: panelBg }} />
      <div style={{ opacity: nodesO }}>
        {/* linee tratteggiate: giocatore-Joker e Joker-gestori, dietro i dischi */}
        <svg width="1920" height="1080" style={{ position: "absolute", left: 0, top: 0 }}>
          {(["player", ...managers] as NodeId[]).map((id) => (
            <line
              key={id}
              x1={NODE[id === "player" ? "player" : "joker"].x}
              y1={NODE[id === "player" ? "player" : "joker"].y}
              x2={NODE[id === "player" ? "joker" : id].x}
              y2={NODE[id === "player" ? "joker" : id].y}
              stroke={mix("#d4dbcb", C.green, dark)}
              strokeWidth="2"
              strokeDasharray="4 10"
              opacity={rowDim[id] * (id === "player" ? 1 : mgrO)}
            />
          ))}
        </svg>
        {ordered.map((id) => {
          const n = NODE[id];
          const isMgr = managers.includes(id);
          const vis = isMgr ? mgrO : 1;
          if (vis <= 0) return null;
          let pulse = 1;
          let ringK = -1;
          for (const a of arrivals.filter((x) => x.node === id)) {
            const dt = (t - a.at) * FPS;
            if (dt >= 0 && dt < 8) pulse = 1 + 0.08 * Math.sin((Math.PI * dt) / 8);
            if (dt >= 0 && dt < 12) ringK = dt / 12;
          }
          const speaking = speaker === id;
          const labelTop = n.y + n.r + (id === "mCall" ? 24 : 12); // sotto il telefono del gestore (84 px sopra il centro, 84 sotto)
          return (
            <React.Fragment key={id}>
              <div style={{ opacity: rowDim[id] * vis }}>
                <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2, transform: `scale(${pulse})` }}>
                  {id === "player" && <PlayerIcon size={n.r * 2} />}
                  {id === "joker" && <JokerIcon size={n.r * 2} />}
                  {(id === "mWa" || id === "mTg") && <ManagerIcon size={n.r * 2} uid={id} />}
                  {id === "mCall" && (
                    <div style={{ position: "absolute", left: n.r, top: n.r }}>
                      <PhoneMorph t={t} frame={frame} tl={tl} size={n.r * 2} mood="neutral" />
                    </div>
                  )}
                  {id === "player" && t >= tl.wa.badge && (
                    // in alto a sinistra del disco: i voli arrivano da destra e non passano sul badge
                    <div style={{ position: "absolute", left: n.r - 106, top: n.r, opacity: easeOut(clamp((t - tl.wa.badge) / (8 / FPS))), transform: `scale(${0.6 + 0.4 * easeOut(clamp((t - tl.wa.badge) / (8 / FPS)))})`, transformOrigin: `53px -53px` }}>
                      <ChannelBadge kind="wa" ring={panelBg} />
                    </div>
                  )}
                  {isMgr && (
                    <div style={{ position: "absolute", left: n.r, top: n.r }}>
                      <ChannelBadge kind={id === "mWa" ? "wa" : id === "mTg" ? "tg" : "call"} ring={panelBg} />
                    </div>
                  )}
                </div>
                {speaking && <div style={{ position: "absolute", left: n.x - n.r - 6, top: n.y - n.r - 6, width: n.r * 2 + 12, height: n.r * 2 + 12, borderRadius: "50%", boxSizing: "border-box", border: `6px solid ${C.lime}` }} />}
                {id === "joker" && dark > 0 && !speaking && <div style={{ position: "absolute", left: n.x - n.r - 3, top: n.y - n.r - 3, width: n.r * 2 + 6, height: n.r * 2 + 6, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.lime}`, opacity: dark }} />}
                {ringK >= 0 && (
                  <div style={{ position: "absolute", left: n.x - n.r - 30 * ringK, top: n.y - n.r - 30 * ringK, width: n.r * 2 + 60 * ringK, height: n.r * 2 + 60 * ringK, borderRadius: "50%", boxSizing: "border-box", border: `4px solid ${C.lime}`, opacity: 1 - ringK }} />
                )}
              </div>
              <div style={{ position: "absolute", left: n.x - 150, width: 300, top: labelTop, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: isMgr ? 22 : 26, color: labelColor(id), opacity: vis }}>
                {TEXT.nodes[id]}
              </div>
            </React.Fragment>
          );
        })}

        {/* stati di scena: «Richiesta ricevuta» alla Roggia e all'Airone, poi «Occupato» (Roggia); quella dell'Airone sfuma a ricerca chiusa */}
        <div style={{ opacity: 1 - 0.65 * dimK }}>
          <ScenePill t={t} at={tl.s3.arrive} until={tl.s3.tapNo} text={TEXT.pills.received} x={PILL_X} y={NODE.mWa.y} />
          <ScenePill t={t} at={tl.s3.tapNo} until={tl.W} text={TEXT.pills.busy} x={PILL_X} y={NODE.mWa.y} />
          <ScenePill t={t} at={tl.s3.arrive} until={T + S5_AT.checkOut} text={TEXT.pills.received} x={PILL_X} y={NODE.mTg.y} />
        </div>

        {/* chi parla */}
        {speaker === "joker" && <SpeakingBars t={t} cx={1010} cy={640} />}
        {speaker === "mCall" && <SpeakingBars t={t} cx={gestoreBars.x} cy={gestoreBars.y} />}
        <CallPill t={t} tl={tl} />
      </div>
    </div>
  );
};
