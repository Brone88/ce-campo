// Genera public/voice/<id>.mp3 con ElevenLabs TTS. Uso: npm run tts [-- --force]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { LINE_ORDER, LINES, VOICES } from "../src/script.ts";

const key = process.env.ELEVENLABS_API_KEY;
if (!key) throw new Error("ELEVENLABS_API_KEY mancante (usa --env-file=../.env.tools)");
const force = process.argv.includes("--force");
// --only=id1,id2: genera solo quegli id
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
mkdirSync("public/voice", { recursive: true });

for (const id of LINE_ORDER) {
  if (only && !only.includes(id)) continue;
  const out = `public/voice/${id}.mp3`;
  if (existsSync(out) && !force) {
    console.log(`skip ${id}`);
    continue;
  }
  const line = LINES[id];
  const voice = VOICES[line.speaker];
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice.id}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ text: line.tts, model_id: "eleven_multilingual_v2", voice_settings: voice.settings }),
  });
  if (!res.ok) throw new Error(`TTS ${id}: ${res.status} ${await res.text()}`);
  writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  console.log(`ok ${id}`);
}
