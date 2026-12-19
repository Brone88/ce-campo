/** Profilo dell'utente corrente (GET /api/me) e viste dei canali. */
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { resolvePreferredChannel } from "../domain/channels";
import { planIncludesWhatsApp } from "../domain/plans";
import { ensureEmailLink, findActiveLink, setPrimaryLink } from "../channels/linking";
import { httpError } from "./util";
import { structureIdsOf } from "./session";

const { users, authMethods, channelLinks, structures } = schema;

export type Missing = Array<"email" | "phone" | "identity">;

export async function buildMe(userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return null;
  const missing: Missing = [];
  if (!u.emailVerifiedAt) missing.push("email");
  if (!u.phoneVerifiedAt || !u.phoneE164) missing.push("phone");
  if (!u.identityVerifiedAt) missing.push("identity");

  const methods = await db
    .select({ id: authMethods.id, type: authMethods.type, label: authMethods.label, createdAt: authMethods.createdAt, lastUsedAt: authMethods.lastUsedAt })
    .from(authMethods)
    .where(eq(authMethods.userId, userId))
    .orderBy(asc(authMethods.createdAt));
  const primary = await resolvePreferredChannel({ userId });
  const ids = u.role === "gestore" ? await structureIdsOf(userId) : [];
  const sts = ids.length
    ? await Promise.all(
        ids.map(async (id) => {
          const [s] = await db.select().from(structures).where(eq(structures.id, id));
          return s!;
        }),
      )
    : [];

  return {
    user: {
      id: u.id,
      name: u.name,
      firstName: u.firstName,
      lastName: u.lastName,
      email: u.email,
      role: u.role,
      phone: u.phoneVerifiedAt ? u.phoneE164 : null,
    },
    verification: {
      email: Boolean(u.emailVerifiedAt),
      phone: Boolean(u.phoneVerifiedAt && u.phoneE164),
      identity: Boolean(u.identityVerifiedAt),
      identityMethod: u.identityMethod ?? null,
    },
    missing,
    canBook: missing.length === 0,
    primaryChannel: primary.channel,
    authMethods: methods.map((m) => ({
      id: m.id,
      type: m.type,
      label: m.label,
      createdAt: m.createdAt.toISOString(),
      lastUsedAt: m.lastUsedAt?.toISOString() ?? null,
    })),
    structures: sts.map((s) => ({ id: s.id, name: s.name, status: s.status, serviceState: s.serviceState })),
    playerPlan: u.role === "player" ? u.playerPlan : null,
    tutorialHidden: u.tutorialHiddenAt !== null,
  };
}

export type ChannelProvider = "telegram" | "whatsapp" | "email";

/** I tre canali del giocatore/gestore con stato e principale (UC24 «Canali»). */
export async function buildChannels(userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) return null;
  const links = await db
    .select()
    .from(channelLinks)
    .where(and(eq(channelLinks.userId, userId), eq(channelLinks.status, "active")));
  const resolved = await resolvePreferredChannel({ userId });
  const waExcluded = u.role === "player" && !planIncludesWhatsApp(u.playerPlan);
  const mk = (provider: ChannelProvider) => {
    const l = links.find((x) => x.provider === provider);
    return {
      ...(provider === "whatsapp" && waExcluded ? { planExcluded: true } : {}),
      provider,
      linked: Boolean(l),
      isPrimary: Boolean(l?.isPrimary),
      linkedAt: l?.linkedAt.toISOString() ?? null,
      /** Email: collegabile solo con l'indirizzo verificato. */
      available: provider === "email" ? Boolean(u.emailVerifiedAt) : true,
    };
  };
  return {
    channels: [mk("whatsapp"), mk("telegram"), mk("email")],
    primary: resolved.channel,
    phone: u.role === "gestore" ? { verified: Boolean(u.phoneVerifiedAt), isPrimary: resolved.channel === "phone" } : null,
  };
}

/** Imposta il canale principale: solo canali collegati (email: dopo la verifica); il telefono e' il predefinito del gestore. */
export async function setPrimaryChannel(userId: string, provider: "telegram" | "whatsapp" | "email" | "phone"): Promise<void> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw httpError(401, "unauthenticated");
  if (provider === "phone") {
    // D2 bis: nessun link primario = il telefono verificato e' il principale.
    if (u.role !== "gestore") throw httpError(422, "phone_not_allowed");
    if (!u.phoneVerifiedAt) throw httpError(409, "phone_not_verified");
    await db.update(channelLinks).set({ isPrimary: false }).where(and(eq(channelLinks.userId, userId), eq(channelLinks.isPrimary, true)));
    return;
  }
  if (provider === "whatsapp" && u.role === "player" && !planIncludesWhatsApp(u.playerPlan)) throw httpError(403, "plan_required");
  if (provider === "email" && !(await findActiveLink(userId, "email"))) {
    if (!u.emailVerifiedAt) throw httpError(409, "email_not_verified");
    if (!(await ensureEmailLink(userId, u.email))) throw httpError(409, "email_in_use");
  }
  if (!(await setPrimaryLink(userId, provider))) throw httpError(409, "channel_not_linked");
}
