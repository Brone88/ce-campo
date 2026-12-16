// Fallback: sintetizza gli effetti in locale quando la chiave ElevenLabs non ha il permesso sound_generation.
// Sintetizza solo gli 8 effetti originali; i 6 piu recenti (message, tap, coins, booking, wah, pages) vengono solo dall'API ElevenLabs e qui vengono saltati.
// Uso: npx tsx scripts/sfx-local.ts  (poi converte in mp3 con ffmpeg di Remotion)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { SFX } from "../src/script-common.ts";

const SR = 44100;
const force = process.argv.includes("--force");
let seed = 7;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const env = (t: number, a: number, d: number) => Math.min(1, t / a) * Math.exp(-t / d);
const tone = (t: number, f: number) => Math.sin(2 * Math.PI * f * t);

const synth: Record<string, (t: number, dur: number) => number> = {
  vibration: (t, dur) => 0.7 * (0.5 + 0.5 * tone(t, 38)) * (tone(t, 95) + 0.5 * tone(t, 190) + 0.15 * rnd()) * Math.min(1, t / 0.02) * Math.min(1, (dur - t) / 0.05),
  ring: (t) => {
    const notes = [659, 784, 988, 784, 659, 784, 988, 1319];
    const i = Math.min(notes.length - 1, Math.floor(t / 0.3));
    const lt = t - i * 0.3;
    const f = notes[i];
    return 0.5 * env(lt, 0.004, 0.12) * (tone(lt, f) + 0.4 * tone(lt, f * 4)) * (t > 2.1 ? Math.max(0, (2.4 - t) / 0.3) : 1);
  },
  pop: (t) => 0.7 * env(t, 0.003, 0.05) * tone(t, 520 + 900 * Math.min(1, t / 0.06)),
  whoosh: (t, dur) => 0.4 * rnd() * Math.sin((Math.PI * t) / dur) ** 2,
  answer: (t) => (t < 0.02 ? 0.8 * rnd() : 0) + 0.5 * env(t, 0.005, 0.1) * tone(t, 880) * (t < 0.3 ? 1 : 0),
  hangup: (t) => 0.5 * (t < 0.25 ? tone(t, 740) * env(t, 0.005, 0.2) : t > 0.3 && t < 0.55 ? tone(t, 523) * env(t - 0.3, 0.005, 0.2) : 0),
  typing: (t) => {
    const k = Math.floor(t / 0.11);
    const lt = t - k * 0.11;
    const h = Math.abs(Math.sin(k * 12.9898) * 43758.5453) % 1;
    return 0.6 * env(lt, 0.001, 0.008) * (rnd() * 0.6 + tone(lt, 1800 + 800 * h)) * (h > 0.15 ? 1 : 0);
  },
  success: (t) => {
    const a = 0.45 * env(t, 0.004, 0.25) * (tone(t, 784) + 0.3 * tone(t, 1568));
    const lt = t - 0.14;
    const b = lt > 0 ? 0.45 * env(lt, 0.004, 0.3) * (tone(lt, 1175) + 0.3 * tone(lt, 2350)) : 0;
    return a + b;
  },
};

mkdirSync("public/sfx", { recursive: true });
for (const s of SFX) {
  const out = `public/sfx/${s.id}.mp3`;
  if (!synth[s.id]) {
    console.log(`salto ${s.id}: nessun sintetizzatore locale (solo API ElevenLabs)`);
    continue;
  }
  if (existsSync(out) && !force) continue;
  const n = Math.floor(s.duration * SR);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, synth[s.id](i / SR, s.duration)));
    pcm.writeInt16LE(Math.round(v * 32000), i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write("RIFF", 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write("WAVEfmt ", 8);
  hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(SR, 24); hdr.writeUInt32LE(SR * 2, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34);
  hdr.write("data", 36); hdr.writeUInt32LE(pcm.length, 40);
  const wav = `public/sfx/${s.id}.wav`;
  writeFileSync(wav, Buffer.concat([hdr, pcm]));
  execFileSync("npx", ["remotion", "ffmpeg", "-y", "-loglevel", "error", "-i", wav, "-b:a", "128k", out], { shell: true });
  unlinkSync(wav);
  console.log(`ok ${s.id}`);
}
