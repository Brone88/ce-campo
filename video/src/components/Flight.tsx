import React from "react";
import { C } from "../theme";
import { clamp, easeInOut, easeOut } from "../anim";
import { FlightDef, FLIGHT_S, NodeId } from "../script-common";
import { ChannelGlyph, ChipGlyph } from "./Actors";

export type Nodes = Partial<Record<NodeId, { x: number; y: number; r: number }>>;
export const NODE = {
  player: { x: 790, y: 450, r: 70 },
  joker: { x: 1010, y: 450, r: 90 },
  mWa: { x: 1330, y: 200, r: 75 },
  mCall: { x: 1330, y: 450, r: 75 },
  mTg: { x: 1330, y: 690, r: 75 },
} as const;

type P = { x: number; y: number };
const quad = (p0: P, c: P, p1: P, k: number): P => ({
  x: (1 - k) * (1 - k) * p0.x + 2 * (1 - k) * k * c.x + k * k * p1.x,
  y: (1 - k) * (1 - k) * p0.y + 2 * (1 - k) * k * c.y + k * k * p1.y,
});

function endpoints(f: FlightDef, nodes: Nodes) {
  const a = nodes[f.from]!;
  const b = nodes[f.to]!;
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  const p0 = { x: a.x + ux * a.r, y: a.y + uy * a.r };
  const p1 = { x: b.x - ux * b.r, y: b.y - uy * b.r };
  // picco dell'arco 60 px sopra la corda -> punto di controllo a 120 px
  const c = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 - 120 };
  return { p0, p1, c };
}

/** Volo di un chip lungo un arco quadratico: 22 frame, ease-in-out, rotazione +-6, 3 scie. */
export const Flight: React.FC<{ f: FlightDef; t: number; nodes?: Nodes }> = ({ f, t, nodes = NODE }) => {
  const k0 = (t - f.start) / FLIGHT_S;
  if (k0 < 0 || k0 > 1) return null;
  const { p0, p1, c } = endpoints(f, nodes);
  const white = f.kind === "wa" || f.kind === "tg";
  const draw = (k: number, o: number, key: string) => {
    const kk = easeInOut(clamp(k));
    const p = quad(p0, c, p1, kk);
    const rot = (kk < 0.5 ? -6 + 12 * kk : 6 - 12 * (kk - 0.5)) * (p1.x >= p0.x ? 1 : -1);
    return (
      <div
        key={key}
        style={{
          position: "absolute",
          left: p.x - 32,
          top: p.y - 22,
          width: 64,
          height: 44,
          borderRadius: 22,
          background: white ? C.white : C.lime,
          border: white ? `1px solid ${C.line}` : "none",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          opacity: o,
          transform: `rotate(${rot}deg) scale(${f.small ? 0.7 : 1})`,
          boxShadow: o >= 1 ? "0 4px 14px rgba(18,60,46,0.18)" : "none",
        }}
      >
        {white ? <ChannelGlyph kind={f.kind as "wa" | "tg"} size={26} /> : <ChipGlyph kind={f.kind as "msg" | "call" | "no" | "check" | "notice"} />}
      </div>
    );
  };
  const main = clamp(k0);
  const op = easeOut(clamp(k0 * 6));
  return (
    <>
      {[0.12, 0.08, 0.04].slice(0, f.small ? 1 : 3).map((d, i) => k0 - d > 0 && draw(main - d, [0.3, 0.2, 0.1][i], `t${i}`))}
      {draw(main, op, "m")}
    </>
  );
};
