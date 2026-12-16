// Fonte unica di testi, voci, effetti e tempi (video/SPEC.md, v2). Scene e script TTS/SFX leggono da qui.
export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

// ---------------------------------------------------------------- voci
export const VOICES = {
  joker: { id: "MTgv1KRJpUnc34UMGTHK", name: "Matteo", settings: { stability: 0.35, similarity_boost: 0.8, style: 0.3, speed: 1.0 } },
  // Libreria condivisa ElevenLabs "Renato - Mature" (uomo italiano ~50 anni), aggiunta all'account come "cecampo-promo-gestore".
  gestore: { id: "0OxKAvfCcULTNevEF86T", name: "Renato - Mature (cecampo-promo-gestore)", settings: { stability: 0.4, similarity_boost: 0.8, style: 0.3, speed: 1.0 } },
} as const;

export type Speaker = "joker" | "gestore";
export type LineId = "M0" | "J1a" | "J1b" | "M1" | "M1b" | "J1c" | "M1c" | "J2" | "M2";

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

/** Ordine delle battute della chiamata: per aggiungerne (dopo M1, ad esempio) basta inserirle qui e in LINES e GAPS. */
export const LINE_ORDER: LineId[] = ["M0", "J1a", "J1b", "M1", "M1b", "J1c", "M1c", "J2", "M2"];
/** Pausa prima di ogni battuta (s). */
export const GAPS: Record<LineId, number> = { M0: 0, J1a: 0.6, J1b: 0.4, M1: 0.7, M1b: 0.45, J1c: 0.6, M1c: 0.5, J2: 0.6, M2: 0.5 };
/** «Il Joker sta scrivendo…»: durata dei puntini (s). */
export const DOTS_S = 1.1;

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
    text: "Hai un campo da calcio a 5 libero giovedì alle 21, fino alle 22:30?",
    tts: "Senti, hai un campo da calcio a cinque libero giovedì alle ventuno… fino alle ventidue e trenta?",
    caption: ["Hai un campo da calcio a 5 libero", "giovedì alle 21, fino alle 22:30?"],
  },
  M1: {
    id: "M1",
    speaker: "gestore",
    text: "Sì, giovedì alle 21 il Campo B è libero.",
    tts: "Sì, giovedì alle ventuno… il Campo Bi è libero.",
    caption: ["Sì, giovedì alle 21 il Campo B è libero."],
  },
  M1b: {
    id: "M1b",
    speaker: "gestore",
    text: "Già che ci siamo: il giovedì a quest'ora pensaci tu, fino a fine marzo.",
    tts: "Già che ci siamo: il giovedì a quest'ora pensaci tu, fino a fine marzo.",
    caption: ["Già che ci siamo: il giovedì a quest'ora", "pensaci tu, fino a fine marzo."],
  },
  J1c: {
    id: "J1c",
    speaker: "joker",
    text: "Campo B disponibile ogni giovedì, dalle 21 alle 22:30, fino al 31 marzo. Confermi?",
    tts: "Allora: Campo Bi disponibile ogni giovedì, dalle ventuno alle ventidue e trenta, fino al trentuno marzo. Confermi?",
    caption: ["Campo B disponibile ogni giovedì,", "dalle 21 alle 22:30, fino al 31 marzo. Confermi?"],
  },
  M1c: { id: "M1c", speaker: "gestore", text: "Sì, confermo.", tts: "Sì, confermo.", caption: ["Sì, confermo."] },
  J2: {
    id: "J2",
    speaker: "joker",
    text: "Segnato. Da adesso ci penso io. Buona giornata.",
    tts: "Segnato. Da adesso ci penso io. Buona giornata!",
    caption: ["Segnato. Da adesso ci penso io.", "Buona giornata."],
  },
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
  { id: "message", prompt: "Soft two-note chat message notification ding, gentle, clean, short", duration: 0.5 },
  { id: "tap", prompt: "Single soft touchscreen tap click, dry, very short", duration: 0.5 },
  { id: "coins", prompt: "Generous cascade of coins falling and jingling on a table, bright, joyful, about three seconds, clean", duration: 2.8 },
  { id: "booking", prompt: "Single short bright cash register cha-ching, small bell ding with a tiny coin click, clean, dry, no reverb tail", duration: 0.5 },
  { id: "wah", prompt: "Short soft sad trombone, two descending wah-wah notes, muted brass, gentle, comedic but not harsh", duration: 1.2 },
  {
    id: "pages",
    prompt: "Turning pages of an old paper ledger book, slow dry page flips about one per second, quiet room, close mic, no music, seamless loop",
    duration: 6,
  },
];

// ---------------------------------------------------------------- testi chat / UI
export const TEXT = {
  logo: "C'è Campo",
  hero: ["Meno", "organizzazione.", "Più gioco."],
  composerPlaceholder: "Scrivi al Joker…",
  player: "Calcetto giovedì alle 21, vicino a Novara",
  joker1: "Ecco cosa cerco. Controlla e parto.",
  // Etichette fisse della PWA (web/src/copy, server/src/agent/copy.ts); i dati di struttura e orario sono di fantasia.
  summary: {
    title: "Prima di partire", // search_confirm.title.beforeLeaving
    subtitle: "Giovedì · 21:00–22:30 · Calcetto 5 · 90 minuti", // slotLabel · sportLabel · durata
    hint: "Scegli con la spunta le strutture da contattare e mettile in ordine.",
    structures: [
      { name: "Polisportiva Tre Pioppi", meta: "2 campi · € 60" },
      { name: "Centro Sportivo La Roggia", meta: "1 campo · € 55" },
      { name: "Campi dell'Airone", meta: "3 campi · € 65" },
    ],
    firstLabel: "Prima preferenza effettiva",
    otherLabel: "Alternativa",
    excludedLabel: "Esclusa",
    auto: "Prenotazione automatica",
    button: "Avvia ricerca disponibilità",
  },
  joker2: "Parto: chiedo a tutte e tre. Ti aggiorno qui.",
  // Card risultato (ResultCard reale): nome, formato, righe di avanzamento (search.progress.contact.*)
  results: [
    { name: "Polisportiva Tre Pioppi", field: "Campo B", price: "€ 60" },
    { name: "Centro Sportivo La Roggia" },
    { name: "Campi dell'Airone" },
  ],
  format: "Calcetto 5", // finché il gestore non sceglie il campo la scheda mostra il formato
  progress: {
    sending: "Invio della richiesta alla struttura…",
    sent: "Messaggio inviato · in attesa di risposta",
    calling: "Tentativo di chiamata n. 1",
  },
  joker4: "Fatto: hai il Campo B ai Tre Pioppi, giovedì alle 21.",
  confirm: { title: "Polisportiva Tre Pioppi · Campo B", slot: "Giovedì · 21:00–22:30", code: "#CC-7K4M", price: "€ 60" }, // bookingCard (server/src/agent/widgets.ts)
  // Messaggio di verifica (check.request in server/src/channels/templates.ts)
  check: {
    line1: (structure: string) => `Nuova richiesta di prenotazione per ${structure}.`,
    line2: "Campo: Calcetto 5",
    line3: "Quando: giovedì alle 21:00 (fino alle 22:30)",
    line4: "Hai un campo libero?",
    yes: "Sì, libero",
    no: "No, occupato",
    head: "Il Joker · C'è Campo",
  },
  tags: { win: (n: number) => (n === 1 ? "+1 partita" : `+${n} partite`), lost: "Partita persa" },
  recurrenceChip: "Ogni gio · 21:00–22:30 · fino al 31/3",
  others: "Altri giocatori",
  grid: { first: "questo gio", available: "Disponibile", booked: "✓ Prenotato", dates: ["gio 7 gen", "gio 14 gen", "gio 21 gen", "gio 28 gen", "gio 4 feb", "gio 11 feb", "gio 18 feb", "gio 25 feb"] },
  ask: "Calcetto gio 7 gen alle 21?",
  noCall: "Senza chiamare",
  montage: [
    { date: "gio 7 gen", code: "#CC-2R8P" },
    { date: "gio 14 gen", code: "#CC-9T3X" },
    { date: "gio 21 gen", code: "#CC-5H6D" },
    { date: "gio 28 gen", code: "#CC-4W7N" },
    { date: "gio 4 feb", code: "#CC-8B2Q" },
    { date: "gio 11 feb", code: "#CC-3F9L" },
    { date: "gio 18 feb", code: "#CC-6J5V" },
    { date: "gio 25 feb", code: "#CC-7Y2C" },
  ],
  noticeCard: ["Prenotazione effettuata", "Campo B · giovedì 21:00 · #CC-7K4M"],
  nodes: { player: "Tu", joker: "Il Joker", mWa: "La Roggia", mCall: "Tre Pioppi", mTg: "L'Airone" },
  structures: { mWa: "Centro Sportivo La Roggia", mTg: "Campi dell'Airone" },
  phone: { app: "C'è Campo", splash: "C'è Campo", clock: "18:42" },
  call: { pill: "Il Joker · C'è Campo", ended: "Chiamata terminata" },
  steps: ["01 DICI LA PARTITA", "02 IL JOKER CHIEDE AI CAMPI", "03 IL JOKER CHIAMA", "04 IL PRIMO SÌ VINCE"],
  s5b: "05 I GIOVEDÌ DOPO",
  closing: "Ci vediamo in campo.",
  channels: "Web app · WhatsApp · Telegram · Telefono",
  captions: {
    open: ["C'è Campo: per organizzare il calcetto."],
    c1: ["Scrivi al Joker", "quando e come vuoi giocare."],
    c2: ["Lui propone i campi: controlli e dai il via."],
    c3a: ["Il Joker chiede a tre strutture insieme:", "su WhatsApp, su Telegram e al telefono."],
    c3b: ["La Roggia risponde su WhatsApp: occupato."],
    c5a: ["Il primo sì prenota il campo:", "la conferma arriva subito in chat."],
    c5b: ["Il gestore riceve l'avviso con il codice:", "chi risponde per primo si prende la partita."],
    c0: ["Il Joker ti trova il campo e lo prenota per te."],
    c5m1: ["Il giovedì alle 21 ora lo gestisce il Joker:", "il Campo B è segnato disponibile."],
    c5m2: ["Un altro giocatore chiede il giovedì dopo."],
    c5m3: ["Il campo è disponibile: il Joker prenota subito,", "senza chiamare nessuno."],
    c5m4: ["E così per tutti i giovedì:", "le prenotazioni arrivano da sole."],
    c5c: ["Intanto c'è chi cerca ancora sul registro."],
  },
} as const;

// ---------------------------------------------------------------- tempi
export type Durations = Record<LineId, number>;
/** Durate di riserva (Studio senza audio). Le vere vengono da calculateMetadata. */
export const DEFAULT_DURATIONS: Durations = { M0: 0.76, J1a: 3.97, J1b: 6.03, M1: 3.87, M1b: 4.91, J1c: 7.71, M1c: 1.49, J2: 3.71, M2: 1.8 };

export type NodeId = "player" | "joker" | "mWa" | "mCall" | "mTg";
export type FlightKind = "msg" | "wa" | "tg" | "call" | "no" | "check" | "notice";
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
  /** Velocità di riproduzione. */
  rate?: number;
  /** Istante in cui l'effetto viene tagliato (con 0.1 s di sfumatura). */
  cut?: number;
}

export const FLIGHT_S = 22 / FPS;

/** Offset dei momenti di S5 rispetto all'inizio della scena (T). Un unico posto: i nuovi beat si inseriscono qui. */
// Ritmo (SPEC «Ritmo»): una cosa alla volta. Le didascalie c0, c5b e c5m1 restano intere, quindi i tempi slittano di
// C5B_EXTRA da montageFrom in poi (plusFrom di PLUS_EXTRA) e di C5M1_EXTRA da exAvatar in poi.
const C5B_EXTRA = 1.6;
const PLUS_EXTRA = 0.6;
const C5M1_EXTRA = 2.0;
const K = C5B_EXTRA + C5M1_EXTRA;
export const S5_AT = {
  checkOut: 0.5,
  checkIn: 0.5 + FLIGHT_S,
  booked: 2.1,
  airUnavail: 3.6,
  joker4: 5.1,
  confirm: 7.4,
  noticeFlight: 9.0,
  smile: 9.0 + FLIGHT_S,
  plusFrom: 11.4 + PLUS_EXTRA,
  /** Il chip della ricorrenza si apre nel calendario dei giovedì; titolo «05 I GIOVEDÌ DOPO». */
  montageFrom: 12.8 + C5B_EXTRA,
  /** Prima prenotazione spiegata: avatar, richiesta, volo, controllo del calendario, «Senza chiamare», fine della casella specchio. */
  exAvatar: 16.8 + K,
  exAsk: 18.6 + K,
  exFly: 20.5 + K,
  exCheck: 20.5 + K + FLIGHT_S,
  exNotice: 23.1 + K + FLIGHT_S,
  exNoCall: 24.6 + K,
  exMirrorEnd: 25.5 + K,
  /** Prenotazioni L1..L8 (L1 = la spiegata, senza telefonata). */
  landings: [23.1, 28.1, 29.3, 30.3, 31.1, 31.77, 32.27, 32.67].map((x) => x + K),
  rainFrom: 34.8 + K,
  rainTo: 37.8 + K,
  fadeEnd: 38.0 + K,
  tgOff: 38.4 + K,
  sad: 38.7 + K,
  lostLabel: 39.2 + K,
  length: 43.6 + K,
};

/** Tenuta dello stato vuoto della chat dopo l'avvio dell'app (= S2.from - S1b.to). */
export const EMPTY_HOLD = 4.6;
/** c0 resta: la chat vuota si ferma 2.4 s in piu, da S2 in poi tutto slitta. */
const C0_EXTRA = 2.4;

export function buildTimeline(d: Durations) {
  const H = C0_EXTRA;
  const S1 = { from: 0, to: 3.5 };
  const S1b = { from: 3.5, to: 7.4 };
  const S2 = { from: 9.6 + H, to: 25.6 + H };
  const S3 = { from: 25.6 + H, to: 36.6 + H };
  const a = S3.to; // inizio S4: risposta

  const line = {} as Record<LineId, { start: number; end: number }>;
  let prevEnd = a + 0.8;
  for (const id of LINE_ORDER) {
    const start = id === LINE_ORDER[0] ? a + 0.8 : prevEnd + GAPS[id];
    line[id] = { start, end: start + d[id] };
    prevEnd = line[id].end;
  }
  const hangup = prevEnd + 0.4;
  const s4End = hangup + 1.3;
  const S4 = { from: a, to: s4End };
  const T = s4End;
  const S5 = { from: T, to: T + S5_AT.length };
  const S6 = { from: S5.to, to: S5.to + 5.0 };
  const total = S6.to;
  const at5 = (k: Exclude<keyof typeof S5_AT, "landings">) => T + S5_AT[k];

  // avvio dell'app (S1b)
  const launch = { show: 3.5, shown: 3.9, tap: 5.0, zoomFrom: 5.2, zoomTo: 5.7, splashTo: 6.5, chatTo: 6.9 };

  const ringFrom = 29.2 + 2.4 + 0.0;
  const bursts: number[] = [];
  for (let x = ringFrom; x < a - 0.4; x += 1.2) bursts.push(x);
  const s3 = {
    results: 26.1 + H,
    flightWa: 28.2 + H,
    flightTg: 28.2 + H + 4 / FPS,
    flightCall: 28.2 + H + 8 / FPS,
    morphIn: 28.9 + H,
    cardWa: 28.95 + H,
    cardTg: 29.1 + H,
    progress: 31.2 + H,
    ringFrom,
    bursts,
    tapNo: 33.8 + H,
    flightNo: 34.2 + H,
    roggiaUnavail: 35.1 + H,
  };
  const s4 = { answer: a, answered: a + 0.4, morphOut: a + 0.2, hangup };

  const ledger = { show: 32.2 + H, firstFlip: 32.6 + H, sadAt: at5("sad") };
  const rec = { propose: line.J1c.start + 1.2, save: line.J2.start + 0.4, fadeAt: at5("fadeEnd") };
  const montage = {
    from: at5("montageFrom"),
    landings: S5_AT.landings.map((x) => T + x),
    ex: { avatar: at5("exAvatar"), ask: at5("exAsk"), fly: at5("exFly"), check: at5("exCheck"), notice: at5("exNotice"), noCall: at5("exNoCall"), mirrorEnd: at5("exMirrorEnd") },
    /** Istanti del contatore: arrivo spiegato, poi le sette veloci. */
    counts: [at5("exNotice"), ...S5_AT.landings.slice(1).map((x) => T + x)],
  };
  const rain = { from: at5("rainFrom"), dur: S5_AT.rainTo - S5_AT.rainFrom };

  // chat (secondi assoluti)
  const chat = {
    typeFrom: 10.8 + H,
    typeTo: 14.2 + H,
    send: 14.6 + H,
    joker1: 16.6 + H,
    summary: 18.2 + H,
    tap: 22.4 + H,
    joker2: 23.6 + H,
    results: s3.results,
    sent: s3.progress,
    roggiaUnavail: s3.roggiaUnavail,
    pillBooked: at5("booked"),
    airUnavail: at5("airUnavail"),
    joker4: at5("joker4"),
    confirm: at5("confirm"),
  };

  const flights: FlightDef[] = [
    { from: "player", to: "joker", start: 14.9 + H, kind: "msg" },
    { from: "joker", to: "mWa", start: s3.flightWa, kind: "wa" },
    { from: "joker", to: "mTg", start: s3.flightTg, kind: "tg" },
    { from: "joker", to: "mCall", start: s3.flightCall, kind: "call" },
    { from: "mWa", to: "joker", start: s3.flightNo, kind: "no" },
    { from: "mCall", to: "joker", start: at5("checkOut"), kind: "check" },
    { from: "joker", to: "player", start: at5("checkIn"), kind: "check" },
    { from: "joker", to: "mCall", start: at5("noticeFlight"), kind: "notice" },
    // prenotazione spiegata: l'avviso al gestore parte insieme alla risposta all'avatar (nessuna telefonata)
    { from: "joker", to: "mCall", start: S5_AT.landings[0] + T, kind: "notice" },
  ];

  const captions: CaptionDef[] = [
    { from: 3.9, to: 7.0, lines: TEXT.captions.open },
    { from: 7.7, to: 11.3, lines: TEXT.captions.c0 },
    { from: 10.0 + H, to: 14.4 + H, lines: TEXT.captions.c1 },
    { from: 19.2 + H, to: 22.6 + H, lines: TEXT.captions.c2 },
    { from: 27.2 + H, to: 32.6 + H, lines: TEXT.captions.c3a },
    { from: 33.0 + H, to: 36.4 + H, lines: TEXT.captions.c3b },
    { from: T + 2.8, to: T + 7.8, lines: TEXT.captions.c5a },
    { from: T + 8.2, to: T + 8.2 + 3.4 + C5B_EXTRA, lines: TEXT.captions.c5b },
    { from: T + 14.0 + C5B_EXTRA, to: T + 17.4 + C5B_EXTRA + C5M1_EXTRA, lines: TEXT.captions.c5m1 },
    { from: T + 17.8 + K, to: T + 21.2 + K, lines: TEXT.captions.c5m2 },
    { from: T + 21.9 + K, to: T + 26.9 + K, lines: TEXT.captions.c5m3 },
    { from: T + 27.3 + K, to: at5("rainTo") - 0.2, lines: TEXT.captions.c5m4 },
    { from: T + 39.8 + K, to: T + 43.1 + K, lines: TEXT.captions.c5c },
  ];
  LINE_ORDER.forEach((id, i) => {
    const l = LINES[id];
    const next = i + 1 < LINE_ORDER.length ? line[LINE_ORDER[i + 1]].start - 0.1 : Infinity;
    const to = Math.min(Math.max(line[id].end + 0.25, line[id].start + 1.2), next);
    captions.push({ from: line[id].start, to, lines: l.caption, label: SPEAKER_LABEL[l.speaker] });
  });

  const sfx: SfxCue[] = [
    { id: "tap", at: launch.tap, vol: 0.45 },
    { id: "whoosh", at: launch.zoomFrom, vol: 0.4 },
    { id: "typing", at: chat.typeFrom, vol: 0.35 },
    { id: "typing", at: chat.typeFrom + 1.7, vol: 0.35, cut: chat.typeTo },
    { id: "pop", at: chat.joker1, vol: 0.4 },
    { id: "pop", at: chat.summary, vol: 0.4 },
    { id: "tap", at: chat.tap, vol: 0.45 },
    { id: "pop", at: chat.joker2, vol: 0.4 },
    { id: "pop", at: chat.results, vol: 0.4 },
    { id: "message", at: s3.cardWa, vol: 0.4 },
    { id: "message", at: s3.cardTg, vol: 0.4 },
    { id: "tap", at: s3.tapNo, vol: 0.45 },
    ...s3.bursts.map((b, i) => ({ id: "vibration", at: b, vol: i < 2 ? 0.45 : 0.3 })),
    ...s3.bursts.filter((_, i) => i % 2 === 0).map((b, i, arr) => ({ id: "ring", at: b, vol: i === 0 ? 0.4 : 0.28, ...(i === arr.length - 1 ? { cut: a } : {}) })),
    { id: "answer", at: a, vol: 0.45 },
    { id: "hangup", at: hangup, vol: 0.4 },
    { id: "success", at: chat.pillBooked, vol: 0.45 },
    { id: "pop", at: chat.joker4, vol: 0.4 },
    { id: "pop", at: chat.confirm, vol: 0.4 },
    { id: "pop", at: rec.save, vol: 0.4 },
    { id: "pop", at: at5("plusFrom"), vol: 0.4 },
    { id: "coins", at: at5("rainFrom"), vol: 0.45 },
    ...montage.landings.map((x, i) => ({ id: "booking", at: x, vol: 0.38 + (0.12 * i) / 7, rate: 1 + (0.26 * i) / 7, cut: x + 0.4 })),
    { id: "pop", at: at5("montageFrom"), vol: 0.4 },
    { id: "pop", at: montage.ex.ask, vol: 0.4 },
    { id: "whoosh", at: montage.ex.fly, vol: 0.4 },
    { id: "message", at: montage.ex.check, vol: 0.4 },
    { id: "pop", at: montage.ex.notice, vol: 0.4 },
    { id: "pop", at: montage.ex.noCall, vol: 0.4 },
    { id: "whoosh", at: montage.landings[1] - 24 / FPS, vol: 0.2 },
    { id: "whoosh", at: montage.landings[2] - 24 / FPS, vol: 0.2 },
    { id: "wah", at: at5("sad"), vol: 0.3 },
    ...flights.map((f) => ({ id: "whoosh", at: f.start, vol: 0.4 })),
  ];

  // volume musica: segmenti con livello ridotto
  const musicSegs = [
    { from: s3.ringFrom, to: a, level: 0.25 },
    { from: line[LINE_ORDER[0]].start, to: hangup, level: 0.1 },
    { from: at5("montageFrom"), to: at5("rainFrom"), level: 0.4 },
  ];

  return { S1, S1b, S2, S3, S4, S5, S6, T, total, launch, s3, s4, ledger, rec, montage, rain, line, chat, flights, captions, sfx, musicSegs };
}
export type Timeline = ReturnType<typeof buildTimeline>;

/** Segue una serie di tratti a livello costante: rampa in discesa di 0.3 s prima del cambio, in salita di 0.5 s dopo. */
function stepped(t: number, base: number, segs: { from: number; to: number; level: number }[]): number {
  let v = base;
  for (const s of segs) {
    let x = base;
    if (t >= s.from - 0.3 && t < s.from) x = base + (s.level - base) * ((t - (s.from - 0.3)) / 0.3);
    else if (t >= s.from && t <= s.to) x = s.level;
    else if (t > s.to && t < s.to + 0.5) x = s.level + (base - s.level) * ((t - s.to) / 0.5);
    v = Math.min(v, x);
  }
  return v;
}

/** Volume musica (0.5 base, 0.25 squillo, 0.10 voci; rampe 300 ms giu, 500 ms su; dissolvenza finale 2.0 s). */
export function musicVolume(t: number, tl: Timeline): number {
  const fade = Math.min(1, Math.max(0, (tl.total - t) / 2.0));
  return stepped(t, 0.5, tl.musicSegs) * fade;
}

/** Volume del fruscio delle pagine (parte da 19.0 e dura fino alla fine): tabella di SPEC §D. */
export function pagesVolume(t: number, tl: Timeline): number {
  const T = tl.T;
  const L = tl.ledger.show;
  const lerp = (x: number, x0: number, x1: number, v0: number, v1: number) => v0 + (v1 - v0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
  const m0 = tl.line[LINE_ORDER[0]].start;
  const hang = tl.s4.hangup;
  // livello e, con rampa, passaggio al successivo: [da, livello]
  const marks: [number, number][] = [
    [L, 0],
    [L + 0.3, 0.3],
    [m0 - 0.3, 0.3],
    [m0, 0.1],
    [hang, 0.1],
    [hang + 0.5, 0.22],
    [T + S5_AT.montageFrom - 0.3, 0.22],
    [T + S5_AT.montageFrom, 0.18],
    [T + S5_AT.rainFrom - 0.3, 0.18],
    [T + S5_AT.rainFrom, 0.1],
    [T + S5_AT.rainTo, 0.1],
    [T + S5_AT.rainTo + 0.4, 0.22],
    [T + S5_AT.sad - 0.3, 0.22],
    [T + S5_AT.sad, 0.2],
    [T + S5_AT.sad + 1.2 - 0.3, 0.2],
    [T + S5_AT.sad + 1.2, 0.32],
    [tl.S6.from, 0.32],
    [tl.S6.from + 0.5, 0.35],
  ];
  let v = 0;
  if (t < marks[0][0]) v = 0;
  else if (t >= marks[marks.length - 1][0]) v = marks[marks.length - 1][1];
  else {
    for (let i = 0; i < marks.length - 1; i++) {
      if (t >= marks[i][0] && t < marks[i + 1][0]) v = lerp(t, marks[i][0], marks[i + 1][0], marks[i][1], marks[i + 1][1]);
    }
  }
  const tail = Math.min(1, Math.max(0, (tl.total - t) / 0.6));
  return v * tail;
}

/** Istanti dei giri di pagina del libro mastro: ciclo 0.9/1.1/0.8/1.2 s, poi 1.3 s fissi da quando il gestore e triste. */
export function ledgerFlips(tl: Timeline): number[] {
  const out: number[] = [];
  const cycle = [0.9, 1.1, 0.8, 1.2];
  let t = tl.ledger.firstFlip;
  let i = 0;
  while (t < tl.total && out.length < 200) {
    out.push(t);
    t += t >= tl.ledger.sadAt ? 1.3 : cycle[i++ % 4];
  }
  return out;
}
