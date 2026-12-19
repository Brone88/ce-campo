// Video «Per chi gioca» (Trello #138): testi propri, tempi e montaggio. Una sola fonte: scene e componenti leggono da qui e da script-common.ts.
// Regole di ritmo (SPEC «Ritmo»): una cosa alla volta; ogni didascalia resta ~2 s + 0.04 s a carattere.
import { CaptionDef, DEFAULT_DURATIONS, Durations, FLIGHT_S, FPS, FlightDef, LINES, LineId, SPEAKER_LABEL, SfxCue, TEXT as COMMON, musicVolumeOf } from "./script-common";

export const TEXT = {
  ...COMMON,
  steps: ["01 DICI LA PARTITA", "02 IL JOKER CHIEDE AI CAMPI", "03 I GESTORI RISPONDONO", "04 PRENOTATO", "05 ANCHE DA WHATSAPP"],
  pills: { received: "Richiesta ricevuta", busy: "Occupato" },
  captions: {
    open: ["C'è Campo: per organizzare il calcetto."],
    c0: ["Il Joker ti trova il campo e lo prenota per te."],
    c1: ["Scrivi al Joker", "quando e come vuoi giocare."],
    c2: ["Lui propone i campi: controlli e dai il via."],
    c3a: ["Il Joker chiede a tre strutture insieme:", "ognuno riceve la richiesta dove preferisce."],
    c5a: ["Tre Pioppi ha detto sì: il campo è prenotato.", "La conferma ti arriva in chat."],
    cw1: ["Hai collegato WhatsApp?", "La prossima partita la chiedi da lì."],
    cw2: ["Il Joker ti risponde lì:", "dici sì e parte la ricerca."],
    cw3: ["Prenotato, senza aprire l'app."],
  },
  /** Schermata «Come ti contattiamo» (stessi testi delle chiavi `account.*` della PWA). */
  channelsScreen: {
    back: "Torna all’account",
    heading: "LE TUE COMUNICAZIONI",
    title: "Il tuo agente, dove vuoi tu.",
    lede: "Scegli il tuo canale principale per gli aggiornamenti.",
    cards: [
      { kind: "wa", name: "WhatsApp", status: "Collegato", primary: "✓ Canale principale" },
      { kind: "tg", name: "Telegram", status: "Da collegare", action: "Collega Telegram", full: true },
      { kind: "email", name: "Email", status: "Collegato", action: "Usa come principale", full: false },
    ],
  },
  /** Chat in stile WhatsApp (S5w): solo il glifo, nessun marchio. Testi del servizio: `LINK_REPLY.ok`, `renderForText`, `player.booked`. */
  wa: {
    title: COMMON.logo,
    sub: "Il Joker",
    typing: "sta scrivendo…",
    placeholder: "Messaggio",
    clock: "12:31",
    days: { before: "Ieri", today: "Oggi" },
    linked: { text: "Account WhatsApp collegato correttamente! Ora puoi usare C'è Campo da questa chat.", time: "21:14" },
    ask: { text: "Calcetto martedì alle 20?", time: "12:31" },
    recap: {
      time: "12:31",
      lines: [
        "Ecco cosa cerco.",
        "Prima di partire: Martedì · 20:00–21:30 · Calcetto 5 · 90 minuti",
        ...COMMON.summary.structures.map((s, i) => `• ${s.name} (${i === 0 ? COMMON.summary.firstLabel : COMMON.summary.otherLabel} · ${s.meta})`),
        "Sono in ordine di preferenza.",
        "Prenoto subito la prima che ha posto. Va bene?",
        "Dimmi sì e parto. Se per le altre preferisci decidere tu, scrivimi «manuale».",
      ],
    },
    yes: { text: "Sì", time: "12:32" },
    verifying: { text: "Sto verificando…", time: "12:32" },
    booked: { time: "12:38", lines: ["Campo prenotato! #CC-9T2R", "Polisportiva Tre Pioppi · Campo B, martedì alle 20:00 (fino alle 21:30)", "Buona partita!"] },
  },
} as const;

/** Ordine delle battute della chiamata (si entra a chiamata già iniziata: niente presentazione). */
export const LINE_ORDER: LineId[] = ["J1b", "M1", "J2p"];
/** Pausa prima di ogni battuta (s). */
export const GAPS: Partial<Record<LineId, number>> = { J1b: 0, M1: 0.7, J2p: 0.6 };
/** Il timer della pill parte da qui: la chiamata è già iniziata. */
export const CALL_TIMER_START = 7;

/** Tenuta dello stato vuoto della chat dopo l'avvio dell'app. */
const H = 2.4;

/** Offset dei momenti di S5 rispetto all'inizio della scena (T). */
export const S5_AT = {
  checkOut: 0.5,
  checkIn: 0.5 + FLIGHT_S,
  booked: 1.9,
  airUnavail: 2.9,
  joker4: 3.8,
  confirm: 5.2,
  length: 8.0,
};

/** Offset dei momenti di S5w («05 ANCHE DA WHATSAPP») rispetto all'inizio della scena (W = S5.to). */
export const S5W_AT = {
  channelsIn: 0.0,
  badge: 0.9,
  toChat: 2.4,
  typeFrom: 3.0,
  typeTo: 5.1,
  send: 5.4,
  recap: 6.6,
  yesFrom: 9.0,
  yesTo: 9.2,
  yesSend: 9.4,
  flightsOut: 9.6,
  verifying: 10.6,
  checkOut: 10.8,
  checkIn: 10.8 + FLIGHT_S,
  booked: 12.3,
  length: 15.7,
};

export function buildTimeline(dIn: Durations) {
  const d = { ...DEFAULT_DURATIONS, ...dIn } as Record<LineId, number>;
  const S1 = { from: 0, to: 3.5 };
  const S1b = { from: 3.5, to: 12.0 };
  const S2 = { from: 9.6 + H, to: 25.6 + H }; // 12.0 -> 28.0
  const S3 = { from: S2.to, to: S2.to + 8.0 };
  const a = S3.to; // inizio S4: risposta

  const line = {} as Record<LineId, { start: number; end: number }>;
  let prevEnd = a + 0.8;
  for (const id of LINE_ORDER) {
    const start = id === LINE_ORDER[0] ? a + 0.8 : prevEnd + (GAPS[id] ?? 0);
    line[id] = { start, end: start + d[id] };
    prevEnd = line[id].end;
  }
  const hangup = prevEnd + 0.4;
  const S4 = { from: a, to: hangup + 0.8 };
  const T = S4.to;
  const S5 = { from: T, to: T + S5_AT.length };
  const S5w = { from: S5.to, to: S5.to + S5W_AT.length };
  const W = S5w.from;
  const S6 = { from: S5w.to, to: S5w.to + 4.5 };
  const total = S6.to;
  const at5 = (k: keyof typeof S5_AT) => T + S5_AT[k];
  const atW = (k: keyof typeof S5W_AT) => W + S5W_AT[k];
  /** Tempi assoluti di S5w. */
  const wa = {
    channelsIn: atW("channelsIn"), badge: atW("badge"), toChat: atW("toChat"), typeFrom: atW("typeFrom"), typeTo: atW("typeTo"), send: atW("send"),
    recap: atW("recap"), yesFrom: atW("yesFrom"), yesTo: atW("yesTo"), yesSend: atW("yesSend"), verifying: atW("verifying"), booked: atW("booked"),
    /** Durata di dissolvenza e scorrimento fra i tre strati del telefono; anticipo di montaggio; coda del montaggio di Canali; ritardo di «sta scrivendo…» dopo l'invio. */
    fade: 0.4, mountLead: 0.1, channelsTail: 0.5, typingLag: 0.1,
  };

  // avvio dell'app (S1b)
  const launch = { show: 3.5, shown: 3.9, tap: 5.0, zoomFrom: 5.2, zoomTo: 5.7, splashTo: 6.5, chatTo: 6.9 };

  const s0 = S3.from;
  const ringFrom = s0 + 3.0;
  const bursts: number[] = [];
  for (let x = ringFrom; x < a - 0.4; x += 1.2) bursts.push(x);
  const flightAt = s0 + 2.0;
  const s3 = {
    nodes: s0 + 0.5, // compaiono i tre gestori
    results: s0 + 0.5,
    flightWa: flightAt,
    flightTg: flightAt + 4 / FPS,
    flightCall: flightAt + 8 / FPS,
    /** Le richieste arrivano: pill «Richiesta ricevuta» / squillo. */
    arrive: flightAt + FLIGHT_S,
    morphIn: flightAt + 0.7,
    progress: s0 + 3.0,
    ringFrom,
    bursts,
    tapNo: s0 + 5.4,
    flightNo: s0 + 5.5,
    roggiaUnavail: s0 + 6.3,
  };
  const s4 = { answer: a, answered: a + 0.4, morphOut: a + 0.2, hangup };

  // titoli dei passi: 02->03 al tocco della Roggia, 03->04 a «Prenotato»
  const steps = [
    { from: S2.from, to: S2.to, text: TEXT.steps[0] },
    { from: S3.from, to: s3.tapNo, text: TEXT.steps[1] },
    { from: s3.tapNo, to: at5("booked"), text: TEXT.steps[2] },
    { from: at5("booked"), to: S5.to, text: TEXT.steps[3] },
    { from: S5.to, to: S5w.to, text: TEXT.steps[4] },
  ];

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
    // S5w: dal giocatore su WhatsApp
    { from: "player", to: "joker", start: wa.send + 0.1, kind: "wa" },
    { from: "joker", to: "mWa", start: atW("flightsOut"), kind: "wa", small: true },
    { from: "joker", to: "mTg", start: atW("flightsOut") + 4 / FPS, kind: "tg", small: true },
    { from: "joker", to: "mCall", start: atW("flightsOut") + 8 / FPS, kind: "call", small: true },
    { from: "mCall", to: "joker", start: atW("checkOut"), kind: "check" },
    { from: "joker", to: "player", start: atW("checkIn"), kind: "check" },
  ];

  const captions: CaptionDef[] = [
    { from: 3.9, to: 7.0, lines: TEXT.captions.open },
    { from: 7.7, to: 11.3, lines: TEXT.captions.c0 },
    { from: 10.0 + H, to: 14.4 + H, lines: TEXT.captions.c1 },
    { from: 19.2 + H, to: 22.6 + H, lines: TEXT.captions.c2 },
    { from: s0 + 1.4, to: s0 + 6.8, lines: TEXT.captions.c3a },
    { from: T + 2.2, to: T + 7.6, lines: TEXT.captions.c5a },
    { from: W + 0.5, to: W + 5.0, lines: TEXT.captions.cw1 },
    { from: W + 6.6, to: W + 10.8, lines: TEXT.captions.cw2 },
    { from: W + 12.3, to: W + 15.5, lines: TEXT.captions.cw3 },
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
    { id: "tap", at: s3.tapNo, vol: 0.45 },
    ...bursts.map((b, i) => ({ id: "vibration", at: b, vol: i < 2 ? 0.45 : 0.3 })),
    ...bursts.filter((_, i) => i % 2 === 0).map((b, i, arr) => ({ id: "ring", at: b, vol: i === 0 ? 0.4 : 0.28, ...(i === arr.length - 1 ? { cut: a } : {}) })),
    { id: "answer", at: a, vol: 0.45 },
    { id: "hangup", at: hangup, vol: 0.4 },
    { id: "success", at: chat.pillBooked, vol: 0.45 },
    { id: "pop", at: chat.joker4, vol: 0.4 },
    { id: "pop", at: chat.confirm, vol: 0.4 },
    ...flights.filter((f) => !f.small).map((f) => ({ id: "whoosh", at: f.start, vol: 0.4 })),
    // S5w
    { id: "pop", at: wa.badge, vol: 0.35 },
    { id: "whoosh", at: wa.toChat, vol: 0.4 },
    { id: "typing", at: wa.typeFrom, vol: 0.35, cut: wa.typeTo },
    { id: "message", at: wa.recap, vol: 0.3 },
    { id: "message", at: wa.verifying, vol: 0.3 },
    { id: "tap", at: wa.send, vol: 0.4 },
    { id: "tap", at: wa.yesSend, vol: 0.4 },
    { id: "success", at: wa.booked, vol: 0.4 },
  ];

  // volume musica: segmenti con livello ridotto (squillo 0.25, voci 0.10)
  const musicSegs = [
    { from: s3.ringFrom, to: a, level: 0.25 },
    { from: line[LINE_ORDER[0]].start, to: hangup, level: 0.1 },
  ];

  return { S1, S1b, S2, S3, S4, S5, S5w, S6, T, W, wa, stageTo: S5w.to, total, launch, s3, s4, steps, line, chat, flights, captions, sfx, musicSegs };
}
export type Timeline = ReturnType<typeof buildTimeline>;

export const musicVolume = (t: number, tl: Timeline) => musicVolumeOf(t, tl.total, tl.musicSegs);
export { FPS };
