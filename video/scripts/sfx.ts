// Genera public/sfx/<id>.mp3 con ElevenLabs Sound Effects. Uso: npm run sfx [-- --force]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { SFX } from "../src/script-common.ts";

const key = process.env.ELEVENLABS_API_KEY;
if (!key) throw new Error("ELEVENLABS_API_KEY mancante (usa --env-file=../.env.tools)");
const force = process.argv.includes("--force");
// --only=id1,id2: genera solo quegli id
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
mkdirSync("public/sfx", { recursive: true });

for (const s of SFX) {
  if (only && !only.includes(s.id)) continue;
  const out = `public/sfx/${s.id}.mp3`;
  if (existsSync(out) && !force) {
    console.log(`skip ${s.id}`);
    continue;
  }
  const res = await fetch("https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ text: s.prompt, duration_seconds: s.duration, prompt_influence: 0.5 }),
  });
  if (!res.ok) throw new Error(`SFX ${s.id}: ${res.status} ${await res.text()}`);
  writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  console.log(`ok ${s.id}`);
}
