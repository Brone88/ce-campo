import React, { useLayoutEffect, useRef, useState } from "react";
import { useDelayRender } from "remotion";
import { Timeline, TEXT } from "../script";
import { FPS, appearStyle, easeInOut, clamp } from "../anim";
import { Bubble, TypingDots } from "./ChatBubble";
import { BAR_H, ConfirmCard, ResultCard, SummaryCard, barOpen } from "./Cards";

interface Item {
  id: string;
  at: number;
  dots?: boolean;
  node: (t: number) => React.ReactNode;
}

const AREA_H = 792;
const PAD = 20;
const RES = 4; // indice della card risultato

export const Chat: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const c = tl.chat;
  const items: Item[] = [
    { id: "player", at: c.send, node: () => <Bubble side="player">{TEXT.player}</Bubble> },
    { id: "j1", at: c.joker1, dots: true, node: () => <Bubble side="joker">{TEXT.joker1}</Bubble> },
    { id: "sum", at: c.summary, node: (tt) => <SummaryCard t={tt} tapT={c.tap} /> },
    { id: "j2", at: c.joker2, dots: true, node: () => <Bubble side="joker">{TEXT.joker2}</Bubble> },
    { id: "res", at: c.result, node: (tt) => <ResultCard t={tt} tCheck={c.pillCheck} tBooked={c.pillBooked} full={pos === null} /> },
    { id: "j3", at: c.joker3, dots: true, node: () => <Bubble side="joker">{TEXT.joker3}</Bubble> },
    { id: "j4", at: c.joker4, dots: true, node: () => <Bubble side="joker">{TEXT.joker4}</Bubble> },
    { id: "conf", at: c.confirm, node: () => <ConfirmCard /> },
  ];
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const [pos, setPos] = useState<{ top: number; bottom: number }[] | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("chat layout"));
  useLayoutEffect(() => {
    setPos(refs.current.map((el) => ({ top: el!.offsetTop, bottom: el!.offsetTop + el!.offsetHeight })));
    continueRender(handle);
  }, [continueRender, handle]);

  // scorrimento: 14 frame ease-in-out a partire da 2 frame prima del nuovo elemento; chat ancorata in basso
  let scroll = 0;
  if (pos) {
    // posizioni misurate con la card risultato aperta: dopo di essa si sottrae lo spazio non ancora/non piu occupato
    const shrink = BAR_H * (1 - barOpen(t, c.pillCheck, c.pillBooked));
    const target = (i: number) => pos[i].bottom - (i >= RES ? shrink : 0) + PAD - AREA_H;
    const startOf = (i: number) => items[i].at - (items[i].dots ? 14 / FPS : 0) - 2 / FPS;
    scroll = target(0);
    for (let i = 1; i < items.length; i++) {
      const k = easeInOut(clamp((t - startOf(i)) / (14 / FPS)));
      if (t >= startOf(i)) scroll = target(i - 1) + (target(i) - target(i - 1)) * k;
    }
  }

  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: 0, padding: PAD, display: "flex", flexDirection: "column", gap: 14, transform: `translateY(${-scroll}px)` }}>
      {items.map((it, i) => (
        <div key={it.id} ref={(el) => { refs.current[i] = el; }} style={{ display: "flex", flexDirection: "column", ...appearStyle(t, it.at) }}>
          {it.node(t)}
        </div>
      ))}
      {pos &&
        items.map((it, i) =>
          it.dots && t >= it.at - 14 / FPS && t < it.at ? (
            <div key={`d${it.id}`} style={{ position: "absolute", left: PAD, top: pos[i].top - (i > RES ? BAR_H * (1 - barOpen(t, c.pillCheck, c.pillBooked)) : 0) }}>
              <TypingDots t={t} />
            </div>
          ) : null,
        )}
    </div>
  );
};
