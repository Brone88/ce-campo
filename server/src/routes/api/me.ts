/** /api/me/* — profilo, preferenze (UC29), canali (UC24), Web Push. */
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { Router } from "express";
import { type FootballType, HomeSchema, PrefsSchema, TutorialHiddenSchema, PrimaryChannelSchema, StructureProfileInputSchema, PushSubscriptionSchema, PushUnsubscribeSchema, PushStatusRequestSchema } from "@cecampo/shared";
import { db, schema } from "../../db/client";
import {
  cancelTelegramLink,
  confirmTelegramLink,
  createTelegramLinkRequest,
  createWhatsAppLinkRequest,
  ensureEmailLink,
  findActiveLink,
  getTelegramLinkRequest,
  getWhatsAppLinkStatus,
  LinkError,
  revokeLink,
  setPrimaryLink,
} from "../../channels/linking";
import { requestAccountDeletion } from "../../domain/account";
import { createProfile, deleteProfile, listProfiles, ProfileError, updateProfile } from "../../domain/profiles";
import { setPlayerHome } from "../../domain/prefs";
import { inShortOperation } from "../../channels/ops";
import { isDeviceStale } from "../../channels/push-ack";
import { domainConfig } from "../../domain/config";
import { playerPlanView, whatsappExcluded } from "../../domain/plans";
import { requireUser } from "../../http/auth";
import { buildChannels, buildMe, setPrimaryChannel } from "../../http/me";
import type { AppOptions } from "../../http/options";
import { MAX_PUSH_SUBSCRIPTIONS } from "../../http/push";
import { limiter } from "../../http/ratelimit";
import { clearSessionCookie } from "../../http/session";
import { httpError, parse, requireUserId, uuidParam } from "../../http/util";

const { users, authMethods, playerPrefs, structures, channelLinks, pushSubscriptions } = schema;

export function prefsView(p: typeof playerPrefs.$inferSelect | undefined) {
  return {
    orderedStructureIds: p?.orderedStructureIds ?? [],
    excludedStructureIds: p?.excludedStructureIds ?? [],
    automaticBookingDefault: p?.automaticBookingDefault ?? false,
    footballType: (p?.footballType ?? null) as FootballType | null,
    radiusKm: p?.radiusKm ?? 10,
    environment: p?.environment ?? null,
    maxPriceCents: p?.maxPriceCents ?? null,
    home: p?.homeLat != null && p.homeLng != null ? { lat: p.homeLat, lng: p.homeLng, label: p.homeLabel ?? null } : null,
  };
}

/** 422 `unknown_structure` se un id non e' una struttura del catalogo (preferenze e profili). */
async function assertStructuresExist(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const found = await db.select({ id: structures.id }).from(structures).where(inArray(structures.id, unique));
  if (found.length !== unique.length) throw httpError(422, "unknown_structure");
}

/** Errori di dominio dei profili -> HTTP. */
async function profileCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ProfileError) {
      throw httpError(e.code === "unknown_profile" ? 404 : e.code === "profile_name_taken" ? 409 : 422, e.code);
    }
    throw e;
  }
}

export function meRouter(opts: AppOptions): Router {
  const r = Router();
  r.use(requireUser);
  const linkLimit = limiter(opts.rateLimit, 10 * 60_000, 20);
  const strict = limiter(opts.rateLimit, 10 * 60_000, 30);

  /** Eliminazione account (docs/00 F12): con grazia > 0 e' una richiesta, annullata dal prossimo accesso. */
  r.delete("/", strict, async (req, res) => {
    await requestAccountDeletion(requireUserId(req));
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  r.get("/", async (req, res) => {
    const me = await buildMe(requireUserId(req));
    if (!me) return void res.status(401).json({ error: "unauthenticated" });
    res.json(me);
  });

  /* ───────── Metodi di accesso ───────── */

  r.get("/auth-methods", async (req, res) => {
    const me = await buildMe(requireUserId(req));
    res.json({ authMethods: me?.authMethods ?? [] });
  });

  r.delete("/auth-methods/:id", async (req, res) => {
    const userId = requireUserId(req);
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw httpError(404, "not_found");
    // Serialized per user (row lock on the user): count + delete cannot interleave with a twin request.
    await db.transaction(async (tx) => {
      await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId)).for("update");
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(authMethods).where(eq(authMethods.userId, userId));
      if (n <= 1) throw httpError(409, "last_auth_method");
      const del = await tx.delete(authMethods).where(and(eq(authMethods.id, id), eq(authMethods.userId, userId))).returning({ id: authMethods.id });
      if (del.length === 0) throw httpError(404, "not_found");
    });
    res.json({ ok: true });
  });

  /* ───────── Preferenze (UC29) ───────── */

  /** Piano del giocatore (Trello #115). */
  r.get("/plan", async (req, res) => {
    const [u] = await db.select().from(users).where(eq(users.id, requireUserId(req)));
    if (!u) throw httpError(401, "unauthenticated");
    if (u.role !== "player") throw httpError(403, "forbidden");
    res.json(await playerPlanView(u));
  });

  /** Tutorial al primo accesso (Trello #64): vale per giocatore e gestore. */
  r.put("/tutorial", async (req, res) => {
    const body = parse(TutorialHiddenSchema, req.body);
    await db.update(users).set({ tutorialHiddenAt: body.hidden ? new Date() : null }).where(eq(users.id, requireUserId(req)));
    res.json({ ok: true });
  });

  r.get("/prefs", async (req, res) => {
    const [p] = await db.select().from(playerPrefs).where(eq(playerPrefs.userId, requireUserId(req)));
    res.json(prefsView(p));
  });

  r.put("/prefs", async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(PrefsSchema, req.body);
    await assertStructuresExist([...body.orderedStructureIds, ...body.excludedStructureIds]);
    const values = {
      orderedStructureIds: body.orderedStructureIds,
      excludedStructureIds: body.excludedStructureIds,
      automaticBookingDefault: body.automaticBookingDefault,
      footballType: body.footballType,
      radiusKm: body.radiusKm,
      environment: null, // l'ambiente si sceglie a ogni ricerca (D33): lo schema lo accetta per compatibilità ma non si salva
      maxPriceCents: body.maxPriceCents,
      ...(body.home === undefined
        ? {}
        : { homeLat: body.home?.lat ?? null, homeLng: body.home?.lng ?? null, homeLabel: body.home?.label ?? null }),
      updatedAt: new Date(),
    };
    const [row] = await db
      .insert(playerPrefs)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: playerPrefs.userId, set: values })
      .returning();
    res.json(prefsView(row));
  });

  /* ───────── Profili di strutture (Trello #100) ───────── */

  r.get("/profiles", async (req, res) => {
    res.json({ profiles: await listProfiles(requireUserId(req)) });
  });

  r.post("/profiles", async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(StructureProfileInputSchema, req.body);
    await assertStructuresExist([...(body.orderedStructureIds ?? []), ...(body.excludedStructureIds ?? [])]);
    res.status(201).json(await profileCall(() => createProfile(userId, body)));
  });

  r.put("/profiles/:id", async (req, res) => {
    const userId = requireUserId(req);
    const id = uuidParam(req, "id");
    const body = parse(StructureProfileInputSchema, req.body);
    await assertStructuresExist([...(body.orderedStructureIds ?? []), ...(body.excludedStructureIds ?? [])]);
    res.json(await profileCall(() => updateProfile(userId, id, body)));
  });

  r.delete("/profiles/:id", async (req, res) => {
    const userId = requireUserId(req);
    const id = uuidParam(req, "id");
    await profileCall(() => deleteProfile(userId, id));
    res.json({ ok: true });
  });

  /** Posizione del giocatore: un solo campo, senza riscrivere le altre preferenze. */
  r.put("/home", async (req, res) => {
    const userId = requireUserId(req);
    const { home, radiusKm } = parse(HomeSchema, req.body);
    res.json(prefsView(await setPlayerHome(userId, home, radiusKm)));
  });

  /* ───────── Canali (UC24) ───────── */

  r.get("/channels", async (req, res) => {
    res.json(await buildChannels(requireUserId(req)));
  });

  r.put("/channels/primary", async (req, res) => {
    const userId = requireUserId(req);
    const { provider } = parse(PrimaryChannelSchema, req.body);
    await setPrimaryChannel(userId, provider);
    res.json(await buildChannels(userId));
  });

  r.post("/channels/email/link", async (req, res) => {
    const userId = requireUserId(req);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    if (!u?.emailVerifiedAt) throw httpError(409, "email_not_verified");
    if (!(await ensureEmailLink(userId, u.email))) throw httpError(409, "email_in_use");
    res.status(201).json(await buildChannels(userId));
  });

  r.delete("/channels/email", async (req, res) => {
    const userId = requireUserId(req);
    if (!(await revokeLink(userId, "email"))) throw httpError(404, "not_linked");
    res.json(await buildChannels(userId));
  });

  /* Telegram: pending -> claimed (webhook) -> completed (conferma PWA, anche in demo). */
  r.post("/channels/telegram/link", linkLimit, async (req, res) => {
    const userId = requireUserId(req);
    try {
      const out = await inShortOperation({ type: "linking", userId, actorRole: "player", channel: "pwa" }, () => createTelegramLinkRequest(userId));
      res.status(201).json(out);
    } catch (e) {
      if (e instanceof LinkError) throw httpError(409, e.reason);
      throw e;
    }
  });
  r.get("/channels/telegram/link", async (req, res) => {
    const s = await getTelegramLinkRequest(requireUserId(req));
    res.json({ ...s, expiresAt: "expiresAt" in s && s.expiresAt ? s.expiresAt.toISOString() : undefined });
  });
  r.post("/channels/telegram/link/confirm", linkLimit, async (req, res) => {
    const out = await confirmTelegramLink(requireUserId(req));
    if (!out.ok) throw httpError(out.reason === "already_linked" ? 409 : 400, out.reason);
    res.json(await buildChannels(requireUserId(req)));
  });
  r.post("/channels/telegram/link/cancel", async (req, res) => {
    await cancelTelegramLink(requireUserId(req));
    res.json({ ok: true });
  });
  r.delete("/channels/telegram", async (req, res) => {
    const userId = requireUserId(req);
    if (!(await revokeLink(userId, "telegram"))) throw httpError(404, "not_linked");
    res.json(await buildChannels(userId));
  });

  /* WhatsApp: codice DM-WA-... inviato al numero business; il link si crea sul webhook firmato. */
  r.post("/channels/whatsapp/link", linkLimit, async (req, res) => {
    const userId = requireUserId(req);
    if (await whatsappExcluded(userId)) throw httpError(403, "plan_required");
    if (await findActiveLink(userId, "whatsapp")) throw httpError(409, "already_linked");
    const out = await inShortOperation({ type: "linking", userId, actorRole: "player", channel: "pwa" }, () => createWhatsAppLinkRequest(userId));
    res.status(201).json({ code: out.code, linkUrl: out.linkUrl, expiresAt: out.expiresAt.toISOString() });
  });
  r.get("/channels/whatsapp/link", async (req, res) => {
    const s = await getWhatsAppLinkStatus(requireUserId(req));
    res.json({ ...s, expiresAt: "expiresAt" in s && s.expiresAt ? s.expiresAt.toISOString() : undefined });
  });
  r.delete("/channels/whatsapp", async (req, res) => {
    const userId = requireUserId(req);
    if (!(await revokeLink(userId, "whatsapp"))) throw httpError(404, "not_linked");
    res.json(await buildChannels(userId));
  });

  /* ───────── Web Push ───────── */

  const subscribe = async (req: import("express").Request, res: import("express").Response) => {
    const userId = requireUserId(req);
    const body = parse(PushSubscriptionSchema, req.body);
    const values = {
      userId,
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      userAgent: req.get("user-agent")?.slice(0, 300) ?? null,
    };
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`push-subs:${userId}`}))`);
      const [mine] = await tx
        .insert(pushSubscriptions)
        .values(values)
        .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh: values.p256dh, auth: values.auth, userAgent: values.userAgent } })
        .returning({ id: pushSubscriptions.id });
      // tetto per utente: resta sempre quella appena registrata, escono le altre in disuso da piu' tempo
      const others = await tx
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(and(eq(pushSubscriptions.userId, userId), ne(pushSubscriptions.id, mine!.id)))
        .orderBy(desc(sql`greatest(${pushSubscriptions.createdAt}, ${pushSubscriptions.lastOkAt})`));
      const extra = others.slice(MAX_PUSH_SUBSCRIPTIONS - 1).map((x) => x.id);
      if (extra.length > 0) await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, extra));
    });
    res.status(201).json({ ok: true });
  };
  const unsubscribe = async (req: import("express").Request, res: import("express").Response) => {
    const userId = requireUserId(req);
    const body = parse(PushUnsubscribeSchema, req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, body.endpoint)));
    res.json({ ok: true });
  };
  /** Stato del dispositivo (Trello #113): «non affidabile» se l'ultima push da confermare e' piu' vecchia dell'attesa e non e' stata confermata. */
  r.post("/push-subscriptions/status", async (req, res) => {
    const userId = requireUserId(req);
    const body = parse(PushStatusRequestSchema, req.body);
    const [row] = await db
      .select({ sentAt: pushSubscriptions.lastAlertSentAt, ackAt: pushSubscriptions.lastAckAt })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, body.endpoint)));
    if (!row) return void res.json({ known: false, stale: false, lastAlertSentAt: null, lastAckAt: null });
    const stale = isDeviceStale({ lastAlertSentAt: row.sentAt, lastAckAt: row.ackAt }, domainConfig.gestorePushAckSeconds);
    res.json({ known: true, stale, lastAlertSentAt: row.sentAt?.toISOString() ?? null, lastAckAt: row.ackAt?.toISOString() ?? null });
  });
  r.post("/push-subscriptions", subscribe);
  r.delete("/push-subscriptions", unsubscribe);
  // alias precedente: docs/02 documenta `/push-subscriptions`
  r.post("/push/subscribe", subscribe);
  r.delete("/push/subscribe", unsubscribe);

  return r;
}
