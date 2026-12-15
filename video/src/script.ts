// Fonte unica di testi, voci, effetti e tempi (video/SPEC.md). Scene e script TTS/SFX leggono da qui.
export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

// ---------------------------------------------------------------- voci
export const VOICES = {
  joker: { id: "MTgv1KRJpUnc34UMGTHK", name: "Matteo", settings: { stability: 0.5, similarity_boost: 0.8, style: 0.1, speed: 1.0 } },
  // Libreria condivisa ElevenLabs "Renato - Mature" (uomo italiano ~50 anni), aggiunta all'account come "cecampo-promo-gestore".
  gestore: { id: "0OxKAvfCcULTNevEF86T", name: "Renato - Mature (cecampo-promo-gestore)", settings: { stability: 0.45, similarity_boost: 0.8, style: 0.1, speed: 1.0 } },
} as const;

export type Speaker = "joker" | "gestore";
export type LineId = "M0" | "J1a" | "J1b" | "M1" | "J2" | "M2";

export interface VoiceLine {
  id: LineId;
  speaker: Speaker;
  /** Testo mostrato. */
  text: string;
  /** Testo per la sintesi vocale. */
  tts: string;
  /** Righe della didascalia (max 2). */
  caption: string[];
}

export const LINE_ORDER: LineId[] = ["M0", "J1a", "J1b", "M1", "J2", "M2"];

export const LINES: Record<LineId, VoiceLine> = {
  M0: { id: "M0", speaker: "gestore", text: "Pronto?", tts: "Pronto?", caption: ["Pronto?"] },
  J1a: {
    id: "J1a",
    speaker: "joker",
    text: "Buongiorno, sono il Joker, l'assistente virtuale di C'è Campo.",
    tts: "Buongiorno, sono il Joker, l'assistente virtuale di C'è Campo.",
    caption: ["Buongiorno, sono il Joker,", "l'assistente virtuale di C'è Campo."],
  },
  J1b: {
    id: "J1b",
    speaker: "joker",
    text: "Hai un campo da calcio a 5 libero giovedì alle 21, fino alle 22?",
    tts: "Hai un campo da calcio a cinque libero giovedì alle ventuno, fino alle ventidue?",
    caption: ["Hai un campo da calcio a 5 libero", "giovedì alle 21, fino alle 22?"],
  },
  M1: {
    id: "M1",
    speaker: "gestore",
    text: "Sì, giovedì alle 21 il Campo B è libero.",
    tts: "Sì, giovedì alle ventuno il Campo Bi è libero.",
    caption: ["Sì, giovedì alle 21 il Campo B è libero."],
  },
  J2: { id: "J2", speaker: "joker", text: "Perfetto, grazie. Buona giornata.", tts: "Perfetto, grazie. Buona giornata.", caption: ["Perfetto, grazie. Buona giornata."] },
  M2: { id: "M2", speaker: "gestore", text: "A voi, arrivederci.", tts: "A voi, arrivederci.", caption: ["A voi, arrivederci."] },
};

export const SPEAKER_LABEL: Record<Speaker, string> = { joker: "IL JOKER", gestore: "GESTORE" };

// ---------------------------------------------------------------- effetti sonori
export interface SfxDef {
  id: string;
  prompt: string;
  duration: number;
}
export const SFX: SfxDef[] = [
  { id: "vibration", prompt: "Smartphone vibrating on a wooden table, single short buzz, close mic, dry", duration: 0.8 },
  { id: "ring", prompt: "Soft modern smartphone ringtone, gentle marimba notes, one loop, clean", duration: 2.4 },
  { id: "pop", prompt: "Soft UI notification pop, single short bubbly blip, warm, clean", duration: 0.5 },
  { id: "whoosh", prompt: "Short light airy whoosh, quick message send swish, subtle, no bass", duration: 0.5 },
  { id: "answer", prompt: "Phone call pick-up click, short soft connect tone", duration: 0.5 },
  { id: "hangup", prompt: "Phone call end tone, two short descending soft beeps, clean digital", duration: 0.6 },
  { id: "typing", prompt: "Soft smartphone keyboard typing, light taps, steady rhythm", duration: 2.2 },
  { id: "success", prompt: "Bright short positive success chime, two rising notes, soft bell", duration: 0.8 },
];

// ---------------------------------------------------------------- testi chat / UI
export const TEXT = {
  logo: "C'è Campo",
  hero: ["Meno", "organizzazione.", "Più gioco."],
  composerPlaceholder: "Scrivi al Joker…",
  phoneHeader: "C'è Campo",
  player: "Calcetto giovedì alle 21, vicino a Novara",
  joker1: "Ecco cosa cerco. Controlla e parto.",
  summary: {
    title: "Prima di partire",
    rows: ["Giovedì · 21:00–22:00", "Calcio a 5 · 60 minuti · raggio 10 km"],
    pickLabel: "Come vuoi prenotare?",
    pickValue: "Automatica",
    button: "Avvia ricerca disponibilità",
  },
  joker2: "Parto. Ti aggiorno qui.",
  result: {
    name: "Polisportiva Tre Pioppi",
    meta: "Novara · 3 km · Calcio a 5 · 60 €",
    ask: "? Da chiedere",
    check: "Verifica in corso",
    booked: "Prenotato",
    attempt: "Tentativo di chiamata n. 1",
  },
  joker3: "Il calendario dei Tre Pioppi non dice se giovedì è libero. Chiamo io la struttura.",
  joker4: "Fatto: hai il Campo B ai Tre Pioppi, giovedì alle 21.",
  confirm: { pill: "Prenotato", code: "#CC-7K4M", place: "Polisportiva Tre Pioppi · Campo B", when: "Giovedì · 21:00–22:00", what: "Calcio a 5 · 60 €" },
  notice: "Prenotazione effettuata · #CC-7K4M",
  nodes: { player: "Tu", joker: "Il Joker", gestore: "Il gestore" },
  call: { pill: "Il Joker · C'è Campo", ended: "Chiamata terminata" },
  steps: ["01 TU CHIEDI", "02 IL JOKER CERCA", "03 IL JOKER CHIAMA", "04 CAMPO PRENOTATO"],
  closing: "Ci vediamo in campo.",
  channels: "Web app · WhatsApp · Telegram · Telefono",
  captions: {
    c1: ["Scrivi al Joker cosa ti serve,", "come a un amico."],
    c2: ["Lui riassume, tu controlli e dai il via."],
    c3: ["Se il calendario non lo dice,", "il Joker chiama la struttura."],
    ring: ["Il telefono del gestore squilla."],
    c5a: ["La risposta arriva in chat: campo prenotato."],
    c5b: ["Anche il gestore riceve l'avviso,", "con lo stesso codice."],
  },
} as const;

// ---------------------------------------------------------------- tempi
export type Durations = Record<LineId, number>;
/** Durate di riserva (Studio senza audio). Le vere vengono da calculateMetadata. */
export const DEFAULT_DURATIONS: Durations = { M0: 0.8, J1a: 4.2, J1b: 3.6, M1: 2.6, J2: 2.2, M2: 1.3 };

export type NodeId = "player" | "joker" | "gestore";
export type FlightKind = "msg" | "q" | "call" | "check" | "notice";
export interface FlightDef {
  from: NodeId;
  to: NodeId;
  start: number;
  kind: FlightKind;
}
export interface CaptionDef {
  from: number;
  to: number;
  lines: readonly string[];
  label?: string;
}
export interface SfxCue {
  id: string;
  at: number;
  vol: number;
}

export const FLIGHT_S = 22 / FPS;

export function buildTimeline(d: Durations) {
  const S1 = { from: 0, to: 3.5 };
  const S2 = { from: 3.5, to: 12.5 };
  const S3 = { from: 12.5, to: 17.5 };
  const a = S3.to; // inizio S4

  const gaps: Record<LineId, number> = { M0: 0, J1a: 0.3, J1b: 0.25, M1: 0.4, J2: 0.3, M2: 0.2 };
  const line = {} as Record<LineId, { start: number; end: number }>;
  let prevEnd = a + 3.5;
  for (const id of LINE_ORDER) {
    const start = id === "M0" ? a + 3.5 : prevEnd + gaps[id];
    line[id] = { start, end: start + d[id] };
    prevEnd = line[id].end;
  }
  const hangup = prevEnd + 0.2;
  const s4End = hangup + 0.8 + 0.3;
  const S4 = { from: a, to: s4End };
  const S5 = { from: s4End, to: s4End + 7.5 };
  const S6 = { from: S5.to, to: S5.to + 4.5 };
  const total = S6.to;

  const s4 = {
    flight: a,
    morphIn: a + 0.35,
    ringFrom: a + 0.6,
    ringTo: a + 3.0,
    answer: a + 3.0,
    answered: a + 3.4,
    morphOut: a + 3.2,
    hangup,
  };

  // chat (secondi assoluti)
  const chat = {
    typeFrom: 3.8,
    typeTo: 6.0,
    send: 6.2,
    joker1: 7.2,
    summary: 7.8,
    tap: 10.3,
    joker2: 11.0,
    result: 12.8,
    joker3: 13.8,
    pillCheck: 16.2,
    pillBooked: S5.from + 1.8,
    joker4: S5.from + 2.4,
    confirm: S5.from + 3.2,
  };

  const flights: FlightDef[] = [
    { from: "player", to: "joker", start: 6.2, kind: "msg" },
    { from: "joker", to: "gestore", start: 15.2, kind: "q" },
    { from: "joker", to: "gestore", start: a, kind: "call" },
    { from: "gestore", to: "joker", start: S5.from + 0.2, kind: "check" },
    { from: "joker", to: "player", start: S5.from + 0.2 + FLIGHT_S, kind: "check" },
    { from: "joker", to: "gestore", start: S5.from + 4.8, kind: "notice" },
  ];

  const captions: CaptionDef[] = [
    { from: 3.8, to: 7.5, lines: TEXT.captions.c1 },
    { from: 7.7, to: 12.3, lines: TEXT.captions.c2 },
    { from: 13.0, to: 17.3, lines: TEXT.captions.c3 },
    { from: s4.ringFrom, to: s4.ringTo, lines: TEXT.captions.ring },
    { from: S5.from + 0.3, to: S5.from + 4.5, lines: TEXT.captions.c5a },
    { from: S5.from + 4.7, to: S5.from + 7.3, lines: TEXT.captions.c5b },
  ];
  for (const id of LINE_ORDER) {
    const l = LINES[id];
    const to = id === "J1a" ? line.J1b.start : line[id].end + 0.2;
    captions.push({ from: line[id].start, to, lines: l.caption, label: SPEAKER_LABEL[l.speaker] });
  }

  const sfx: SfxCue[] = [
    { id: "typing", at: chat.typeFrom, vol: 0.35 },
    { id: "pop", at: chat.joker1, vol: 0.4 },
    { id: "pop", at: chat.summary, vol: 0.4 },
    { id: "pop", at: chat.tap, vol: 0.4 },
    { id: "pop", at: chat.joker2, vol: 0.4 },
    { id: "pop", at: chat.result, vol: 0.4 },
    { id: "pop", at: chat.joker3, vol: 0.4 },
    { id: "pop", at: chat.joker4, vol: 0.4 },
    { id: "pop", at: chat.confirm, vol: 0.4 },
    { id: "vibration", at: s4.ringFrom, vol: 0.45 },
    { id: "vibration", at: s4.ringFrom + 1.2, vol: 0.45 },
    { id: "ring", at: s4.ringFrom, vol: 0.4 },
    { id: "answer", at: s4.answer, vol: 0.45 },
    { id: "hangup", at: hangup, vol: 0.4 },
    { id: "success", at: chat.pillBooked, vol: 0.45 },
    ...flights.map((f) => ({ id: "whoosh", at: f.start, vol: 0.4 })),
  ];

  // volume musica: segmenti con livello ridotto
  const musicSegs = [
    { from: s4.ringFrom, to: s4.answered, level: 0.25 },
    { from: line.M0.start, to: hangup, level: 0.1 },
  ];

  return { S1, S2, S3, S4, S5, S6, total, s4, line, chat, flights, captions, sfx, musicSegs };
}
export type Timeline = ReturnType<typeof buildTimeline>;

/** Volume musica (0.5 base, 0.25 squillo, 0.10 voci; rampe 300 ms giu, 500 ms su; dissolvenza finale 1.5 s). */
export function musicVolume(t: number, tl: Timeline): number {
  let v = 0.5;
  for (const s of tl.musicSegs) {
    let x = 0.5;
    if (t >= s.from - 0.3 && t < s.from) x = 0.5 + (s.level - 0.5) * ((t - (s.from - 0.3)) / 0.3);
    else if (t >= s.from && t <= s.to) x = s.level;
    else if (t > s.to && t < s.to + 0.5) x = s.level + (0.5 - s.level) * ((t - s.to) / 0.5);
    v = Math.min(v, x);
  }
  const fade = Math.min(1, Math.max(0, (tl.total - t) / 1.5));
  return v * fade;
}
