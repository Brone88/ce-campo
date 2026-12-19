/**
 * Persistenza dei canali collegati (channel_links) condivisa da Telegram e WhatsApp.
 * Unici parziali e primario unico sono in 0001_invariants.sql.
 */
import { and, asc, eq, ne } from "drizzle-orm";
import { db as defaultDb, schema } from "../../db/client";

export type LinkProvider = "telegram" | "whatsapp" | "email";
type Tx = Pick<typeof defaultDb, "select" | "insert" | "update">;

const { channelLinks } = schema;

export async function findActiveLink(userId: string, provider: LinkProvider, tx: Tx = defaultDb) {
  const [row] = await tx
    .select()
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.provider, provider), eq(channelLinks.status, "active")))
    .limit(1);
  return row ?? null;
}

export async function findOwnerOfExternal(provider: LinkProvider, externalId: string, tx: Tx = defaultDb) {
  const [row] = await tx
    .select({ userId: channelLinks.userId })
    .from(channelLinks)
    .where(
      and(eq(channelLinks.provider, provider), eq(channelLinks.externalUserId, externalId), eq(channelLinks.status, "active")),
    )
    .limit(1);
  return row?.userId ?? null;
}

async function hasPrimary(tx: Tx, userId: string) {
  const [primary] = await tx
    .select({ id: channelLinks.id })
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.status, "active"), eq(channelLinks.isPrimary, true)))
    .limit(1);
  return !!primary;
}

/** Crea il link attivo; e' primario se l'utente non ha ancora un canale primario. */
export async function insertActiveLink(
  tx: Tx,
  v: { userId: string; provider: LinkProvider; externalUserId: string; chatId?: string; serviceChannelId?: string; primary?: boolean },
) {
  // primary: false collega il canale senza cercare (né togliere) il primario di un altro
  const isPrimary = v.primary === false ? false : !(await hasPrimary(tx, v.userId));
  const [row] = await tx
    .insert(channelLinks)
    .values({
      userId: v.userId,
      provider: v.provider,
      externalUserId: v.externalUserId,
      chatId: v.chatId ?? v.externalUserId,
      serviceChannelId: v.serviceChannelId ?? null,
      isPrimary,
    })
    .returning();
  return row!;
}

/**
 * Collega l'email verificata come canale, non principale. Non fa nulla se l'utente ha gia' un link email attivo
 * o se l'indirizzo e' attivo su un altro utente. Restituisce true se ha creato il link.
 */
export async function linkVerifiedEmail(tx: Tx, userId: string, email: string): Promise<boolean> {
  if (await findActiveLink(userId, "email", tx)) return false;
  const owner = await findOwnerOfExternal("email", email, tx);
  if (owner && owner !== userId) return false;
  await insertActiveLink(tx, { userId, provider: "email", externalUserId: email, primary: false });
  return true;
}

/** Collegamento a mano dell'email verificata, mai principale. False se l'indirizzo e' gia' il canale attivo di un altro utente. */
export async function ensureEmailLink(userId: string, email: string): Promise<boolean> {
  return defaultDb.transaction(async (tx) => (await linkVerifiedEmail(tx, userId, email)) || Boolean(await findActiveLink(userId, "email", tx)));
}

/**
 * Revoca il link; se era primario il primo canale attivo rimasto diventa primario (docs/02 §4).
 * Con `outer` lavora nella transazione del chiamante. Le richieste di collegamento pendenti si annullano comunque.
 * Restituisce false se non c'era un link attivo.
 */
export async function revokeLink(userId: string, provider: LinkProvider, outer?: Tx): Promise<boolean> {
  const run = async (tx: Tx) => {
    // le richieste di collegamento esistono solo per telegram e whatsapp
    if (provider !== "email") {
      await tx
        .update(schema.channelLinkRequests)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(schema.channelLinkRequests.userId, userId),
            eq(schema.channelLinkRequests.provider, provider),
            eq(schema.channelLinkRequests.status, "pending"),
          ),
        );
    }
    const link = await findActiveLink(userId, provider, tx);
    if (!link) return false;
    await tx.update(channelLinks).set({ status: "revoked", isPrimary: false, revokedAt: new Date() }).where(eq(channelLinks.id, link.id));
    if (link.isPrimary) {
      // al gestore l'email non passa mai in automatico a primaria: se resta solo quella, il primario e' il telefono (D2 bis)
      const [u] = await tx.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, userId));
      const [next] = await tx
        .select({ id: channelLinks.id })
        .from(channelLinks)
        .where(
          and(
            eq(channelLinks.userId, userId),
            eq(channelLinks.status, "active"),
            ne(channelLinks.id, link.id),
            ...(u?.role === "gestore" ? [ne(channelLinks.provider, "email")] : []),
          ),
        )
        .orderBy(asc(channelLinks.linkedAt))
        .limit(1);
      if (next) await tx.update(channelLinks).set({ isPrimary: true }).where(eq(channelLinks.id, next.id));
    }
    return true;
  };
  return outer ? run(outer) : defaultDb.transaction((tx) => run(tx));
}

/** Imposta il canale primario (solo se collegato e attivo). */
export async function setPrimaryLink(userId: string, provider: LinkProvider): Promise<boolean> {
  return defaultDb.transaction(async (tx) => {
    const link = await findActiveLink(userId, provider, tx);
    if (!link) return false;
    await tx.update(channelLinks).set({ isPrimary: false }).where(and(eq(channelLinks.userId, userId), eq(channelLinks.isPrimary, true)));
    await tx.update(channelLinks).set({ isPrimary: true }).where(eq(channelLinks.id, link.id));
    return true;
  });
}

export async function findUserByTelegramId(telegramUserId: string): Promise<string | null> {
  return findOwnerOfExternal("telegram", String(telegramUserId));
}

export async function findUserByWhatsApp(e164: string): Promise<string | null> {
  return findOwnerOfExternal("whatsapp", e164);
}
