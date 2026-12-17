// Video «Per i gestori» (Trello #138, SCENEGGIATURA-gestore con «Revisione registro»): testi propri, tempi e montaggio.
// Una sola fonte: scene e componenti leggono da qui e da script-common.ts. Date vere del 2027: oggi lunedì 4 gennaio, prima partita giovedì 7.
// Ritmo (SPEC «Ritmo»): una cosa alla volta; ogni didascalia resta ~2 s + 0.04 s a carattere.
import { CaptionDef, DEFAULT_DURATIONS, Durations, FLIGHT_S, FPS, FlightDef, LINES, LineId, SPEAKER_LABEL, SfxCue, TEXT as COMMON, musicVolumeOf } from "./script-common";

export type CellState = "unknown" | "open" | "service" | "external" | "move" | "closed" | "conflict";

export const TEXT = {
  ...COMMON,
  open: { eyebrow: "PER CHI GESTISCE I CAMPI", hero: ["Meno risposte da dare.", "Più campi pieni."] },
  closing: { lead: "Al calendario pensa il ", accent: "Joker." },
  steps: ["01 ARRIVA UNA RICHIESTA", "02 IL GESTORE DELEGA", "03 I GIOVEDÌ DOPO", "04 ANCHE DAL CALENDARIO"],
  captions: {
    s0: ["Il vecchio modo: a ogni richiesta", "si sfoglia il registro."],
    s0b: ["Intanto le richieste si accumulano:", "c'è chi si stanca di aspettare."],
    s1b: ["Con C'è Campo: due centri sportivi,", "il calendario in un'app."],
    s2a: ["Il Joker chiede a ogni struttura", "sul canale che ha scelto."],
    s2b: ["La Roggia risponde nell'app: occupato."],
    s4a1: ["Il Campo B ora è disponibile ogni giovedì sera."],
    s4a2: ["Nuova richiesta: il Joker prenota subito,", "senza chiedere niente al gestore."],
    s4b: ["Alla Roggia, intanto,", "ogni richiesta aspetta una risposta."],
    s4c: ["Ai Tre Pioppi i giovedì si riempiono da soli."],
    s4d: ["Chi segna gli orari disponibili", "non deve più rispondere a ogni richiesta."],
    s5a: ["Basta dirlo una volta: a voce, in chat", "o con un gesto sul calendario."],
    s5b: ["E le partite arrivano da sole."],
  },
  ledger: { eyebrow: "IL VECCHIO MODO", name: "L'Airone", book: { title: "REGISTRO", sub: "PRENOTAZIONI" }, waiting: (n: number) => (n === 1 ? "1 giocatore in attesa" : `${n} giocatori in attesa`) },
  requests: {
    title: "Richieste dei giocatori",
    labels: ["gio 7 · 21:00", "gio 14 · 21:00", "ven 8 · 21:00", "gio 21 · 21:00", "sab 9 · 18:30", "gio 28 · 21:00", "gio 4 · 21:00", "gio 11 · 21:00", "dom 10 · 20:00", "gio 18 · 21:00", "gio 25 · 21:00", "mar 12 · 20:00"],
  },
  labels: { replies: (n: number) => `Risposte date: ${n}`, win: (n: number) => (n === 1 ? "+1 partita" : `+${n} partite`), noAsk: "Senza chiedere" },
  chip: { dashed: ["Ogni gio · 21:00–22:30", "fino al 31/3"], full: "Ogni gio · 21:00–22:30 · fino al 31/3" },
  replies: ["Un attimo che controllo.", "Non sono in sede al momento.", "Aspetta che guardo sul registro.", "Ti faccio sapere."],
  bubbles: {
    ledger0: "C'è campo giovedì alle 21?",
    queue: ["C'è campo venerdì?", "E sabato alle 18?", "Domenica sera?"],
  },
  dialog: {
    structure: "Centro Sportivo La\u00a0Roggia\u00a0·\u00a0Campo\u00a01", // spazi non separabili: niente «·» da solo a fine riga
    dates: ["7 gennaio · 21:00–22:30", "8 gennaio · 21:00–22:30", "9 gennaio · 18:30–20:00", "10 gennaio · 20:00–21:30"],
    busy: [
      { from: "07/01/2027 21:00", to: "07/01/2027 22:30" },
      { from: "", to: "" },
      { from: "09/01/2027 18:30", to: "09/01/2027 20:00" },
    ],
  },
  incoming: { name: "Il Joker", sub: "C'è Campo" },
  tag: { external: "Esterno", booked: "Prenotato", open: "Disponibile" },
  notif: {
    structure: "Polisportiva Tre Pioppi · Campo B",
    rows: [
      { badge: "07 GEN", sub: "Luca Ferrari · 7 gennaio · 21:00–22:30" },
      { badge: "14 GEN", sub: "Giulia Marchetti · 14 gennaio · 21:00–22:30" },
      { badge: "21 GEN", sub: "Andrea Colombo · 21 gennaio · 21:00–22:30" },
      { badge: "28 GEN", sub: "Sara Rinaldi · 28 gennaio · 21:00–22:30" },
      { badge: "04 FEB", sub: "Matteo Gallo · 4 febbraio · 21:00–22:30" },
      { badge: "11 FEB", sub: "Elena Fontana · 11 febbraio · 21:00–22:30" },
      { badge: "18 FEB", sub: "Davide Moretti · 18 febbraio · 21:00–22:30" },
      { badge: "25 FEB", sub: "Chiara Lombardi · 25 febbraio · 21:00–22:30" },
    ],
    /** Righe che entrano intere nello schermo (le ultime). */
    fit: 3,
  },
  selection: "17 h 30 min",
  week: ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"],
} as const;

/** Voce del giocatore al telefono (S0): fuori dalla chiamata col Joker. */
export const PLAYER_LINE: LineId = "P0";
/** Risposta de L'Airone, senza fiato (S0). */
export const AIRONE_LINE: LineId = "A0";
/** Mormorii de L'Airone mentre sfoglia il registro. */
export const AIRONE_MURMURS: LineId[] = ["A1", "A2"];
/** Ordine delle battute della chiamata (M2 tolta). */
export const LINE_ORDER: LineId[] = ["M0", "J1a", "J1b", "M1", "M1b", "J1c", "M1c", "J2"];
export const GAPS: Partial<Record<LineId, number>> = { M0: 0, J1a: 0.6, J1b: 0.4, M1: 0.7, M1b: 1.0, J1c: 0.6, M1c: 0.5, J2: 0.6 };

// ---------------------------------------------------------------- calendario (date vere)
export const MONDAYS = ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01", "2027-02-08", "2027-02-15", "2027-02-22"];
export const EXTENT = { from: 1080, to: 1380 }; // 18:00–23:00, dieci righe da mezz'ora
export const ROWS = 10;
export const dayIso = (week: number, day: number) => {
  const d = new Date(Date.UTC(2027, 0, 4 + 7 * week + day));
  return d.toISOString().slice(0, 10);
};
export const hhmmOf = (row: number) => {
  const m = EXTENT.from + 30 * (row - 1);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Evento di un campo: righe (da 1) e giorno (0 = lunedì) di una settimana; `steps` = stato dal momento `at`. Prima del primo passo sono celle «…». */
export interface Ev {
  week: number;
  day: number;
  row: number;
  rows: number;
  steps: { at: number; state: CellState }[];
}
export type PhoneId = "roggia" | "pioppi";

export interface DialogDef {
  open: number;
  date: string;
  kind: "no" | "yes";
  tap: number;
  /** Solo «no»: tocco su «Registra indisponibilità». */
  tapReg?: number;
  busy?: { from: string; to: string };
  close: number;
}
export interface TagDef {
  phone: PhoneId;
  at: number;
  to: number;
  week: number;
  day: number;
  row: number;
  text: string;
  /** Pill «Senza chiedere» sopra il cartellino, da questo istante. */
  extraAt?: number;
  /** Il cartellino sta sotto il blocco (e non sopra), per non coprire celle utili. */
  below?: boolean;
  /** Righe del blocco (per il cartellino sotto). */
  rows?: number;
}
export interface ToastDef {
  at: number;
  to: number;
  text: string;
}

export type ReqState = "new" | "ask" | "yes" | "no" | "auto";
/** Richiesta di un giocatore nel flusso sopra il Joker. */
export interface ReqDef {
  lane: PhoneId;
  label: string;
  /** Suono `pop` all'arrivo. */
  pop?: boolean;
  at: number;
  steps: { at: number; state: ReqState }[];
  /** Solo la prima: entra al centro e si sdoppia a `split`. */
  split?: number;
  leaveAt?: number;
}

export function buildTimeline(dIn: Durations) {
  const d = { ...DEFAULT_DURATIONS, ...dIn } as Record<LineId, number>;
  /** Il brano dura 103 s: seconda istanza dal secondo `switchAt` con dissolvenza incrociata di 2 s. */
  const music = { switchAt: 100, firstTo: 102, fade: 2 };
  const S1 = { from: 0, to: 3.5 };
  // ---- S0 «il vecchio modo» (a tutto schermo): squilla il telefono, il giocatore chiede, L'Airone arriva di corsa e senza fiato, risponde a voce, apre il registro, la fila cresce
  const ledger = {
    ringAt: 4.2,
    ringEnd: 5.35,
    askAt: 5.4,
    /** Fine della voce del giocatore (durata vera). */
    askEnd: 5.4 + d.P0,
    /** Passi di corsa subito dopo la voce; L'Airone entra di corsa (da fuori cornice, con rimbalzi) e resta senza fiato. */
    runAt: 5.4 + d.P0 + 0.3,
    arriveFrom: 5.4 + d.P0 + 0.9,
    arriveTo: 5.4 + d.P0 + 2.7,
    /** Fiatone: parte poco prima della fine della corsa, resta mentre parla (si smorza in `pantFade`). */
    pantAt: 5.4 + d.P0 + 2.5,
    pantEnd: 5.4 + d.P0 + 5.5,
    pantFade: 1.2,
    heaveHz: 1.8,
    heaveAmp: 0.065,
    /** Risponde a voce (durata vera di A0) dopo ~3 s fermo a ansimare: il suono del fiatone finisce prima della voce. */
    answerAt: 5.4 + d.P0 + 5.5,
    answerEnd: 5.4 + d.P0 + 5.5 + d.A0,
    /** Mormorii mentre sfoglia (A1, A2): mai insieme ad altre voci. */
    a1At: 5.4 + d.P0 + 5.5 + d.A0 + 0.4 + 1.6,
    a2At: 5.4 + d.P0 + 5.5 + d.A0 + 0.4 + 5.0,
    openAt: 5.4 + d.P0 + 5.5 + d.A0 + 0.4,
    /** Apertura: la copertina sfuma in `openFade`; il libro aperto compare dopo `openShow` e prende `openShowFade`. */
    openFade: 0.25,
    openShow: 0.22,
    openShowFade: 0.15,
    moodFade: 0.2,
    /** Risposte de L'Airone scritte in tempo reale: `replyCps` caratteri/s fino a `replyMax` s per riga (le risposte partono ogni ~1,8 s), esitazioni su spazi (`replySpace`) e punteggiatura (`replyPunct`), cursore fisso finché scrive; `sadGap` = dopo l'ultima risposta si abbatte. */
    replyCps: 12,
    replyMax: 1.7,
    sadGap: 0.2,
    replySpace: 1.8,
    replyPunct: 4,
    write1: 5.4 + d.P0 + 5.5 + d.A0 + 0.8,
    pen1: 5.4 + d.P0 + 5.5 + d.A0 + 1.2,
    pen2: 5.4 + d.P0 + 5.5 + d.A0 + 5.4,
    sweatAt: 5.4 + d.P0 + 2.0,
    sweatCycle: 0.9,
    sadAt: 0,
    fadeFrom: 0,
  };
  const S0 = { from: 3.5, to: ledger.openAt + 10.6 };
  ledger.fadeFrom = S0.to - 0.6;
  const typeDur = (text: string) => Math.min(text.length / ledger.replyCps, ledger.replyMax);
  const reply = (at: number, text: string) => ({ at, text, dur: typeDur(text) });
  /** Intervalli in cui L'Airone parla (bocca che si muove). */
  const talk: [number, number][] = [[ledger.answerAt, ledger.answerEnd], [ledger.a1At, ledger.a1At + d.A1], [ledger.a2At, ledger.a2At + d.A2]];
  /** Giocatori in fila: il primo è al telefono (slot 0, non esce); `reply` = risposta de L'Airone sotto il messaggio; `leaveAt` = si gira e se ne va dopo l'attesa. */
  const queue = [
    { at: ledger.askAt, slot: 0, text: TEXT.bubbles.ledger0, phone: true, reply: reply(ledger.openAt + 0.5, TEXT.replies[0]) },
    { at: ledger.openAt + 1.4, slot: 1, text: TEXT.bubbles.queue[0], reply: reply(ledger.openAt + 2.5, TEXT.replies[1]), leaveAt: ledger.openAt + 7.6 },
    { at: ledger.openAt + 3.2, slot: 2, text: TEXT.bubbles.queue[1], reply: reply(ledger.openAt + 4.3, TEXT.replies[2]) },
    { at: ledger.openAt + 5.0, slot: 3, text: TEXT.bubbles.queue[2], reply: reply(ledger.openAt + 6.1, TEXT.replies[3]), leaveAt: ledger.openAt + 8.6 },
  ] as { at: number; slot: number; text: string; phone?: boolean; reply: { at: number; text: string; dur: number }; leaveAt?: number }[];
  const lastReply = queue[queue.length - 1].reply;
  ledger.sadAt = lastReply.at + lastReply.dur + ledger.sadGap;

  // il vecchio modo, a tutto schermo: solo qui (S0 sopra)
  const S1b = { from: S0.to, to: S0.to + 5 };
  const S2 = { from: S1b.to, to: S1b.to + 9 };
  /** Tempi di S1b/S2 espressi come nella sceneggiatura (S2 parte a 13.7). */
  const s2 = (x: number) => S2.from + (x - 13.7);
  const a = S2.to; // risposta alla chiamata

  const line = {} as Record<LineId, { start: number; end: number }>;
  let prevEnd = a + 0.8;
  for (const id of LINE_ORDER) {
    const start = id === LINE_ORDER[0] ? a + 0.8 : prevEnd + (GAPS[id] ?? 0);
    line[id] = { start, end: start + d[id] };
    prevEnd = line[id].end;
  }
  const hangup = prevEnd + 0.4;
  const T4 = hangup + 1.25;
  /** Tempi dopo la chiamata: secondi della sceneggiatura (nominali, 1:02 = 62.0) riportati alla fine della chiamata. */
  const o = (x: number) => T4 + (x - 62.0);
  /** S5 senza la scena S4e (5 s in meno). */
  const o5 = (x: number) => o(x - 5.0);
  const S3 = { from: a, to: T4 };
  const S4a = { from: o(62), to: o(74.6) };
  const S4b = { from: o(74.6), to: o(79.2) };
  const S4c = { from: o(79.2), to: o(85.8) };
  const S4d = { from: o(85.8), to: o(91.1) };
  const S5 = { from: o(91.1), to: o5(106) };
  const S6 = { from: S5.to, to: S5.to + 4.5 };
  const total = S6.to;

  // ---- chiamata in arrivo: squillo e vibrazione dall'arrivo della richiesta
  const arrive = s2(14.8);
  const ringFrom = arrive + 0.1;
  const bursts: number[] = [];
  for (let x = ringFrom; x < a - 0.4; x += 1.2) bursts.push(x);
  const m1mid = (line.M1.start + line.M1.end) / 2;
  const call = { arrive, answer: a, answered: a + 0.4, pill: m1mid, hangup, ended: hangup + 1.0, ringFrom, bursts };

  // ---- prenotazione della chiamata
  const bookAt = line.M1.end + 0.15;
  const rec = { propose: line.J1c.start + 1.2, save: line.J2.start + 0.4 };

  // ---- giovedì dei Tre Pioppi: settimana (1..7), apertura «✓» e prenotazione «●»
  const LAND = [o(69.7), o(79.6), o(80.9), o(82.0), o(82.9), o(83.65), o(84.25)]; // w1..w7
  const OPEN = [o(62.8), ...LAND.slice(1).map((x) => x - 0.35)];
  const FLIP = [o(62.5), ...LAND.slice(1).map((x) => x - 0.35)];

  // ---- eventi per telefono
  const roggiaEv: Ev[] = [];
  const pioppiEv: Ev[] = [];
  for (let w = 0; w < 8; w++) {
    // la scuola calcio della Roggia: martedì e giovedì 18:00-19:00, ogni settimana
    roggiaEv.push({ week: w, day: 1, row: 1, rows: 2, steps: [{ at: 0, state: "external" }] });
    roggiaEv.push({ week: w, day: 3, row: 1, rows: 2, steps: [{ at: 0, state: "external" }] });
  }
  roggiaEv.push({ week: 0, day: 3, row: 7, rows: 3, steps: [{ at: s2(20.9), state: "external" }] });
  roggiaEv.push({ week: 0, day: 4, row: 7, rows: 3, steps: [{ at: o(77.4) + 0.2, state: "service" }] });
  roggiaEv.push({ week: 0, day: 5, row: 2, rows: 3, steps: [{ at: o(82.4) + 0.1, state: "external" }] });
  roggiaEv.push({ week: 0, day: 6, row: 5, rows: 3, steps: [{ at: o(84.8) + 0.2, state: "service" }] });
  const sel = { press: o5(97.2), release: o5(98.7), tap: o5(100.0), cols: 5, rowFrom: 3, rowTo: 9 };
  roggiaEv.push({ week: 1, day: 1, row: 5, rows: 3, steps: [{ at: sel.tap, state: "open" }, { at: o5(102.9), state: "service" }] });
  for (let dd = 0; dd < sel.cols; dd++)
    for (let r = sel.rowFrom; r <= sel.rowTo; r++) {
      if (dd === 1 && r >= 5 && r <= 7) continue;
      roggiaEv.push({ week: 1, day: dd, row: r, rows: 1, steps: [{ at: sel.tap, state: "open" }] });
    }
  for (let w = 0; w < 8; w++) {
    // occupazioni esterne ricorrenti dei Tre Pioppi: lunedì 20:00-21:30 e mercoledì 19:00-20:30
    pioppiEv.push({ week: w, day: 0, row: 5, rows: 3, steps: [{ at: 0, state: "external" }] });
    pioppiEv.push({ week: w, day: 2, row: 3, rows: 3, steps: [{ at: 0, state: "external" }] });
  }
  pioppiEv.push({ week: 0, day: 3, row: 7, rows: 3, steps: [{ at: bookAt, state: "service" }] });
  for (let w = 1; w <= 7; w++) pioppiEv.push({ week: w, day: 3, row: 7, rows: 3, steps: [{ at: OPEN[w - 1], state: "open" }, { at: LAND[w - 1], state: "service" }] });
  const weeksPioppi = [{ at: 0, w: 0 }, ...FLIP.map((at, i) => ({ at, w: i + 1 }))];
  const roggiaFlipTap = o5(96.3);
  const weeksRoggia = [{ at: 0, w: 0 }, { at: roggiaFlipTap + 0.1, w: 1 }];

  // ---- dialoghi «Verifica disponibilità» della Roggia
  const dialogs: DialogDef[] = [
    { open: s2(14.8), date: TEXT.dialog.dates[0], kind: "no", tap: s2(19.0), tapReg: s2(20.4), busy: TEXT.dialog.busy[0], close: s2(20.55) },
    { open: o(75.3), date: TEXT.dialog.dates[1], kind: "yes", tap: o(77.4), close: o(77.4) + 0.15 },
    { open: o(80.5), date: TEXT.dialog.dates[2], kind: "no", tap: o(81.6), tapReg: o(82.4), busy: TEXT.dialog.busy[2], close: o(82.4) + 0.15 },
    { open: o(83.7), date: TEXT.dialog.dates[3], kind: "yes", tap: o(84.8), close: o(84.8) + 0.15 },
  ];
  const toasts: ToastDef[] = [
    { at: s2(20.55), to: s2(22.9), text: "Calendario aggiornato" },
    { at: o(77.4) + 0.15, to: o(79.2), text: "Prenotazione effettuata" },
    { at: o(82.4) + 0.15, to: o(83.5), text: "Calendario aggiornato" },
    { at: o(84.8) + 0.15, to: o(86.8), text: "Prenotazione effettuata" },
    { at: sel.tap + 0.05, to: o5(102), text: "Orari segnati disponibili" },
  ];

  // ---- campanelle (numero), per telefono
  const bellRoggia = [
    { at: 0, n: 0 }, { at: s2(14.8), n: 1 }, { at: s2(20.55), n: 0 },
    { at: o(75.3), n: 1 }, { at: o(80.5), n: 2 }, { at: o(82.55), n: 1 }, { at: o(83.7), n: 2 }, { at: o5(102.9), n: 3 },
  ];
  const notifAt = o(85.2);
  const bellPioppi = [
    { at: 0, n: 0 }, { at: bookAt, n: 1 }, { at: LAND[0], n: 2 },
    ...LAND.slice(1).map((at, i) => ({ at, n: 3 + i })),
    { at: notifAt, n: 0 },
  ];
  const bellTap = o(84.9);

  const noAsk = { at: o(70.3), to: o(74.4) };
  const roggiaNoAsk = { at: o5(103.0), to: o5(105.6) };

  // ---- cartellini di cella
  const tags: TagDef[] = [
    { phone: "roggia", at: s2(20.9), to: s2(22.7), week: 0, day: 3, row: 7, text: `Gio 7 · 21:00–22:30 · ${TEXT.tag.external}` },
    { phone: "pioppi", at: bookAt, to: bookAt + 2.6, week: 0, day: 3, row: 7, text: `Gio 7 · 21:00–22:30 · ${TEXT.tag.booked}` },
    { phone: "pioppi", at: OPEN[0], to: LAND[0] - 0.3, week: 1, day: 3, row: 7, text: `Gio 14 · 21:00–22:30 · ${TEXT.tag.open}` },
    { phone: "pioppi", at: LAND[0], to: o(74.4), week: 1, day: 3, row: 7, text: `Gio 14 · 21:00–22:30 · ${TEXT.tag.booked}`, extraAt: noAsk.at },
    { phone: "roggia", at: o(77.5), to: o(79.1), week: 0, day: 4, row: 7, text: `Ven 8 · 21:00–22:30 · ${TEXT.tag.booked}` },
    { phone: "roggia", at: o(82.5), to: o(84.0), week: 0, day: 5, row: 2, text: `Sab 9 · 18:30–20:00 · ${TEXT.tag.external}` },
    { phone: "roggia", at: o(85.0), to: o(86.5), week: 0, day: 6, row: 5, text: `Dom 10 · 20:00–21:30 · ${TEXT.tag.booked}`, below: true, rows: 3 },
    ...["Gio 21", "Gio 28", "Gio 4", "Gio 11", "Gio 18", "Gio 25"].map((lab, i): TagDef => ({
      phone: "pioppi",
      at: LAND[i + 1],
      to: Math.min(LAND[i + 2] ?? Infinity, LAND[i + 1] + 1.0, notifAt - 0.3),
      week: i + 2,
      day: 3,
      row: 7,
      text: `${lab} · 21:00–22:30 · ${TEXT.tag.booked}`,
    })),
    { phone: "roggia", at: o5(102.9), to: o5(105.6), week: 1, day: 1, row: 5, text: `Mar 12 · 20:00–21:30 · ${TEXT.tag.booked}`, extraAt: roggiaNoAsk.at, below: true, rows: 3 },
  ];

  // ---- contatori: Pioppi (+N partite) e Roggia (+N, «Risposte date»)
  const winPioppi = [bookAt, LAND[0], ...LAND.slice(1)].map((at, i) => ({ at, n: i + 1 }));
  const winRoggia = [{ at: o(78.2), n: 1 }, { at: o(85.0), n: 2 }, { at: o5(102.9), n: 3 }];
  const repliesRoggia = [{ at: s2(21.1), n: 1 }, { at: o(78.2), n: 2 }, { at: o(82.6), n: 3 }, { at: o(85.0), n: 4 }];
  const repliesFade = o5(100.4);

  // ---- flusso «Richieste dei giocatori» sopra il Joker (a sinistra La Roggia: date varie; a destra i Tre Pioppi: sempre il giovedì)
  const L = TEXT.requests.labels;
  const q = (lane: PhoneId, label: number, at: number, steps: ReqDef["steps"], extra: Partial<ReqDef> = {}): ReqDef => ({ lane, label: L[label], at, steps, ...extra });
  const split = s2(14.2);
  const req0 = S2.from + 0.1;
  const requests: ReqDef[] = [
    q("roggia", 0, req0, [{ at: split, state: "ask" }, { at: dialogs[0].close, state: "no" }], { split, leaveAt: a, pop: true }),
    q("pioppi", 0, req0, [{ at: split, state: "ask" }, { at: bookAt, state: "yes" }], { split, leaveAt: o(66.3) }),
    q("pioppi", 1, o(67.2), [{ at: LAND[0], state: "auto" }], { pop: true }),
    q("roggia", 2, o(74.1), [{ at: dialogs[1].open, state: "ask" }, { at: dialogs[1].tap, state: "yes" }], { pop: true }),
    q("pioppi", 3, LAND[1] - 0.35, [{ at: LAND[1], state: "auto" }]),
    q("roggia", 4, o(79.65), [{ at: dialogs[2].open, state: "ask" }, { at: dialogs[2].close, state: "no" }]),
    q("pioppi", 5, LAND[2] - 0.35, [{ at: LAND[2], state: "auto" }]),
    q("pioppi", 6, LAND[3] - 0.35, [{ at: LAND[3], state: "auto" }]),
    q("pioppi", 7, LAND[4] - 0.35, [{ at: LAND[4], state: "auto" }]),
    q("roggia", 8, o(82.7), [{ at: dialogs[3].open, state: "ask" }, { at: dialogs[3].tap, state: "yes" }]),
    q("pioppi", 9, LAND[5] - 0.35, [{ at: LAND[5], state: "auto" }]),
    q("pioppi", 10, LAND[6] - 0.35, [{ at: LAND[6], state: "auto" }]),
    q("roggia", 11, o5(102.0), [{ at: o5(102.9), state: "auto" }], { pop: true }),
  ];
  /** Giovedì in montaggio: niente voli, un impulso lungo la linea Joker → Tre Pioppi. */
  const pulses = LAND.slice(1).map((at) => ({ to: "pioppi" as const, from: at - 0.3, at }));

  // ---- scena
  const chipAt = { dashed: rec.propose, full: rec.save };
  const rainFrom = o(85.8);
  const rain = { from: rainFrom, dur: 2.6 };
  const smile = { pioppi: [{ at: o(70.6), n: 1 }, { at: LAND[2], n: 2 }, { at: LAND[4], n: 3 }, { at: LAND[6], n: 4 }], roggia: o5(102.9) };

  // titoli dei passi
  const steps = [
    { from: S2.from, to: line.M1b.start, text: TEXT.steps[0] },
    { from: line.M1b.start, to: S4a.from, text: TEXT.steps[1] },
    { from: S4a.from, to: S5.from, text: TEXT.steps[2] },
    { from: S5.from, to: S6.from, text: TEXT.steps[3] },
  ];

  const flights: FlightDef[] = [
    { from: "joker", to: "roggia", start: arrive - FLIGHT_S, kind: "msg" },
    { from: "joker", to: "pioppi", start: arrive - FLIGHT_S, kind: "msg" },
    { from: "joker", to: "pioppi", start: o(69.0), kind: "notice" },
    { from: "joker", to: "roggia", start: o(74.6), kind: "msg" },
    { from: "joker", to: "roggia", start: o(79.8), kind: "msg" },
    { from: "joker", to: "roggia", start: o(83.0), kind: "msg" },
    { from: "joker", to: "roggia", start: o5(102.2), kind: "notice" },
  ];

  const captions: CaptionDef[] = [
    { from: ledger.askAt, to: ledger.runAt, lines: LINES[PLAYER_LINE].caption, label: SPEAKER_LABEL.player },
    { from: ledger.answerAt, to: ledger.answerEnd + 0.2, lines: LINES[AIRONE_LINE].caption, label: SPEAKER_LABEL.airone },
    { from: ledger.openAt, to: ledger.openAt + 4.0, lines: TEXT.captions.s0 },
    { from: ledger.openAt + 4.6, to: S0.to - 0.4, lines: TEXT.captions.s0b },
    { from: s2(8.9), to: s2(13.4), lines: TEXT.captions.s1b },
    { from: s2(14.3), to: s2(18.7), lines: TEXT.captions.s2a },
    { from: s2(19.1), to: s2(22.6), lines: TEXT.captions.s2b },
    { from: o(62.9), to: o(66.8), lines: TEXT.captions.s4a1 },
    { from: o(69.3), to: o(74.3), lines: TEXT.captions.s4a2 },
    { from: o(74.9), to: o(79.2), lines: TEXT.captions.s4b },
    { from: o(79.4), to: o(84.5), lines: TEXT.captions.s4c },
    { from: o(85.8), to: o(90.7), lines: TEXT.captions.s4d },
    { from: o5(96.9), to: o5(101.7), lines: TEXT.captions.s5a },
    { from: o5(102.4), to: o5(105.6), lines: TEXT.captions.s5b },
  ];
  LINE_ORDER.forEach((id, i) => {
    const l = LINES[id];
    const next = i + 1 < LINE_ORDER.length ? line[LINE_ORDER[i + 1]].start - 0.1 : Infinity;
    const to = Math.min(Math.max(line[id].end + 0.25, line[id].start + 1.2), next);
    captions.push({ from: line[id].start, to, lines: l.caption, label: SPEAKER_LABEL[l.speaker] });
  });

  // ---- suoni
  const sfx: SfxCue[] = [
    { id: "ring", at: ledger.ringAt, vol: 0.4, cut: ledger.ringEnd },
    { id: "run", at: ledger.runAt, vol: 0.55 },
    { id: "pant", at: ledger.pantAt, vol: 0.5, cut: ledger.answerAt - 0.1 },
    ...queue.map((q) => ({ id: "typing", at: q.reply.at, vol: 0.2, cut: q.reply.at + q.reply.dur })),
    ...queue.map((q) => ({ id: "message", at: q.reply.at + q.reply.dur, vol: 0.18 })),
    { id: "pen", at: ledger.pen1, vol: 0.4 },
    { id: "pen", at: ledger.pen2, vol: 0.25 },
    ...queue.slice(1).map((q) => ({ id: "pop", at: q.at, vol: 0.3 })),
    { id: "whoosh", at: arrive - FLIGHT_S, vol: 0.4 },
    { id: "message", at: arrive, vol: 0.25 },
    { id: "tap", at: dialogs[0].tap, vol: 0.45 },
    { id: "tap", at: dialogs[0].tapReg!, vol: 0.45 },
    { id: "pop", at: dialogs[0].close, vol: 0.4 },
    ...bursts.map((b, i) => ({ id: "vibration", at: b, vol: i < 2 ? 0.45 : 0.3 })),
    ...bursts.filter((_, i) => i % 2 === 0).map((b, i, arr) => ({ id: "ring", at: b, vol: i === 0 ? 0.4 : 0.28, ...(i === arr.length - 1 ? { cut: a } : {}) })),
    { id: "tap", at: a - 0.05, vol: 0.45 },
    { id: "answer", at: a, vol: 0.45 },
    { id: "hangup", at: hangup, vol: 0.4 },
    { id: "success", at: bookAt, vol: 0.3 },
    { id: "pop", at: bookAt + 0.05, vol: 0.4 },
    { id: "pop", at: rec.propose, vol: 0.4 },
    { id: "pop", at: rec.save, vol: 0.4 },
    // S4a
    { id: "tap", at: o(62.4), vol: 0.3 },
    { id: "pop", at: OPEN[0], vol: 0.4 },
    ...requests.filter((r) => r.pop).map((r) => ({ id: "pop", at: r.at, vol: 0.3 })),
    { id: "whoosh", at: o(69.0), vol: 0.4 },
    { id: "booking", at: LAND[0], vol: 0.38 },
    { id: "pop", at: noAsk.at, vol: 0.4 },
    // S4b e S4c: dialoghi della Roggia
    ...dialogs.slice(1).flatMap((dl) => [
      { id: "message", at: dl.open, vol: 0.25 },
      { id: "tap", at: dl.tap, vol: 0.3 },
      { id: "pop", at: dl.close, vol: 0.4 },
      ...(dl.tapReg ? [{ id: "tap", at: dl.tapReg, vol: 0.3 }] : []),
    ]),
    ...LAND.slice(1).map((x, i) => ({ id: "booking", at: x, vol: 0.38 + (0.12 * i) / 6, rate: 1 + (0.26 * i) / 6, cut: x + 0.4 })),
    { id: "tap", at: bellTap, vol: 0.3 },
    { id: "coins", at: rain.from, vol: 0.45 },
    // S5
    { id: "tap", at: roggiaFlipTap, vol: 0.45 },
    { id: "tap", at: sel.press, vol: 0.45 },
    { id: "tap", at: sel.tap, vol: 0.45 },
    { id: "pop", at: sel.release, vol: 0.4 },
    { id: "pop", at: sel.tap + 0.05, vol: 0.4 },
    { id: "whoosh", at: o5(102.2), vol: 0.4 },
    { id: "booking", at: o5(102.9), vol: 0.45 },
    { id: "pop", at: roggiaNoAsk.at, vol: 0.4 },
  ];

  // ---- musica e fruscio delle pagine: livelli per tratto
  const musicSegs = [
    { from: call.ringFrom, to: a, level: 0.25 },
    { from: line[LINE_ORDER[0]].start, to: hangup, level: 0.1 },
    { from: ledger.ringAt, to: ledger.answerEnd, level: 0.2 },
    { from: ledger.a1At, to: ledger.a1At + d.A1, level: 0.3 },
    { from: ledger.a2At, to: ledger.a2At + d.A2, level: 0.3 },
    { from: S4a.from, to: S4d.to, level: 0.4 },
  ];
  const pagesMarks: [number, number][] = [[ledger.openAt, 0], [ledger.openAt + 0.4, 0.32], [S0.to - 0.6, 0.32], [S0.to, 0]];

  return {
    S1, S0, S1b, S2, S3, S4a, S4b, S4c, S4d, S5, S6, o, T4, total, line, call, bookAt, rec, LAND, OPEN, FLIP, roggiaEv, pioppiEv,
    weeksPioppi, weeksRoggia, roggiaFlipTap, music, dialogs, toasts, bellRoggia, bellPioppi, bellTap, notifAt, tags, winPioppi, winRoggia, repliesRoggia, repliesFade,
    queue, ledger, talk, requests, pulses, chipAt, rain, noAsk, roggiaNoAsk, smile, steps, flights, captions, sfx, musicSegs, pagesMarks, sel,
  };
}
export type Timeline = ReturnType<typeof buildTimeline>;

export const musicVolume = (t: number, tl: Timeline) => musicVolumeOf(t, tl.total, tl.musicSegs);

/** Fruscio delle pagine: interpolazione tra i livelli (solo in S0), coda di 0.6 s. */
export function pagesVolume(t: number, tl: Timeline): number {
  const m = tl.pagesMarks;
  let v = 0;
  if (t >= m[0][0]) {
    v = m[m.length - 1][1];
    for (let i = 0; i < m.length - 1; i++) {
      if (t >= m[i][0] && t < m[i + 1][0]) {
        const k = Math.min(1, Math.max(0, (t - (m[i + 1][0] - 0.4)) / 0.4));
        v = m[i][1] + (m[i + 1][1] - m[i][1]) * k;
      }
    }
  }
  return v * Math.min(1, Math.max(0, (tl.total - t) / 0.6));
}

/** Istanti dei giri di pagina del registro (solo in S0): ciclo 0.9/1.1/0.8/1.2 s, poi 1.3 s fissi da quando il gestore è triste. */
export function ledgerFlips(tl: Timeline): number[] {
  const out: number[] = [];
  const cycle = [0.9, 1.1, 0.8, 1.2];
  let t = tl.ledger.openAt + 0.4;
  let i = 0;
  while (t < tl.S0.to && out.length < 60) {
    out.push(t);
    t += t >= tl.ledger.sadAt ? 1.3 : cycle[i++ % 4];
  }
  return out;
}

/** Stato di una cella-evento al tempo t (primo passo con `at` <= t). */
export const stateOf = (ev: Ev, t: number): CellState => {
  let s: CellState = "unknown";
  for (const st of ev.steps) if (t >= st.at) s = st.state;
  return s;
};

export { FPS };
