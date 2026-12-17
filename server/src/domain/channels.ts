/**
 * Risoluzione del canale di un destinatario: UNICA implementazione (dispatcher, domain, API).
 *
 * Fonte unica della preferenza: `channel_links.is_primary` dei link ATTIVI e verificati (docs/02 §4, 03 §5).
 * Gestore (D2 bis): link primario verificato, altrimenti telefono verificato (poi telefono di contatto della struttura).
 * Giocatore (D14): link primario verificato, altrimenti solo PWA/push; mai telefono come canale PRINCIPALE. Unica eccezione: la chiamata
 * di ripiego di una richiesta di spostamento del gestore rimasta senza risposta (riga `move.fallback_call` col solo `userId`, composta dal
 * dispatcher sul suo `users.phone_e164`, finestra 09-21): non passa da `pickChannel`, che resta invariata.
 * Gli avvisi di una ricerca e della sua prenotazione vanno sul canale da cui la ricerca e' partita, se ancora collegato (D66, nel dispatcher).
 *
 * `structures.preferred_channel` NON e' la fonte: resta una colonna "specchio" scritta dall'admin quando imposta il
 * canale preferito (che imposta `is_primary`). Si legge solo come ripiego, dopo il primario e prima del telefono, per i
 * dati senza migrazione che hanno solo la colonna: vale solo se NESSUN link attivo e' primario.
 * La notifica di prenotazione usa questo canale e non fa cascata per mancata risposta (docs/01 §0.11). Se pero' il
 * provider RIFIUTA l'invio in modo definitivo, il dispatcher ritenta una volta sui canali messaggio restanti dello
 * stesso destinatario (`fallbackChannels`: WhatsApp -> Telegram -> Email); il telefono non e' mai un ripiego.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db as defaultDb, schema } from "../db/client";

export type PreferredChannel = "whatsapp" | "telegram" | "email" | "phone";

export type ResolvedChannel =
  | { channel: "telegram" | "whatsapp" | "email" | "phone"; address: string }
  | { channel: "pwa"; address: null };

export interface ResolveInput {
  role: "player" | "gestore";
  user: { email: string; emailVerifiedAt: Date | null; phoneE164: string | null; phoneVerifiedAt: Date | null };
  links: {
    provider: "telegram" | "whatsapp" | "email";
    status: "active" | "revoked";
    isPrimary: boolean;
    chatId: string | null;
    externalUserId: string | null;
  }[];
  structure?: { preferredChannel: "whatsapp" | "telegram" | "email" | null; contactPhoneE164: string | null } | null;
  /** Il piano del giocatore non comprende WhatsApp (Trello #115): il canale non si risolve mai. */
  noWhatsApp?: boolean;
}

const noWhatsAppOf = (u: { role: string; playerPlan: string }) => u.role === "player" && u.playerPlan === "free";

type MessageProvider = "telegram" | "whatsapp" | "email";

/** Indirizzo verificato del destinatario su un canale messaggio, o null (link non attivo / email non verificata). */
function addressOf(i: ResolveInput, provider: MessageProvider): string | null {
  const active = i.links.filter((l) => l.status === "active");
  if (provider === "whatsapp" && i.noWhatsApp) return null;
  if (provider === "email") {
    const link = active.find((l) => l.provider === "email");
    return link && i.user.emailVerifiedAt ? i.user.email : null;
  }
  const l = active.find((x) => x.provider === provider);
  return l ? (l.chatId ?? l.externalUserId) : null;
}

/** Funzione pura: facile da testare. */
export function pickChannel(i: ResolveInput): ResolvedChannel {
  const active = i.links.filter((l) => l.status === "active");
  const addr = (provider: MessageProvider) => addressOf(i, provider);

  const primary = active.find((l) => l.isPrimary);
  if (primary) {
    const a = addr(primary.provider);
    if (a) return { channel: primary.provider, address: a };
  }
  // Ripiego senza migrazione: la colonna specchio vale solo se nessun link e' primario.
  const pref = i.role === "gestore" && !primary ? i.structure?.preferredChannel : null;
  if (pref) {
    const a = addr(pref);
    if (a) return { channel: pref, address: a };
  }
  if (i.role === "gestore") {
    const phone = (i.user.phoneVerifiedAt ? i.user.phoneE164 : null) ?? i.structure?.contactPhoneE164 ?? null;
    if (phone) return { channel: "phone", address: phone };
  }
  return { channel: "pwa", address: null };
}

const FALLBACK_ORDER: MessageProvider[] = ["whatsapp", "telegram", "email"];

/**
 * Canali messaggio alternativi del destinatario (attivi e verificati), nell'ordine fisso WhatsApp -> Telegram -> Email,
 * esclusi quelli indicati. Mai telefono ne' PWA: il telefono non va in cascata dopo un altro canale (docs/06).
 */
export function fallbackChannels(i: ResolveInput, exclude: string[]): ResolvedChannel[] {
  const out: ResolvedChannel[] = [];
  for (const provider of FALLBACK_ORDER) {
    if (exclude.includes(provider)) continue;
    const address = addressOf(i, provider);
    if (address) out.push({ channel: provider, address });
  }
  return out;
}

export type ResolvedTarget = ResolvedChannel & { userId: string | null; role: ResolveInput["role"] | null };

/**
 * Canale di un utente o del gestore di una struttura. Con `structureId` senza `userId` il destinatario e' il gestore
 * (manager, poi i membri): vince il primo che ha un canale esterno verificato, altrimenti il telefono del manager.
 */
export async function resolvePreferredChannel(
  target: { userId?: string | null; structureId?: string | null },
  db: typeof defaultDb = defaultDb,
): Promise<ResolvedTarget> {
  const { users, structures, structureMembers, channelLinks } = schema;
  let structure: ResolveInput["structure"] = null;
  let candidates: string[] = target.userId ? [target.userId] : [];
  if (target.structureId) {
    const [s] = await db.select().from(structures).where(eq(structures.id, target.structureId)).limit(1);
    if (s) {
      structure = { preferredChannel: s.preferredChannel ?? null, contactPhoneE164: s.contactPhoneE164 ?? null };
      if (!target.userId) {
        const members = await db
          .select({ userId: structureMembers.userId })
          .from(structureMembers)
          .where(eq(structureMembers.structureId, s.id));
        candidates = [...new Set([s.managerUserId, ...members.map((m) => m.userId)].filter((x): x is string => Boolean(x)))];
      }
    }
  }
  if (candidates.length === 0) {
    // Struttura senza account: solo il telefono di contatto.
    return structure?.contactPhoneE164
      ? { channel: "phone", address: structure.contactPhoneE164, userId: null, role: "gestore" }
      : { channel: "pwa", address: null, userId: null, role: null };
  }

  const rows = await db.select().from(users).where(inArray(users.id, candidates));
  const byId = new Map(rows.map((u) => [u.id, u]));
  const ordered = candidates.map((id) => byId.get(id)).filter((u): u is NonNullable<typeof u> => Boolean(u));
  if (ordered.length === 0) return { channel: "pwa", address: null, userId: candidates[0] ?? null, role: null };
  const links = await db
    .select()
    .from(channelLinks)
    .where(and(inArray(channelLinks.userId, ordered.map((u) => u.id)), eq(channelLinks.status, "active")));

  let first: ResolvedTarget | null = null;
  for (const u of ordered) {
    const role = u.role === "gestore" ? "gestore" : "player";
    const picked = pickChannel({
      role,
      user: u,
      links: links.filter((l) => l.userId === u.id),
      structure: role === "gestore" ? structure : null,
      noWhatsApp: noWhatsAppOf(u),
    });
    const r: ResolvedTarget = { ...picked, userId: u.id, role };
    first ??= r;
    // un canale esterno verificato (non il ripiego telefono) vince sull'ordine dei candidati
    if (picked.channel !== "phone" && picked.channel !== "pwa") return r;
  }
  return first!;
}

/** Canali alternativi di un utente preciso (lo stesso risolto per l'invio primario), esclusi quelli indicati. */
export async function fallbackChannelsFor(
  target: { userId: string; structureId?: string | null },
  exclude: string[],
  db: typeof defaultDb = defaultDb,
): Promise<ResolvedChannel[]> {
  const { users, structures, channelLinks } = schema;
  const [u] = await db.select().from(users).where(eq(users.id, target.userId)).limit(1);
  if (!u) return [];
  const links = await db
    .select()
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, u.id), eq(channelLinks.status, "active")));
  let structure: ResolveInput["structure"] = null;
  if (target.structureId) {
    const [s] = await db.select().from(structures).where(eq(structures.id, target.structureId)).limit(1);
    if (s) structure = { preferredChannel: s.preferredChannel ?? null, contactPhoneE164: s.contactPhoneE164 ?? null };
  }
  const role = u.role === "gestore" ? "gestore" : "player";
  return fallbackChannels({ role, user: u, links, structure: role === "gestore" ? structure : null, noWhatsApp: noWhatsAppOf(u) }, exclude);
}

/** Gli account che gestiscono la struttura: il manager e i membri, senza doppioni (destinatari delle push e delle conferme di ricezione). */
export async function managersOf(structureId: string, db: typeof defaultDb = defaultDb): Promise<string[]> {
  const { structures, structureMembers } = schema;
  const [s] = await db.select({ m: structures.managerUserId }).from(structures).where(eq(structures.id, structureId));
  const members = await db.select({ u: structureMembers.userId }).from(structureMembers).where(eq(structureMembers.structureId, structureId));
  return [...new Set([s?.m, ...members.map((m) => m.u)].filter((x): x is string => Boolean(x)))];
}

/**
 * Ricerca a cui appartiene una prenotazione: `bookings.search_id`, altrimenti (prenotazione sostitutiva dopo un problema, senza
 * `search_id`) quella della sua operazione `booking_commit` (docs/07 §11.1, come `cycleSearchId` in conflict.ts).
 */
export async function searchIdOfBooking(bookingId: string, db: typeof defaultDb = defaultDb): Promise<string | null> {
  const { bookings, operations } = schema;
  const [b] = await db.select({ searchId: bookings.searchId }).from(bookings).where(eq(bookings.id, bookingId)).limit(1);
  if (b?.searchId) return b.searchId;
  const [op] = await db
    .select({ searchId: operations.searchId })
    .from(operations)
    .where(and(eq(operations.type, "booking_commit"), eq(operations.bookingId, bookingId)))
    .limit(1);
  return op?.searchId ?? null;
}

/**
 * D66: canale da cui il giocatore ha avviato la ricerca (`operations.channel` dell'operazione `search`), se e' WhatsApp/Telegram
 * con il link ancora attivo (WhatsApp anche compreso nel piano). null = vale il canale principale.
 */
export async function searchOriginChannel(userId: string, searchId: string, db: typeof defaultDb = defaultDb): Promise<ResolvedChannel | null> {
  const { users, operations, channelLinks } = schema;
  const [op] = await db
    .select({ channel: operations.channel })
    .from(operations)
    .where(and(eq(operations.searchId, searchId), eq(operations.type, "search")))
    .orderBy(asc(operations.startedAt))
    .limit(1);
  const provider = op?.channel;
  if (provider !== "whatsapp" && provider !== "telegram") return null;
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u || (provider === "whatsapp" && noWhatsAppOf(u))) return null;
  const [l] = await db
    .select({ chatId: channelLinks.chatId, externalUserId: channelLinks.externalUserId })
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.provider, provider), eq(channelLinks.status, "active")))
    .limit(1);
  const address = l?.chatId ?? l?.externalUserId;
  return address ? { channel: provider, address } : null;
}

/** Canale degli avvisi al giocatore su una ricerca o sulla sua prenotazione (D66): quello di partenza se valido, altrimenti il principale. */
export async function resolveSearchNoticeChannel(
  target: { userId: string; searchId?: string | null; bookingId?: string | null },
  db: typeof defaultDb = defaultDb,
): Promise<ResolvedChannel> {
  const searchId = target.searchId ?? (target.bookingId ? await searchIdOfBooking(target.bookingId, db) : null);
  const origin = searchId ? await searchOriginChannel(target.userId, searchId, db) : null;
  return origin ?? (await resolvePreferredChannel({ userId: target.userId }, db));
}
