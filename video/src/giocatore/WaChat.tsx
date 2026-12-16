// Chat in stile WhatsApp (S5w): stili in linea, coordinate dello schermo 452x952, solo il glifo del canale (nessun marchio).
import React, { useLayoutEffect, useRef, useState } from "react";
import { staticFile, useDelayRender } from "remotion";
import { FONT, WA } from "../theme";
import { FPS, appearStyle, clamp, easeInOut, easeOut } from "../anim";
import { DOTS_S } from "../script-common";
import { TEXT, Timeline } from "../script-giocatore";
import { ChannelGlyph } from "../components/Actors";
import { StatusBar } from "../app-ui/Home";
import { SCREEN_H, SCREEN_W } from "../app-ui/PhoneScreen";

const HEAD_H = 116;
const FIELD_Y = 868;
const AREA_H = FIELD_Y - HEAD_H;

interface Item {
  id: string;
  at: number;
  node: React.ReactNode;
}

const Bubble: React.FC<{ from: "in" | "out"; lines: readonly string[]; time: string; boldFirst?: boolean }> = ({ from, lines, time, boldFirst }) => (
  <div style={{ display: "flex", justifyContent: from === "out" ? "flex-end" : "flex-start", padding: "0 14px" }}>
    <div
      style={{
        maxWidth: 348,
        boxSizing: "border-box",
        padding: "9px 12px 7px",
        borderRadius: 14,
        [from === "out" ? "borderTopRightRadius" : "borderTopLeftRadius"]: 4,
        background: from === "out" ? WA.outBubble : WA.inBubble,
        boxShadow: "0 1px 1px rgba(0,0,0,0.08)",
        color: WA.text,
        fontFamily: FONT,
        fontSize: 17,
        lineHeight: 1.32,
      }}
    >
      {lines.map((l, i) => (
        <div key={i} style={{ whiteSpace: "pre-wrap", fontWeight: boldFirst && i === 0 ? 700 : 400, marginTop: i > 0 ? 4 : 0 }}>
          {l}
        </div>
      ))}
      <div style={{ textAlign: "right", fontSize: 12, lineHeight: "14px", color: WA.meta, marginTop: 2 }}>
        {time}
        {from === "out" && <span style={{ color: WA.tick, marginLeft: 4 }}>✓✓</span>}
      </div>
    </div>
  </div>
);

const Day: React.FC<{ text: string }> = ({ text }) => (
  <div style={{ display: "flex", justifyContent: "center" }}>
    <span style={{ padding: "4px 12px", borderRadius: 10, background: WA.chip, color: WA.meta, fontFamily: FONT, fontWeight: 700, fontSize: 13 }}>{text}</span>
  </div>
);

export const WaChat: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const w = TEXT.wa;
  const a = tl.wa;
  const items: Item[] = [
    { id: "d0", at: -1, node: <Day text={w.days.before} /> },
    { id: "linked", at: -1, node: <Bubble from="in" lines={[w.linked.text]} time={w.linked.time} /> },
    { id: "d1", at: a.send, node: <Day text={w.days.today} /> },
    { id: "ask", at: a.send, node: <Bubble from="out" lines={[w.ask.text]} time={w.ask.time} /> },
    { id: "recap", at: a.recap, node: <Bubble from="in" lines={w.recap.lines} time={w.recap.time} /> },
    { id: "yes", at: a.yesSend, node: <Bubble from="out" lines={[w.yes.text]} time={w.yes.time} /> },
    { id: "verifying", at: a.verifying, node: <Bubble from="in" lines={[w.verifying.text]} time={w.verifying.time} /> },
    { id: "booked", at: a.booked, node: <Bubble from="in" lines={w.booked.lines} time={w.booked.time} boldFirst /> },
  ];
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const [pos, setPos] = useState<{ top: number; bottom: number }[] | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("wa layout"));
  useLayoutEffect(() => {
    setPos(refs.current.map((el) => ({ top: el!.offsetTop, bottom: el!.offsetTop + el!.offsetHeight })));
    continueRender(handle);
  }, [continueRender, handle]);

  // scorrimento: al comparire di un elemento si porta il fondo dentro l'area, allineando il bordo alto a un elemento (nessuna bolla tagliata)
  let scroll = 0;
  if (pos) {
    const target = (i: number) => {
      const need = Math.max(0, pos[i].bottom + 12 - AREA_H);
      if (need <= 0) return 0;
      for (let j = 0; j < items.length; j++) if (pos[j].top - 8 >= need) return pos[j].top - 8;
      return need;
    };
    const way = items.map((it, i) => ({ at: it.at - 2 / FPS, val: target(i) })).filter((x) => x.at > 0);
    scroll = 0;
    let prev = 0;
    for (const wp of way) {
      if (t >= wp.at) {
        const kk = easeInOut(clamp((t - wp.at) / (14 / FPS)));
        scroll = prev + (wp.val - prev) * kk;
      }
      prev = wp.val;
    }
  }

  // «sta scrivendo…» nell'intestazione e campo di scrittura
  const writing = (t >= a.send + a.typingLag && t < a.recap) || (t >= a.yesSend + a.typingLag && t < a.verifying);
  const typing = (from: number, to: number, text: string) => text.slice(0, Math.floor(clamp((t - from) / (to - from)) * text.length));
  const field =
    t >= a.typeFrom && t < a.send ? typing(a.typeFrom, a.typeTo, w.ask.text) : t >= a.yesFrom && t < a.yesSend ? typing(a.yesFrom, a.yesTo, w.yes.text) : "";
  const sendPress = [a.send, a.yesSend].reduce((acc, x) => (t >= x && t < x + 6 / FPS ? 1 - 0.1 * Math.sin((Math.PI * (t - x)) / (6 / FPS)) : acc), 1);
  const cursor = Math.floor(t * 2) % 2 === 0;
  return (
    <div style={{ position: "absolute", inset: 0, background: WA.wall, fontFamily: FONT, overflow: "hidden" }}>
      {/* intestazione */}
      <div style={{ position: "absolute", left: 0, top: 0, width: SCREEN_W, height: HEAD_H, background: WA.header }} />
      <StatusBar clock={w.clock} color="#ffffff" />
      <svg width="12" height="20" viewBox="0 0 12 20" style={{ position: "absolute", left: 16, top: 66 }}>
        <path d="M10 2 L2 10 L10 18" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <img src={staticFile("icon-512.png")} alt="" style={{ position: "absolute", left: 44, top: 58, width: 44, height: 44, borderRadius: 22 }} />
      <div style={{ position: "absolute", left: 100, top: 56, color: "#ffffff", fontWeight: 700, fontSize: 19, lineHeight: "24px" }}>{w.title}</div>
      <div style={{ position: "absolute", left: 100, top: 82, color: WA.headerSub, fontSize: 14, lineHeight: "18px" }}>{writing ? w.typing : w.sub}</div>
      <div style={{ position: "absolute", left: 396 - 22, top: 56, width: 44, height: 44, borderRadius: 22, background: "#ffffff", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <ChannelGlyph kind="wa" size={32} />
      </div>
      {/* conversazione */}
      <div style={{ position: "absolute", left: 0, top: HEAD_H, width: SCREEN_W, height: AREA_H, overflow: "hidden" }}>
        <div style={{ position: "relative", transform: `translateY(${-scroll}px)`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((it, i) => (
            <div key={it.id} ref={(el) => { refs.current[i] = el; }} style={it.at < 0 ? undefined : appearStyle(t, it.at)}>
              {it.node}
            </div>
          ))}
        </div>
      </div>
      {/* campo di scrittura */}
      <div style={{ position: "absolute", left: 12, top: 884, width: 364, height: 52, borderRadius: 26, background: WA.field, boxSizing: "border-box", padding: "0 20px", display: "flex", alignItems: "center", fontSize: 17 }}>
        {field ? (
          <span style={{ color: WA.text, whiteSpace: "nowrap" }}>
            {field}
            <span style={{ display: "inline-block", width: 2, height: 22, marginLeft: 1, verticalAlign: "middle", background: cursor ? WA.send : "transparent" }} />
          </span>
        ) : (
          <span style={{ color: WA.hint }}>{w.placeholder}</span>
        )}
      </div>
      <div style={{ position: "absolute", left: 388, top: 884, width: 52, height: 52, borderRadius: 26, background: WA.send, display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${sendPress})` }}>
        <svg width="22" height="22" viewBox="0 0 24 24">
          <path d="M3 3 L22 12 L3 21 L6 12 Z" fill="#ffffff" />
        </svg>
      </div>
    </div>
  );
};
