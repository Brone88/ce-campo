// Rende i clip del tutorial (#64) in web/public/tutorial/media/: <serie>-<nn>-<id>.webm (VP9), .mp4 (h264) e il poster .png.
// Uso (da video/):  node scripts/render-tutorial.mjs [id ...]   (senza argomenti: tutti)
// Variabili: CRF_WEBM (default 38), CRF_MP4 (default 30).
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";

const OUT = path.resolve("..", "web", "public", "tutorial", "media");
mkdirSync(OUT, { recursive: true });
// [serie, nn, id, durata (s), fotogramma del poster, ferma]
const CLIPS = [
  ["giocatore", "01", "chiedi", 7, 174],
  ["giocatore", "02", "campi", 8, 78],
  ["giocatore", "03", "modalita", 8, 216],
  ["giocatore", "04", "segui", 7, 78],
  ["giocatore", "05", "calendario", 6, 132],
  ["giocatore", "06", "verifiche", 0, 0],
  ["gestore", "01", "verifica", 7, 69],
  ["gestore", "02", "disponibile", 8, 114],
  ["gestore", "03", "esterno", 6, 84],
  ["gestore", "04", "prenotazioni", 7, 162],
  ["gestore", "05", "chat", 8, 156],
];
const only = process.argv.slice(2);
const crfWebm = process.env.CRF_WEBM ?? "38";
const crfMp4 = process.env.CRF_MP4 ?? "30";
const run = (args) => {
  const r = spawnSync("npx", ["remotion", ...args], { stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
for (const [series, nn, id, dur, poster] of CLIPS) {
  if (only.length && !only.includes(id) && !only.includes(`${series}-${id}`)) continue;
  const comp = `Tut-${series}-${id}`;
  const base = path.join(OUT, `${series}-${nn}-${id}`);
  run(["still", "src/tutorial/index.ts", comp, `${base}.png`, `--frame=${poster}`]);
  if (dur === 0) continue;
  run(["render", "src/tutorial/index.ts", comp, `${base}.webm`, "--codec=vp9", `--crf=${crfWebm}`, "--jpeg-quality=92"]);
  run(["render", "src/tutorial/index.ts", comp, `${base}.mp4`, "--codec=h264", "--pixel-format=yuv420p", "--color-space=bt709", `--crf=${crfMp4}`, "--jpeg-quality=92"]);
}
for (const [series, nn, id] of CLIPS) {
  for (const ext of ["webm", "mp4", "png"]) {
    const f = path.join(OUT, `${series}-${nn}-${id}.${ext}`);
    if (existsSync(f)) console.log(`${path.basename(f)}\t${(statSync(f).size / 1024).toFixed(0)} KB`);
  }
}
