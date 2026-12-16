// Parti comuni ai due video (gestori e giocatore): formato, voci, battute, effetti, testi dell'app e tipi di scena.
// Testi e tempi propri di ogni video stanno in script-gestore.ts e script-giocatore.ts (fonte unica di ciascuno).
export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

// ---------------------------------------------------------------- voci
export const VOICES = {
  joker: { id: "MTgv1KRJpUnc34UMGTHK", name: "Matteo", settings: { stability: 0.35, similarity_boost: 0.8, style: 0.3, speed: 1.0 } },
  // Libreria condivisa ElevenLabs "Renato - Mature" (uomo italiano ~50 anni), aggiunta all'account come "cecampo-promo-gestore".
  gestore: { id: "0OxKAvfCcULTNevEF86T", name: "Renato - Mature (cecampo-promo-gestore)", settings: { stability: 0.4, similarity_boost: 0.8, style: 0.3, speed: 1.0 } },
  // Il giocatore che telefona al registro (video gestori, S0): voce condivisa «Lorenzo - Youthful, Expressive & Inspiring» (italiano standard, giovane), aggiunta all'account come "cecampo-promo-giocatore".
  player: { id: "DTGwzA4YLrWB1FAT6Uas", name: "Lorenzo (cecampo-promo-giocatore)", settings: { stability: 0.35, similarity_boost: 0.8, style: 0.3, speed: 1.05 } },
  // L'Airone (video gestori, S0): voce condivisa «Marco - Friendly, Calm and Warm» (italiano standard, mezza età), nell'account come "cecampo-promo-airone".
  airone: { id: "GcAgjAjkhWsmUd4GlPiv", name: "Marco (cecampo-promo-airone)", settings: { stability: 0.3, similarity_boost: 0.8, style: 0.45, speed: 0.95 } },
} as const;

export type Speaker = "joker" | "gestore" | "player" | "airone";
export type LineId = "A0" | "A1" | "A2" | "P0" | "M0" | "J1a" | "J1b" | "M1" | "M1b" | "J1c" | "M1c" | "J2" | "J2p" | "M2";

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

/** «Il Joker sta scrivendo…»: durata dei puntini (s). */
export const DOTS_S = 1.1;

export const LINES: Record<LineId, VoiceLine> = {
  A0: {
    id: "A0",
    speaker: "airone",
    text: "Ehm… aspetta che ci guardo.",
    tts: "[out of breath] Ehm… aspetta che ci guardo.",
    caption: ["Aspetta che ci guardo."],
  },
  // Mormorii de L'Airone mentre sfoglia il registro (senza didascalia: si leggono dal labiale e dalla scena).
  A1: { id: "A1", speaker: "airone", text: "Mmmm…", tts: "Mmmm…", caption: ["Mmmm…"] },
  A2: { id: "A2", speaker: "airone", text: "Mmm… vediamo…", tts: "Mmm… vediamo…", caption: ["Mmm… vediamo…"] },
  P0: { id: "P0", speaker: "player", text: "Pronto? C'è campo giovedì alle 21?", tts: "Pronto? C'è campo giovedì alle nove?", caption: ["Pronto? C'è campo giovedì alle 21?"] },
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
  // Chiusura della chiamata nel video del giocatore (Trello #138): niente ricorrenza.
  J2p: {
    id: "J2p",
    speaker: "joker",
    text: "Perfetto, allora lo prenoto. Buona giornata.",
    tts: "Perfetto, allora lo prenoto. Buona giornata!",
    caption: ["Perfetto, allora lo prenoto.", "Buona giornata."],
  },
  M2: { id: "M2", speaker: "gestore", text: "A voi, arrivederci.", tts: "A voi, arrivederci.", caption: ["A voi, arrivederci."] },
};

export const SPEAKER_LABEL: Record<Speaker, string> = { joker: "IL JOKER", gestore: "GESTORE", player: "GIOCATORE", airone: "L'AIRONE" };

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
  { id: "decline", prompt: "Phone call declined, short two-tone busy beep, clean digital", duration: 0.6 },
  {
    id: "pages",
    prompt: "Turning pages of an old paper ledger book, slow dry page flips about one per second, quiet room, close mic, no music, seamless loop",
    duration: 6,
  },
  { id: "pen", prompt: "Fountain pen scratching a short line on paper, close mic, dry, quiet room", duration: 0.8 },
  { id: "run", prompt: "Hurried running footsteps on a tiled floor, getting closer, a man running into a room", duration: 2.0 },
  { id: "pant", prompt: "Middle-aged man badly out of breath, heavy panting and wheezing after running, close mic", duration: 3.0 },
];

// ---------------------------------------------------------------- testi dell'app e dei nodi (comuni)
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
  nodes: { player: "Tu", joker: "Il Joker", mWa: "La Roggia", mCall: "Tre Pioppi", mTg: "L'Airone" },
  phone: { app: "C'è Campo", splash: "C'è Campo", clock: "18:42" },
  call: { pill: "Il Joker · C'è Campo", ended: "Chiamata terminata", caller: "Il Joker", callerSub: "C'è Campo" },
  closing: { lead: "Ci vediamo in ", accent: "campo." },
  channels: "Web app · WhatsApp · Telegram · Telefono",
} as const;

// ---------------------------------------------------------------- tipi di scena
export type NodeId = "player" | "joker" | "mWa" | "mCall" | "mTg" | "roggia" | "pioppi";
export type FlightKind = "msg" | "wa" | "tg" | "call" | "no" | "check" | "notice";
export interface FlightDef {
  from: NodeId;
  to: NodeId;
  start: number;
  kind: FlightKind;
  /** Volo piccolo (scala 0.7, una scia, nessun suono di volo). */
  small?: boolean;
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

export type Durations = Partial<Record<LineId, number>>;
/** Durate di riserva (Studio senza audio). Le vere vengono da calculateMetadata. */
export const DEFAULT_DURATIONS: Record<LineId, number> = { A0: 2.9, A1: 1.2, A2: 2.2, P0: 2.51, M0: 0.76, J1a: 3.97, J1b: 6.03, M1: 3.87, M1b: 4.91, J1c: 7.71, M1c: 1.49, J2: 3.71, J2p: 2.6, M2: 1.8 };

/** Segue una serie di tratti a livello costante: rampa in discesa di 0.3 s prima del cambio, in salita di 0.5 s dopo. */
export function stepped(t: number, base: number, segs: { from: number; to: number; level: number }[]): number {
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

/** Volume musica: base 0.5, tratti ridotti (squillo 0.25, voci 0.10; rampe 300 ms giù, 500 ms su); dissolvenza finale di 2.0 s. */
export function musicVolumeOf(t: number, total: number, segs: { from: number; to: number; level: number }[]): number {
  const fade = Math.min(1, Math.max(0, (total - t) / 2.0));
  return stepped(t, 0.5, segs) * fade;
}
