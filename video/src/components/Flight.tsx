import React from "react";
import { C, FONT } from "../theme";
import { clamp, easeInOut, easeOut } from "../anim";
import { FlightDef, FLIGHT_S, NodeId, TEXT } from "../script";
import { ChipGlyph } from "./Actors";

export const NODE: Record<NodeId, { x: number; y: number; r: number }> = {
  player: { x: 860, y: 400, r: 100 },
  joker: { x: 1252, y: 400, r: 116 },
  gestore: { x: 1644, y: 400, r: 100 },
};
/** Posizione finale del chip dell'avviso (sotto il gestore, dentro il pannello). */
export const NOTICE_REST = { x: 1574, y: 610 };

type P = { x: number; y: number };
const quad = (p0: P, c: P, p1: P, k: number): P => ({
  x: (1 - k) * (1 - k) * p0.x + 2 * (1 - k) * k * c.x + k * k * p1.x,
  y: (1 - k) * (1 - k) * p0.y + 2 * (1 - k) * k * c.y + k * k * p1.y,
});

function endpoints(f: FlightDef) {
  const a = NODE[f.from];
  const b = NODE[f.to];
  const dir = Math.sign(b.x - a.x) || 1;
  const p0 = { x: a.x + dir * a.r, y: a.y };
  const p1 = f.kind === "notice" ? NOTICE_REST : { x: b.x - dir * b.r, y: b.y };
  // picco dell'arco 90 px sopra la linea -> punto di controllo a 180 px
  const c = { x: (p0.x + p1.x) / 2, y: 400 - 180 };
  return { p0, p1, c };
}

/** Volo di un chip lungo un arco quadratico: 22 frame, ease-in-out, rotazione +-6, 3 scie. */
export const Flight: React.FC<{ f: FlightDef; t: number }> = ({ f, t }) => {
  const k0 = (t - f.start) / FLIGHT_S;
  const notice = f.kind === "notice";
  if (k0 < 0) return null;
  if (k0 > 1 && !notice) return null;
  const { p0, p1, c } = endpoints(f);
  const draw = (k: number, o: number, key: string) => {
    const kk = easeInOut(clamp(k));
    const p = quad(p0, c, p1, kk);
    const rot = (kk < 0.5 ? -6 + 12 * kk : 6 - 12 * (kk - 0.5)) * (p1.x >= p0.x ? 1 : -1);
    const w = notice ? 420 : 64;
    const h = notice ? 56 : 44;
    return (
      <div
        key={key}
        style={{
          position: "absolute",
          left: p.x - w / 2,
          top: p.y - h / 2,
          width: w,
          height: h,
          borderRadius: notice ? 20 : 22,
          background: notice ? "#fff" : C.lime,
          border: notice ? `1px solid ${C.line}` : "none",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          opacity: o,
          transform: `rotate(${rot}deg)`,
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: 20,
          color: C.text,
          boxShadow: o >= 1 ? "0 4px 14px rgba(18,60,46,0.18)" : "none",
        }}
      >
        {notice ? (
          <>
            <span style={{ color: C.green }}>✓</span>
            <span>{TEXT.notice}</span>
          </>
        ) : (
          <ChipGlyph kind={f.kind as "msg" | "q" | "call" | "check"} />
        )}
      </div>
    );
  };
  const main = clamp(k0);
  const op = easeOut(clamp(k0 * 6));
  return (
    <>
      {!notice || k0 < 1
        ? [0.12, 0.08, 0.04].map((d, i) => k0 - d > 0 && draw(main - d * (22 / 22) * 1, [0.3, 0.2, 0.1][i], `t${i}`))
        : null}
      {draw(main, op, "m")}
    </>
  );
};
