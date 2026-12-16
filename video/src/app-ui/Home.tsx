// Schermata home generica di fantasia (S1b) e splash della PWA, in coordinate dello schermo 452x952. Nessun marchio vero.
import React from "react";
import { staticFile } from "remotion";
import { C, FONT } from "../theme";
import { FPS, clamp, easeInOut } from "../anim";
import { TEXT, Timeline } from "../script-giocatore";

const FILLS = ["#b9c4ae", "#cfd6c4", "#a9b6a0", "#d9d2bf", "#c2cbd0"];
const ICON_X = 28 + 104 * 1;
const ICON_Y = 120 + 128 * 2;

const Glyph: React.FC<{ i: number }> = ({ i }) => {
  const w = "#ffffff";
  switch (i % 6) {
    case 0:
      return <circle cx="24" cy="24" r="12" fill={w} />;
    case 1:
      return <circle cx="24" cy="24" r="11" fill="none" stroke={w} strokeWidth="5" />;
    case 2:
      return (
        <>
          <rect x="12" y="14" width="24" height="6" rx="3" fill={w} />
          <rect x="12" y="28" width="24" height="6" rx="3" fill={w} />
        </>
      );
    case 3:
      return <path d="M24 10 L38 36 L10 36 Z" fill={w} />;
    case 4:
      return (
        <>
          {[14, 34].flatMap((x) => [14, 34].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="5" fill={w} />))}
        </>
      );
    default:
      return <rect x="12" y="12" width="24" height="24" rx="6" fill={w} />;
  }
};

const Placeholder: React.FC<{ i: number; x: number; y: number; label?: boolean }> = ({ i, x, y, label = true }) => (
  <>
    <div style={{ position: "absolute", left: x, top: y, width: 84, height: 84, borderRadius: 20, background: FILLS[i % FILLS.length] }}>
      <svg width="84" height="84" viewBox="0 0 48 48" style={{ display: "block" }}>
        <g transform="translate(-6 -6) scale(1.25)">
          <Glyph i={i} />
        </g>
      </svg>
    </div>
    {label && <div style={{ position: "absolute", left: x + 20, top: y + 84 + 10, width: 44, height: 8, borderRadius: 4, background: "#b9c4ae" }} />}
  </>
);

/** Barra di stato del telefono (orologio, segnale, batteria) in coordinate dello schermo 452 px. */
export const StatusBar: React.FC<{ clock: string; color: string }> = ({ clock, color }) => (
  <>
    <div style={{ position: "absolute", left: 32, top: 22, fontFamily: FONT, fontWeight: 700, fontSize: 16, color }}>{clock}</div>
    <svg width="64" height="14" viewBox="0 0 64 14" style={{ position: "absolute", right: 30, top: 24 }}>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={i * 7} y={10 - i * 3} width="4" height={4 + i * 3} rx="1" fill={color} />
      ))}
      <rect x="36" y="1" width="24" height="12" rx="3" fill="none" stroke={color} strokeWidth="1.5" />
      <rect x="38" y="3" width="17" height="8" rx="1.5" fill={color} />
    </svg>
  </>
);

/** Home: barra di stato, griglia 4x3 con 11 segnaposto e l'icona vera di C'è Campo, dock. `press`: scala dell'icona (tocco). */
export const HomeScreen: React.FC<{ press: number; tap: number }> = ({ press, tap }) => {
  const cells: React.ReactNode[] = [];
  let ph = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const x = 28 + 104 * c;
      const y = 120 + 128 * r;
      if (r === 2 && c === 1) {
        cells.push(
          <React.Fragment key="app">
            <img src={staticFile("icon-512.png")} alt="" style={{ position: "absolute", left: x, top: y, width: 84, height: 84, borderRadius: 20, transform: `scale(${press})` }} />
            <div style={{ position: "absolute", left: x - 10, width: 104, top: y + 84 + 8, textAlign: "center", fontFamily: FONT, fontSize: 15, color: C.text }}>{TEXT.phone.app}</div>
            {tap > 0 && tap < 1 && <div style={{ position: "absolute", left: x + 42 - 28, top: y + 42 - 28, width: 56, height: 56, borderRadius: 28, background: C.primary, opacity: 0.25 * (1 - tap), transform: `scale(${tap})` }} />}
          </React.Fragment>,
        );
      } else cells.push(<Placeholder key={`${r}${c}`} i={ph++} x={x} y={y} />);
    }
  }
  return (
    <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, #dfe6d3, #c9d4bb)" }}>
      <StatusBar clock={TEXT.phone.clock} color={C.text} />
      {cells}
      <div style={{ position: "absolute", left: 28, top: 952 - 30 - 108, width: 396, height: 108, borderRadius: 32, background: "rgba(255,255,255,0.55)" }} />
      {[0, 1, 2, 3].map((i) => (
        <Placeholder key={`d${i}`} i={i + 7} x={28 + 12 + i * 96} y={952 - 30 - 108 + 12} label={false} />
      ))}
    </div>
  );
};

/** Icona che si ingrandisce fino a riempire lo schermo, poi splash fermo (fondo carta, icona 128, nome sotto) e dissolvenza sulla chat. */
export const Launch: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const L = tl.launch;
  const press = t < L.tap ? 1 : 0.92 + 0.08 * clamp((t - L.tap) / (6 / FPS));
  const tapK = clamp((t - L.tap) / (8 / FPS));
  const k = easeInOut(clamp((t - L.zoomFrom) / ((L.zoomTo - L.zoomFrom))));
  const fadeOut = 1 - clamp((t - L.splashTo) / (L.chatTo - L.splashTo));
  if (fadeOut <= 0) return null;
  const lerp = (a: number, b: number) => a + (b - a) * k;
  const size = lerp(84, 128);
  const rect = { x: lerp(ICON_X, 0), y: lerp(ICON_Y, 0), w: lerp(84, 452), h: lerp(84, 952), r: lerp(20, 0) };
  return (
    <div style={{ position: "absolute", inset: 0, opacity: fadeOut }}>
      {t < L.zoomTo && <HomeScreen press={press} tap={tapK} />}
      {k > 0 && (
        <>
          <div style={{ position: "absolute", inset: 0, background: C.bg, opacity: k }} />
          <div style={{ position: "absolute", left: rect.x, top: rect.y, width: rect.w, height: rect.h, borderRadius: rect.r, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <img src={staticFile("icon-512.png")} alt="" style={{ width: size, height: size, borderRadius: lerp(20, 28) }} />
          </div>
          <div style={{ position: "absolute", left: 0, width: 452, top: 476 + 64 + 18, textAlign: "center", fontFamily: FONT, fontWeight: 700, fontSize: 24, color: C.text, opacity: clamp((k - 0.6) / 0.4) }}>{TEXT.phone.splash}</div>
        </>
      )}
    </div>
  );
};
