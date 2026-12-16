import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut, mix, ramp } from "../anim";
import { FLIGHT_S, LINE_ORDER, LINES, NodeId, S5_AT, Timeline, TEXT, FlightDef, ledgerFlips } from "../script";
import { ChannelBadge, ChannelGlyph, ChipGlyph, JokerIcon, Ledger, ManagerIcon, Mood, PlayerAvatar, PlayerIcon, SweatDrop } from "./Actors";
import { NODE } from "./Flight";
import { CallPill, PhoneMorph } from "./IncomingCall";
import { SpeakingBars } from "./SpeakingBars";
import { Phone } from "./Phone";
import { AskBubble, MirrorCell, NoCallPill, ThursdayGrid } from "./Calendar";
import { Counter, MoneyRain, MsgCard, NoticeDeck, RecurrenceChip, ScenePill } from "./Overlays";
import { RejectedCall, RequestCards, RoggiaTags, WaDelegation } from "./Requests";

const ordered: NodeId[] = ["player", "joker", "mWa", "mCall", "mTg"];
const D = 1 / FPS;

const AVATAR_FILLS = ["#cfd6c4", "#b9c4ae", "#c2cbd0", "#d9d2bf"];
const avatarPos = (i: number) => ({ x: 740 + 68 * (i % 4), y: 652 + 76 * Math.floor(i / 4) });

/** Espressione di un gestore al tempo t, con la dissolvenza dalla precedente (6 frame per il primo sorriso, 4 per i livelli). */
function moodOf(id: NodeId, t: number, tl: Timeline, frame: number): { mood: Mood; prev?: Mood; k: number; sad: number; pop: number; tilt: number; sparkle: number } {
  const T = tl.T;
  const fade = (at: number, fr = 6) => clamp((t - at) / (fr * D));
  const base = { sad: 0, tilt: 0, sparkle: 0 };
  if (id === "mCall") {
    const L = tl.montage.landings;
    const ch: { at: number; lvl: number }[] = [
      { at: tl.montage.ex.notice, lvl: 1 },
      { at: L[1], lvl: 2 },
      { at: L[4], lvl: 3 },
      { at: L[7], lvl: 4 },
      { at: tl.rec.fadeAt, lvl: 1 },
    ];
    let cur = -1;
    for (let i = 0; i < ch.length; i++) if (t >= ch[i].at) cur = i;
    if (cur < 0) return { mood: "neutral", k: 1, pop: 1, ...base };
    const lvl = ch[cur].lvl;
    const prevLvl = cur > 0 ? ch[cur - 1].lvl : 0;
    const k = fade(ch[cur].at, cur === 0 ? 6 : 4);
    const name = (n: number): Mood => (n === 0 ? "neutral" : (`smile${n}` as Mood));
    const pop = cur === 0 ? (k < 1 ? 1 + 0.2 * Math.sin(Math.PI * k) : 1) : k < 1 && lvl > prevLvl ? 1 + 0.12 * Math.sin(Math.PI * k) : 1;
    const rest = lvl === 3 ? 1.03 : lvl === 4 ? 1.06 : 1;
    return { mood: name(lvl), prev: name(prevLvl), k, pop: pop * rest, tilt: lvl === 4 ? -4 : 0, sparkle: lvl === 4 ? 0.7 + 0.3 * Math.sin((2 * Math.PI * (frame % 12)) / 12) : 0, sad: 0 };
  }
  if (id === "mWa") {
    // sereno fino a quando delega: sorride alla conferma (S5g)
    const at = tl.roggiaRec.chip;
    if (t >= at) return { mood: "smile2", prev: "neutral", k: fade(at), pop: 1 + (fade(at) < 1 ? 0.12 * Math.sin(Math.PI * fade(at)) : 0), ...base };
    return { mood: "neutral", k: 1, pop: 1, ...base };
  }
  if (id === "mTg") {
    const sadAt = tl.ledger.sadAt;
    if (t >= sadAt) {
      const k = fade(sadAt);
      return { mood: "sad", prev: "busy", k, sad: clamp((t - sadAt) / (12 * D)), pop: k < 1 ? 1 - 0.06 * Math.sin(Math.PI * k) : 1, tilt: 0, sparkle: 0 };
    }
    if (t >= tl.ledger.show) return { mood: "busy", prev: "neutral", k: fade(tl.ledger.show), pop: 1, ...base };
  }
  return { mood: "neutral", k: 1, pop: 1, ...base };
}

const arcPoint = (p0: { x: number; y: number }, p1: { x: number; y: number }, k: number, peak: number) => {
  const c = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 - 2 * peak };
  return { x: (1 - k) * (1 - k) * p0.x + 2 * (1 - k) * k * c.x + k * k * p1.x, y: (1 - k) * (1 - k) * p0.y + 2 * (1 - k) * k * c.y + k * k * p1.y };
};
const edge = (a: { x: number; y: number; r: number }, b: { x: number; y: number }) => {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: a.x + ((b.x - a.x) / d) * a.r, y: a.y + ((b.y - a.y) / d) * a.r };
};

/** Pillola in volo (data o «✓ Prenotato») lungo un arco: picco `peak`, una scia al 30%. */
const PillFlight: React.FC<{ t: number; start: number; dur: number; from: { x: number; y: number; r: number }; to: { x: number; y: number; r: number }; peak: number; label: string; w: number; dark: boolean; scale?: number; kind?: "ask" | "ok" }> = ({ t, start, dur, from, to, peak, label, w, scale = 1, kind }) => {
  const k0 = (t - start) / dur;
  if (k0 < 0 || k0 > 1) return null;
  const p0 = edge(from, to);
  const p1 = edge(to, from);
  const draw = (k: number, o: number, key: string) => {
    const p = arcPoint(p0, p1, easeInOut(clamp(k)), peak);
    const ok = kind === "ok";
    return (
      <div key={key} style={{ position: "absolute", left: p.x - w / 2, top: p.y - 18, width: w, height: 36, borderRadius: 18, boxSizing: "border-box", background: ok ? "#3a6745" : "#fff", border: ok ? "none" : `1px solid ${C.line}`, color: ok ? "#fff" : "#15352b", fontFamily: FONT, fontWeight: 700, fontSize: 16, display: "flex", alignItems: "center", justifyContent: "center", whiteSpace: "nowrap", opacity: o, transform: `scale(${scale})`, boxShadow: o >= 1 ? "0 4px 14px rgba(18,60,46,0.18)" : "none" }}>
        {label}
      </div>
    );
  };
  return (
    <>
      {kind !== undefined || scale === 1 ? (k0 > 0.08 ? draw(k0 - 0.08, 0.3, "t") : null) : null}
      {draw(k0, 1, "m")}
    </>
  );
};

/** Voli del montaggio. Spiegata (i=0): richiesta avatar->Joker (22 fr) e risposta Joker->avatar; l'avviso a Tre Pioppi e un Flight normale.
 *  Veloci (i>=1): avatar->Joker con la data, Joker->Tre Pioppi con l'avviso, 12 frame per tratto. */
const MontageFlights: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    <PillFlight t={t} start={tl.montage.ex.fly} dur={FLIGHT_S} from={{ ...avatarPos(0), r: 28 }} to={NODE.joker} peak={60} label={`${TEXT.grid.dates[0]}?`} w={116} dark={false} />
    <PillFlight t={t} start={tl.montage.landings[0]} dur={FLIGHT_S} from={NODE.joker} to={{ ...avatarPos(0), r: 28 }} peak={-45} label={TEXT.grid.booked} w={128} dark={false} kind="ok" />
    {tl.montage.landings.map((land, i) => {
      if (i === 0) return null;
      const av = { ...avatarPos(i), r: 28 };
      return (
        <React.Fragment key={i}>
          <PillFlight t={t} start={land - 24 * D} dur={12 * D} from={av} to={NODE.joker} peak={-40} label={`${TEXT.grid.dates[i]}?`} w={116} dark={false} scale={0.85} />
          {(() => {
            const k0 = (t - (land - 12 * D)) / (12 * D);
            if (k0 < 0 || k0 > 1) return null;
            const p0 = edge(NODE.joker, NODE.mCall);
            const p1 = edge(NODE.mCall, NODE.joker);
            const draw = (k: number, o: number, key: string) => {
              const p = arcPoint(p0, p1, easeInOut(clamp(k)), 40);
              return (
                <div key={key} style={{ position: "absolute", left: p.x - 32, top: p.y - 22, width: 64, height: 44, borderRadius: 22, background: C.lime, display: "flex", alignItems: "center", justifyContent: "center", opacity: o, transform: "scale(0.7)" }}>
                  <ChipGlyph kind="notice" />
                </div>
              );
            };
            return (
              <>
                {draw(k0, 1, "m")}
              </>
            );
          })()}
        </React.Fragment>
      );
    })}
  </>
);

/** Telefono + pannello con i nodi (S1b-S5). Il pannello si scurisce in S4 (400 ms). */
export const Stage: React.FC<{ frame: number; tl: Timeline }> = ({ frame, tl }) => {
  const t = frame / FPS;
  const T = tl.T;
  // dissolvenza in/out con scorrimento di 40 px
  const fin = clamp((t - tl.S1b.from) / (12 / FPS));
  const fout = clamp((tl.S5.to - t) / (12 / FPS));
  const o = fin * fout;
  const slide = 40 * (1 - fin) - 40 * (1 - fout);
  const dark = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, T, T + 0.4));
  const panelBg = mix(C.panel, C.primary, dark);
  const nodesO = clamp((t - tl.S2.from) / (10 / FPS));

  // attenuazione di S4: righe mWa/mTg al 35%, giocatore al 60%, libro al 60%; tornano al 100% in 12 frame all'inizio di S5
  const dimK = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, T, T + 12 / FPS));
  // calendario e richieste parallele: telefono e «Tu» al 60% da montageFrom (12 frame) fino alla fine
  const mDim = 0.4 * ramp(t, T + S5_AT.montageFrom, T + S5_AT.montageFrom + 12 * D);
  // prima prenotazione spiegata (S5b): le righe della Roggia e dell'Airone restano ferme e attenuate fino a othersFrom
  const bDim = 0.55 * ramp(t, T + S5_AT.montageFrom, T + S5_AT.montageFrom + 12 * D) * (1 - ramp(t, tl.montage.others, tl.montage.others + 12 * D));
  const dimRow = (1 - 0.65 * dimK) * (1 - bDim);
  const dimPlayer = (1 - 0.4 * dimK) * (1 - mDim);
  const dimLedger = (1 - 0.4 * dimK) * (1 - bDim);

  // chi parla
  let speaker: NodeId | null = null;
  for (const id of LINE_ORDER) {
    const l = tl.line[id];
    if (t >= l.start && t < l.end) speaker = LINES[id].speaker === "joker" ? "joker" : "mCall";
  }

  const arrivals = tl.flights.filter((f: FlightDef) => !f.small).map((f: FlightDef) => ({ node: f.to, at: f.start + 22 / FPS }));

  const typed =
    t >= tl.chat.typeFrom && t < tl.chat.send
      ? TEXT.player.slice(0, Math.floor(((t - tl.chat.typeFrom) * FPS) / (((tl.chat.typeTo - tl.chat.typeFrom) * FPS) / TEXT.player.length)))
      : null;

  const flips = ledgerFlips(tl);
  const rowDim: Record<NodeId, number> = { player: dimPlayer, joker: 1, mWa: dimRow, mCall: 1, mTg: dimRow };
  // etichette: bianche sul pannello scuro (colore chiaro per le righe attenuate, senza opacità: contrasto >= 4.5:1); da tristi #52665d sul pannello chiaro
  const labelColor = (id: NodeId, sad: number) => (sad > 0 ? mix(C.text, "#52665d", sad) : mix(C.text, id === "joker" || id === "mCall" ? "#ffffff" : "#b9c4ae", dark));
  const gestoreBars = { x: 1610, y: 496 };

  return (
    <div style={{ position: "absolute", inset: 0, opacity: o, transform: `translateY(${slide}px)` }}>
      <div style={{ opacity: 1 - mDim }}>
        <Phone t={t} tl={tl} typed={typed} />
      </div>
      <div style={{ position: "absolute", left: 680, top: 50, width: 1144, height: 800, borderRadius: 40, background: panelBg }} />
      <div style={{ opacity: nodesO }}>
        {/* linee tratteggiate: giocatore-Joker e Joker-gestori, dietro i dischi */}
        <svg width="1920" height="1080" style={{ position: "absolute", left: 0, top: 0 }}>
          {(["player", "mWa", "mCall", "mTg"] as NodeId[]).map((id) => (
            <line
              key={id}
              x1={NODE[id === "player" ? "player" : "joker"].x}
              y1={NODE[id === "player" ? "player" : "joker"].y}
              x2={NODE[id === "player" ? "joker" : id].x}
              y2={NODE[id === "player" ? "joker" : id].y}
              stroke={mix("#d4dbcb", C.green, dark)}
              strokeWidth="2"
              strokeDasharray="4 10"
              opacity={rowDim[id]}
            />
          ))}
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
          if (id === "joker") {
            for (const land of tl.montage.landings.slice(1)) { const dt = (t - (land - 12 * D)) * FPS; if (dt >= 0 && dt < 8) pulse = Math.max(pulse, 1 + 0.05 * Math.sin((Math.PI * dt) / 8)); }
            const dt0 = (t - (tl.montage.ex.fly + FLIGHT_S)) * FPS;
            if (dt0 >= 0 && dt0 < 8) pulse = Math.max(pulse, 1 + 0.08 * Math.sin((Math.PI * dt0) / 8));
          }
          const speaking = speaker === id;
          const mood = moodOf(id, t, tl, frame);
          const sadK = mood.sad;
          // stato triste del nodo (e del libro): saturazione 0.3, opacità 0.8, +8 px
          const sadStyle: React.CSSProperties = sadK > 0 ? { filter: `saturate(${1 - 0.7 * sadK})`, opacity: 1 - 0.2 * sadK, transform: `translateY(${8 * sadK}px)` } : {};
          const labelTop = id === "mTg" ? n.y + 110 : n.y + n.r + 12;
          const small = id === "mWa" || id === "mCall" || id === "mTg";
          const inMontage = t >= T + S5_AT.montageFrom && t < T + S5_AT.sad;
          const inCall = t >= tl.parallel.call.ring - 0.6 && t < tl.parallel.call.end;
          const sweatPeriod = inCall ? 0.6 : inMontage ? 1.2 : 2.4;
          const sweatPhase = inCall ? (t - (tl.parallel.call.ring - 0.6)) % 0.6 : inMontage ? (t - (T + S5_AT.montageFrom)) % 1.2 : (t - tl.S4.from) % 2.4;
          const sweatOn = id === "mTg" && ((t >= tl.S4.from && t < T) || inMontage) && sweatPhase < 18 * D && sweatPeriod > 0;
          return (
            <React.Fragment key={id}>
            <div style={{ opacity: rowDim[id] }}>
              <div style={{ position: "absolute", left: n.x - n.r, top: n.y - n.r, width: n.r * 2, height: n.r * 2, transform: `scale(${pulse})`, ...(id === "mTg" ? sadStyle : {}) }}>
                {id === "player" && <PlayerIcon size={n.r * 2} />}
                {id === "joker" && <JokerIcon size={n.r * 2} />}
                {id === "mWa" && (
                  <div style={{ transform: `scale(${mood.pop})` }}>
                    <ManagerIcon size={n.r * 2} mood={mood.mood} prev={mood.prev} k={mood.k} uid="wa" />
                  </div>
                )}
                {id === "mTg" && (
                  <div style={{ transform: `scale(${mood.pop})` }}>
                    <ManagerIcon size={n.r * 2} mood={mood.mood} prev={mood.prev} k={mood.k} sad={sadK} uid="tg" />
                  </div>
                )}
                {id === "mCall" && (
                  <div style={{ position: "absolute", left: n.r, top: n.r, transform: `scale(${mood.pop})` }}>
                    <PhoneMorph t={t} frame={frame} tl={tl} size={n.r * 2} mood={mood.mood} prev={mood.prev} k={mood.k} tilt={mood.tilt} sparkle={mood.sparkle} />
                  </div>
                )}
                {small && <ChannelBadgeAt id={id} ring={panelBg} />}
                {sweatOn && (
                  <div style={{ position: "absolute", left: 34, top: 26 + (10 * sweatPhase) / (18 * D), opacity: 1 - sweatPhase / (18 * D) }}>
                    <SweatDrop />
                  </div>
                )}
              </div>
              {speaking && <div style={{ position: "absolute", left: n.x - n.r - 6, top: n.y - n.r - 6, width: n.r * 2 + 12, height: n.r * 2 + 12, borderRadius: "50%", boxSizing: "border-box", border: `6px solid ${C.lime}` }} />}
              {id === "joker" && dark > 0 && !speaking && <div style={{ position: "absolute", left: n.x - n.r - 3, top: n.y - n.r - 3, width: n.r * 2 + 6, height: n.r * 2 + 6, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.lime}`, opacity: dark }} />}
              {ringK >= 0 && (
                <div style={{ position: "absolute", left: n.x - n.r - 30 * ringK, top: n.y - n.r - 30 * ringK, width: n.r * 2 + 60 * ringK, height: n.r * 2 + 60 * ringK, borderRadius: "50%", boxSizing: "border-box", border: `4px solid ${C.lime}`, opacity: 1 - ringK }} />
              )}
            </div>
            <div style={{ position: "absolute", left: n.x - 150, width: 300, top: labelTop, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: small ? 22 : 26, color: labelColor(id, sadK) }}>
                {TEXT.nodes[id]}
              </div>
            </React.Fragment>
          );
        })}

        {/* libro mastro davanti a mTg */}
        {t >= tl.ledger.show && (
          <div style={{ opacity: dimLedger }}>
            <div style={{ position: "absolute", left: 1330 - 66, top: NODE.mTg.y + 62 - 38, ...appearStyle(t, tl.ledger.show), ...(() => {
              const sk = moodOf("mTg", t, tl, frame).sad;
              const ap = appearStyle(t, tl.ledger.show);
              return sk > 0 ? { filter: `saturate(${1 - 0.7 * sk})`, opacity: ap.opacity as number, transform: `translateY(${8 * sk}px)` } : {};
            })() }}>
              <Ledger t={t} flips={flips} />
            </div>
          </div>
        )}

        {/* card dei messaggi */}
        <div style={{ opacity: dimRow }}>
          <MsgCard t={t} kind="wa" channel="WhatsApp" structure={TEXT.structures.mWa} at={tl.s3.cardWa} glyph={<ChannelGlyph kind="wa" size={22} />} cy={NODE.mWa.y} tapNo={tl.s3.tapNo} until={tl.parallel.roggia[0].at + 2 * D} />
          <MsgCard t={t} kind="tg" channel="Telegram" structure={TEXT.structures.mTg} at={tl.s3.cardTg} glyph={<ChannelGlyph kind="tg" size={22} />} cy={NODE.mTg.y} offAt={T + S5_AT.airUnavail} readAt={tl.s3.read} until={tl.parallel.airone[0].at + 2 * D} />
          <ScenePill t={t} at={tl.s3.registryTag} until={T + S5_AT.montageFrom} text={TEXT.tags.ledger} x={1610} y={NODE.mTg.y + 128} />
        </div>
        <RequestCards t={t} tl={tl} />
        <WaDelegation t={t} tl={tl} />

        {/* chi parla */}
        {speaker === "joker" && <SpeakingBars t={t} cx={1010} cy={640} />}
        {speaker === "mCall" && <SpeakingBars t={t} cx={gestoreBars.x} cy={gestoreBars.y} />}
        <CallPill t={t} tl={tl} />
        <RecurrenceChip t={t} tl={tl} />
        <NoticeDeck t={t} tl={tl} />
        <ThursdayGrid t={t} tl={tl} />
        <MirrorCell t={t} tl={tl} />
        <NoCallPill t={t} tl={tl} />
        <AskBubble t={t} tl={tl} />
        <MoneyRain t={t} from={tl.rain.from} dur={tl.rain.dur} />
        <Counter t={t} frame={frame} tl={tl} />
        <Avatars t={t} tl={tl} />
        <MontageFlights t={t} tl={tl} />
        <RoggiaTags t={t} tl={tl} />
        <RejectedCall t={t} tl={tl} />
        <ScenePill t={t} at={T + S5_AT.waitingLabel} text={TEXT.tags.waiting(tl.parallel.airone.length)} x={1130} y={762} />
        <RoggiaChip t={t} tl={tl} />
      </div>
    </div>
  );
};

/** Chip della ricorrenza della Roggia (stesso chip verde dei Tre Pioppi, su due righe) a sinistra del nodo, fuori dalla card e dal calendario. */
const RoggiaChip: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const at = tl.roggiaRec.chip;
  if (t < at) return null;
  const ap = appearStyle(t, at);
  const [l1, l2] = TEXT.roggiaRec.chipLines;
  return (
    <div style={{ position: "absolute", left: 1023, top: 98, width: 222, height: 52, opacity: ap.opacity as number, transform: ap.transform }}>
      <div style={{ width: 222, height: 52, boxSizing: "border-box", borderRadius: 26, border: `1.5px solid ${C.primary}`, background: C.lime, color: C.text, fontFamily: FONT, fontWeight: 700, fontSize: 15, lineHeight: "18px", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
        <span style={{ fontSize: 20, lineHeight: 1, color: C.primary }}>✓</span>
        <span style={{ textAlign: "left" }}>
          {l1}
          <br />
          {l2}
        </span>
      </div>
    </div>
  );
};

const Avatars: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const L = tl.montage.landings;
  const ex = tl.montage.ex;
  if (t < ex.avatar || t >= tl.S5.to) return null;
  const labelO = clamp((t - ex.avatar) / (6 * D));
  return (
    <>
      <div style={{ position: "absolute", left: 712, top: 604 - 12, textAlign: "left", fontFamily: FONT, fontWeight: 700, fontSize: 18, color: C.text2, opacity: labelO }}>{TEXT.others}</div>
      {L.map((land, i) => {
        const at = i === 0 ? ex.avatar : land - 30 * D;
        if (t < at) return null;
        const k = easeOut(clamp((t - at) / (6 * D)));
        // al 70% solo tra la partenza e l'arrivo della propria prenotazione
        const out0 = i === 0 ? ex.fly : land - 12 * D;
        const out1 = i === 0 ? ex.notice : land;
        const dim = t >= out0 && t < out1 ? 0.3 * clamp((t - out0) / (2 * D)) : 0;
        const done = t >= out1;
        const p = avatarPos(i);
        const bk = easeOut(clamp((t - out1) / (6 * D)));
        return (
          <div key={i} style={{ position: "absolute", left: p.x - 28, top: p.y - 28, width: 56, height: 56, opacity: k * (1 - dim), transform: `scale(${k})` }}>
            <PlayerAvatar size={56} fill={AVATAR_FILLS[i % 4]} />
            {done && (
              <div style={{ position: "absolute", left: 28 + 20 - 11, top: 28 + 20 - 11, width: 22, height: 22, borderRadius: 11, boxSizing: "content-box", marginLeft: -2, marginTop: -2, border: "2px solid #e9edde", background: C.lime, color: C.primary, fontFamily: FONT, fontWeight: 700, fontSize: 14, lineHeight: "22px", textAlign: "center", transform: `scale(${bk})` }}>✓</div>
            )}
          </div>
        );
      })}
    </>
  );
};

const ChannelBadgeAt: React.FC<{ id: NodeId; ring: string }> = ({ id, ring }) => {
  const n = NODE[id];
  const kind = id === "mWa" ? "wa" : id === "mTg" ? "tg" : "call";
  return (
    <div style={{ position: "absolute", left: n.r, top: n.r }}>
      <ChannelBadge kind={kind} ring={ring} />
    </div>
  );
};

export { easeOut };
