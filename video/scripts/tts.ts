// Genera public/voice/<id>.mp3 con ElevenLabs TTS (stesso modello dell'agente telefonico). Uso: npm run tts [-- --force] [--only=id,id] [--takes=3]
// Con --takes=N scrive anche public/voice/takes/<id>-<n>.mp3 (la 1 e quella usata nel video).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { LINES, VOICES, type LineId } from "../src/script-common.ts";

const key = process.env.ELEVENLABS_API_KEY;
if (!key) throw new Error("ELEVENLABS_API_KEY mancante (usa --env-file=../.env.tools)");
const force = process.argv.includes("--force");
// --only=id1,id2: genera solo quegli id
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const takes = Number(process.argv.find((a) => a.startsWith("--takes="))?.slice(8) ?? 1);
const MODEL = process.env.TTS_MODEL ?? "eleven_v4_turbo";
mkdirSync("public/voice/takes", { recursive: true });

for (const id of Object.keys(LINES) as LineId[]) {
  if (only && !only.includes(id)) continue;
  const out = `public/voice/${id}.mp3`;
  if (existsSync(out) && !force) {
    console.log(`skip ${id}`);
    continue;
  }
  const line = LINES[id];
  const voice = VOICES[line.speaker];
  for (let n = 1; n <= takes; n++) {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice.id}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ text: line.tts, model_id: MODEL, voice_settings: voice.settings }),
    });
    if (!res.ok) throw new Error(`TTS ${id} (${MODEL}): ${res.status} ${await res.text()}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (takes > 1) writeFileSync(`public/voice/takes/${id}-${n}.mp3`, buf);
    if (n === 1) writeFileSync(out, buf);
    console.log(`ok ${id} take ${n} (${MODEL})`);
  }
}
