/**
 * Trasporto fittizio dei provider, SOLO per i test. Nel codice di produzione non esiste nessun ramo di simulazione:
 * i moduli `src/metering/providers/*` chiamano sempre il provider vero. I test li sostituiscono con `vi.mock`
 * (vedi test/setup/providers.ts); qui si registra cio' che sarebbe partito, cosi' i test possono leggerlo
 * (codici OTP, link di reset, messaggi WhatsApp, chiamate).
 */
export interface SentEmail {
  to: string;
  subject: string;
  html: string;
}
export interface SentWhatsApp {
  to: string;
  text: string;
  buttons?: { id: string; title: string }[];
  /** Testo del bottone di una lista (messaggio `list`). */
  list?: string;
}
export interface SentWhatsAppTemplate {
  to: string;
  name: string;
  language: string;
  params: string[];
  payloads: string[];
}
export interface SentTelegram {
  chatId: string;
  text: string;
  keyboard?: { text: string; callback_data: string }[][];
}
export interface EditedTelegram {
  chatId: string;
  messageId: number;
  text: string;
}
export interface PlacedCall {
  to: string;
  clientState: Record<string, unknown>;
  callControlId: string;
}

export type FailableTransport = "email" | "whatsapp" | "telegram" | "telegram_edit" | "call" | "verify" | "verify_check" | "geocode" | "concurrent_limit" | "detail_records";

export const sent = {
  emails: [] as SentEmail[],
  whatsapp: [] as SentWhatsApp[],
  whatsappTemplates: [] as SentWhatsAppTemplate[],
  telegram: [] as SentTelegram[],
  /** Modifiche sul posto dei messaggi Telegram (editMessageText, D70). */
  telegramEdits: [] as EditedTelegram[],
  calls: [] as PlacedCall[],
  hangups: [] as string[],
  assistantStarts: [] as { callControlId: string; dynamicVariables?: Record<string, string> }[],
  /** Motore elevenlabs (#98): risposte senza assistente e trasferimenti SIP all'agente. */
  answers: [] as string[],
  /** Manutenzione (#130): testi detti sulla chiamata (`speakText`). */
  speaks: [] as { callControlId: string; text: string }[],
  transfers: [] as { callControlId: string; callToken: string; from?: string; bridgeOf?: string }[],
  verifications: [] as { phone: string; code: string }[],
  deletedConversations: [] as string[],
  geocodes: [] as { q: string; kind: "address" | "place"; bias?: { lat: number; lng: number } }[],
  reverseGeocodes: [] as { lat: number; lng: number }[],
  concurrentLimits: [] as { profileId: string; limit: number }[],
};

/** Detail records di Telnyx (GET /v2/detail_records) per tipo, letti da `listDetailRecords` nei test. */
/** Trascrizioni delle chiamate vocali per `call_control_id` (messaggi di `GET /ai/conversations/{id}/messages`); assente = nessuna conversazione. */
export const voiceTranscripts = new Map<string, { role: string; text: string | null }[]>();

export const detailRecords: Record<"messaging" | "call-control" | "ai-voice-assistant" | "verify", Record<string, unknown>[]> = {
  messaging: [],
  "call-control": [],
  "ai-voice-assistant": [],
  verify: [],
};

export interface FakeGeoResult {
  label: string;
  lat: number;
  lng: number;
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  province: string | null;
}
const geo = (label: string, lat: number, lng: number, street: string | null, houseNumber: string | null, postalCode: string | null, city: string | null, province: string | null): FakeGeoResult => ({
  label, lat, lng, street, houseNumber, postalCode, city, province,
});

/** Risultati del geocoder finto, per testo cercato (sottostringa, minuscolo). Nessuna corrispondenza = nessun risultato. */
export const geocodeFixtures: Record<string, FakeGeoResult[]> = {
  "via del corso": [geo("Via del Corso, 00186, Roma, Lazio, Italia", 41.9028, 12.4796, "Via del Corso", null, "00186", "Roma", "RM")],
  "via roma": [
    geo("Via Roma, 10121, Torino, Piemonte, Italia", 45.0677, 7.6824, "Via Roma", null, "10121", "Torino", "TO"),
    geo("Via Roma, 80132, Napoli, Campania, Italia", 40.8387, 14.2487, "Via Roma", null, "80132", "Napoli", "NA"),
    geo("Via Roma, 50123, Firenze, Toscana, Italia", 43.7715, 11.2531, "Via Roma", null, "50123", "Firenze", "FI"),
    geo("Via Roma, 40124, Bologna, Emilia-Romagna, Italia", 44.4938, 11.3426, "Via Roma", null, "40124", "Bologna", "BO"),
  ],
  // Solo luogo (nessuna via): `kind=address` lo scarta, `place` lo tiene.
  ostia: [geo("Ostia, Roma, Lazio, Italia", 41.73, 12.28, null, null, null, "Ostia", "RM")],
  // Doppione per etichetta: il router tiene un solo candidato.
  "via dante": [
    geo("Via Dante Alighieri 3, 20121 Milano (MI)", 45.465, 9.19, "Via Dante Alighieri", "3", "20121", "Milano", "MI"),
    geo("Via Dante Alighieri 3, 20121 Milano (MI)", 45.466, 9.191, "Via Dante Alighieri", "3", "20121", "Milano", "MI"),
  ],
};

export function fakeGeocode(q: string, opts: { kind?: "address" | "place"; bias?: { lat: number; lng: number } } = {}): FakeGeoResult[] {
  const kind = opts.kind ?? "place";
  sent.geocodes.push({ q, kind, bias: opts.bias });
  const key = Object.keys(geocodeFixtures).find((k) => q.toLowerCase().includes(k));
  const all = key ? geocodeFixtures[key]! : [];
  return kind === "address" ? all.filter((r) => r.street) : all;
}

export function fakeReverseGeocode(lat: number, lng: number): FakeGeoResult[] {
  sent.reverseGeocodes.push({ lat, lng });
  return [geo("Via di Monteverde, 00152, Roma, Lazio, Italia", lat, lng, "Via di Monteverde", null, "00152", "Roma", "RM")];
}

/** Errore da lanciare alla prossima chiamata del trasporto indicato (poi si azzera da solo). */
export const failNext: Partial<Record<FailableTransport, Error>> = {};

export function takeFailure(t: FailableTransport): void {
  const e = failNext[t];
  if (e) {
    delete failNext[t];
    throw e;
  }
}

/** Errori da lanciare ai prossimi `ai_assistant_start`, uno per chiamata (Trello #68: avvio fallito). */
export const assistantStartFailures: Error[] = [];
/** Errori da lanciare ai prossimi trasferimenti SIP verso ElevenLabs (#98). */
export const transferFailures: Error[] = [];

let counter = 0;
export const fakeId = (prefix: string) => `fake_${prefix}_${++counter}`;
/** Riferimento di un messaggio Telegram inviato: «chatId:messageId» come quello vero. */
export const fakeTelegramRef = (chatId: string) => `${chatId}:${++counter}`;

export function resetSent(): void {
  sent.emails.length = 0;
  sent.whatsapp.length = 0;
  sent.whatsappTemplates.length = 0;
  sent.telegram.length = 0;
  sent.telegramEdits.length = 0;
  sent.calls.length = 0;
  sent.hangups.length = 0;
  sent.assistantStarts.length = 0;
  sent.answers.length = 0;
  sent.speaks.length = 0;
  sent.transfers.length = 0;
  sent.verifications.length = 0;
  sent.geocodes.length = 0;
  sent.reverseGeocodes.length = 0;
  sent.concurrentLimits.length = 0;
  sent.deletedConversations.length = 0;
  voiceTranscripts.clear();
  for (const k of Object.keys(detailRecords) as (keyof typeof detailRecords)[]) detailRecords[k].length = 0;
  for (const k of Object.keys(failNext)) delete failNext[k as FailableTransport];
  assistantStartFailures.length = 0;
  transferFailures.length = 0;
}

/** Ultima email inviata a un indirizzo (o l'ultima in assoluto). */
export const lastEmail = (to?: string): SentEmail | undefined =>
  [...sent.emails].reverse().find((e) => !to || e.to.toLowerCase() === to.toLowerCase());

/** Codice a 6 cifre contenuto nell'ultima email a un indirizzo. */
export const lastEmailCode = (to?: string): string | undefined => /(\d{6})/.exec(lastEmail(to)?.html ?? "")?.[1];

/** Primo link http(s) contenuto nell'ultima email a un indirizzo. */
export const lastEmailLink = (to?: string): string | undefined => /href="([^"]+)"/.exec(lastEmail(to)?.html ?? "")?.[1];

/** Ultimo codice Telnyx Verify generato per un telefono. */
export const lastPhoneCode = (phone?: string): string | undefined =>
  [...sent.verifications].reverse().find((v) => !phone || v.phone === phone)?.code;
