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
}
export interface SentTelegram {
  chatId: string;
  text: string;
}
export interface PlacedCall {
  to: string;
  clientState: Record<string, unknown>;
  callControlId: string;
}

export type FailableTransport = "email" | "whatsapp" | "telegram" | "call" | "verify" | "verify_check" | "geocode";

export const sent = {
  emails: [] as SentEmail[],
  whatsapp: [] as SentWhatsApp[],
  telegram: [] as SentTelegram[],
  calls: [] as PlacedCall[],
  verifications: [] as { phone: string; code: string }[],
  deletedConversations: [] as string[],
  geocodes: [] as { q: string; bias?: { lat: number; lng: number } }[],
  reverseGeocodes: [] as { lat: number; lng: number }[],
};

/** Risultati del geocoder finto, per testo cercato (sottostringa, minuscolo). Nessuna corrispondenza = nessun risultato. */
export const geocodeFixtures: Record<string, { label: string; lat: number; lng: number }[]> = {
  "via del corso": [{ label: "Via del Corso, 00186, Roma, Lazio, Italia", lat: 41.9028, lng: 12.4796 }],
  "via roma": [
    { label: "Via Roma, 10121, Torino, Piemonte, Italia", lat: 45.0677, lng: 7.6824 },
    { label: "Via Roma, 80132, Napoli, Campania, Italia", lat: 40.8387, lng: 14.2487 },
    { label: "Via Roma, 50123, Firenze, Toscana, Italia", lat: 43.7715, lng: 11.2531 },
    { label: "Via Roma, 40124, Bologna, Emilia-Romagna, Italia", lat: 44.4938, lng: 11.3426 },
  ],
};

export function fakeGeocode(q: string, bias?: { lat: number; lng: number }) {
  sent.geocodes.push({ q, bias });
  const key = Object.keys(geocodeFixtures).find((k) => q.toLowerCase().includes(k));
  return key ? geocodeFixtures[key]! : [];
}

export function fakeReverseGeocode(lat: number, lng: number) {
  sent.reverseGeocodes.push({ lat, lng });
  return [{ label: "Via di Monteverde, 00152, Roma, Lazio, Italia", lat, lng }];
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

let counter = 0;
export const fakeId = (prefix: string) => `fake_${prefix}_${++counter}`;

export function resetSent(): void {
  sent.emails.length = 0;
  sent.whatsapp.length = 0;
  sent.telegram.length = 0;
  sent.calls.length = 0;
  sent.verifications.length = 0;
  sent.geocodes.length = 0;
  sent.reverseGeocodes.length = 0;
  sent.deletedConversations.length = 0;
  for (const k of Object.keys(failNext)) delete failNext[k as FailableTransport];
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
