// Parti comuni dei clip del tutorial (#64): cornice 720x900 senza telefono, ciclo senza stacco, tocco, «sta scrivendo».
// Le schermate sono componenti reali della PWA (web/src) in un iframe da 390 px CSS (stessa larghezza di Viewport), scalati 720/390.
import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { C } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
export { FPS };
import { Viewport } from "../app-ui/Viewport";
import { AppRoot } from "../app-ui/AppRoot";
import { useCopy } from "../../../web/src/lib/useCopy";
import styles from "../../../web/src/core/chat/Chat.module.css";

export const W = 720;
export const H = 900;
export const VW = 390;
export const VH = 488;
export const SCALE = W / VW;
/** Gli ultimi 12 fotogrammi sfumano sullo stato iniziale: primo e ultimo coincidono. */
export const LOOP_F = 12;

export type Series = "giocatore" | "gestore";
export interface Clip {
  series: Series;
  nn: string;
  id: string;
  /** Durata (s); 0 = immagine ferma. */
  dur: number;
  /** Fotogramma del poster (s). */
  poster: number;
  /** Percorso iniziale del router in memoria. */
  path: string;
  Scene: React.FC<{ t: number }>;
}

export const Fit: React.FC<{ children: React.ReactNode; style?: React.CSSProperties }> = ({ children, style }) => (
  <div className="app-fit" style={{ width: VW, height: VH, position: "relative", overflow: "hidden", ...style }}>
    {children}
  </div>
);

export const TutComposition: React.FC<{ clip: Clip }> = ({ clip }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const n = Math.round(clip.dur * FPS);
  const k = clip.dur > 0 ? clamp((frame - (n - LOOP_F) + 1) / LOOP_F) : 0;
  const { Scene } = clip;
  return (
    <AbsoluteFill style={{ background: C.bg, overflow: "hidden" }}>
      <Viewport scale={SCALE}>
        <AppRoot path={clip.path} style={{ width: VW, height: VH, position: "relative" }}>
          <Fit>
            <Scene t={t} />
            {k > 0 && (
              <div style={{ position: "absolute", inset: 0, opacity: k, background: "var(--color-bg)", zIndex: 100 }}>
                <Fit>
                  <Scene t={0} />
                </Fit>
              </div>
            )}
          </Fit>
        </AppRoot>
      </Viewport>
    </AbsoluteFill>
  );
};

/** Anello di tocco: un dito che preme attorno all'istante `at`. Va dentro un genitore con position relative. */
export const Tap: React.FC<{ t: number; at: number; size?: number }> = ({ t, at, size = 44 }) => {
  const k = (t - (at - 0.08)) / 0.4;
  if (k < 0 || k > 1) return null;
  return <span style={{ position: "absolute", left: "50%", top: "50%", width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, borderRadius: "50%", background: "rgba(18,60,46,0.28)", border: "2px solid rgba(18,60,46,0.5)", opacity: 1 - 0.7 * k, transform: `scale(${0.6 + 0.5 * easeOut(k)})`, pointerEvents: "none", zIndex: 5 }} />;
};
export const Pressable: React.FC<{ t: number; at: number[]; children: React.ReactNode; block?: boolean; style?: React.CSSProperties }> = ({ t, at, children, block, style }) => (
  <span style={{ position: "relative", display: block ? "block" : "inline-block", ...style }}>
    {children}
    {at.map((x, i) => (
      <Tap key={i} t={t} at={x} />
    ))}
  </span>
);
/** Tocco in un punto preciso (px CSS dell'area). */
export const TapAt: React.FC<{ t: number; at: number; x: number; y: number; size?: number }> = ({ t, at, x, y, size }) => (
  <span style={{ position: "absolute", left: x, top: y, width: 0, height: 0, zIndex: 60 }}>
    <Tap t={t} at={at} size={size} />
  </span>
);

/** «{agent} sta scrivendo» con i tre puntini guidati dal tempo. */
export const Thinking: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const phase = (t % 1.2) / 1.2;
  return (
    <p className={styles.pending}>
      {copy("chat.thinking")}
      {[0.25, 0.5, 0.75].map((from) => (
        <span key={from} style={{ opacity: phase >= from ? 1 : 0 }}>
          .
        </span>
      ))}
    </p>
  );
};

/** Testo scritto lettera per lettera tra t0 e t1. */
export const typedText = (text: string, t: number, t0: number, t1: number) => text.slice(0, Math.floor(clamp((t - t0) / (t1 - t0)) * text.length));

/** Centro di un elemento rispetto al contenitore (per i tocchi): cerca nel documento dell'iframe. */
export function centerOf(root: HTMLElement | null, el: Element | null | undefined): { x: number; y: number } | null {
  if (!root || !el) return null;
  const r = el.getBoundingClientRect();
  const b = root.getBoundingClientRect();
  return { x: r.left - b.left + r.width / 2, y: r.top - b.top + r.height / 2 };
}
