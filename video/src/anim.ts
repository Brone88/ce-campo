import { CSSProperties } from "react";
import { Easing, spring } from "remotion";

export const FPS = 30;
export const easeOut = Easing.bezier(0.22, 1, 0.36, 1);
export const easeInOut = Easing.inOut(Easing.cubic);
export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/** Comparsa bolle/card: opacita 0->1, translateY 24->0, scala 0.96->1 in 10 frame. */
export function appearStyle(t: number, at: number, durS = 10 / FPS): CSSProperties {
  const k = easeOut(clamp((t - at) / durS));
  return { opacity: k, transform: `translateY(${24 * (1 - k)}px) scale(${0.96 + 0.04 * k})` };
}

export const springAt = (frame: number, startFrame: number) =>
  spring({ frame: frame - startFrame, fps: FPS, config: { damping: 18, stiffness: 180 } });

export function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function mix(a: string, b: string, k: number): string {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * clamp(k)));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
/** 0->1 lineare tra t0 e t1 (secondi). */
export const ramp = (t: number, t0: number, t1: number) => clamp((t - t0) / (t1 - t0));
