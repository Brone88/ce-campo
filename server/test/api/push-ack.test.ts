/**
 * Trello #113: push prima, WhatsApp/Telegram come ripiego. Dispatcher (trattenuta, conferma, scadenza), token e rotte di conferma,
 * stato del dispositivo. Le righe sono quelle vere (`search` apre la verifica, `requestMove` la richiesta); il passare del tempo
 * si simula spostando `created_at`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { sent } from "../fakes/providers";
import { schema } from "../../src/db/client";
import { dispatchOnce, flushNotices, processRow } from "../../src/channels/dispatcher";

import { setPresenceProbe } from "../../src/channels/push";
import { ACK_DEVICE_GRACE_MS, ACK_TOKEN_TTL_MS, isDeviceStale, pushReachable, signAckToken, verifyAckToken } from "../../src/channels/push-ack";
import { cancelMoveRequest, requestMove } from "../../src/domain";
import { domainConfig, setDomainConfig } from "../../src/domain/config";
import { isVisible } from "../../src/http/events";
import { setupWebPush, setWebPushTransport, teardownWebPush } from "../../src/http/push";
import * as orchestrator from "../../src/agent/orchestrator";
import { delegate, outbox, search } from "../domain/helpers";
import { app, as, closeDb, db, slot, sleep, waitFor, World } from "./helpers";

afterAll(closeDb);

const pushed: Array<{ endpoint: string; payload: Record<string, string> }> = [];
let saved: number;
let savedMoves: boolean;
let notices: MockInstance<typeof orchestrator.recordNotice>;

beforeEach(() => {
  pushed.length = 0;
  saved = domainConfig.gestorePushAckSeconds;
  savedMoves = domainConfig.moveRequests;
  setDomainConfig({ gestorePushAckSeconds: 90, moveRequests: true });
  setWebPushTransport(async (sub, payload) => void pushed.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as Record<string, string> }));
  setupWebPush();
  notices = vi.spyOn(orchestrator, "recordNotice");
});
afterEach(() => {
  setDomainConfig({ gestorePushAckSeconds: saved, moveRequests: savedMoves });
  teardownWebPush();
  setWebPushTransport(null);
  setPresenceProbe(isVisible);
  notices.mockRestore();
});

const reload = async (id: string) => (await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, id)))[0]!;
/** Un passaggio del dispatcher su quella riga, come dopo `claimDue` (che conta il tentativo). */
const pass = async (id: string) => {
  const r = await reload(id);
  await processRow({ ...r, attempts: r.attempts + 1 });
  await flushNotices();
  return reload(id);
};
/** Fa passare `ms` dalla creazione della riga. */
const age = (id: string, ms: number) =>
  db.execute(`update notifications_outbox set created_at = created_at - interval '${ms} milliseconds' where id = '${id}'` as never);
const pwaNotices = () => notices.mock.calls.filter((c) => c[0].deliveredOn.channel === "pwa").length;
const auditsOf = (id: string) => db.select().from(schema.eventsAudit).where(eq(schema.eventsAudit.entityId, id));

interface Fx {
  w: World;
  s: Awaited<ReturnType<World["structure"]>>;
  f: Awaited<ReturnType<World["field"]>>;
  playerId: string;
}
async function world(opts: { primary?: "whatsapp" | "telegram" | "phone" | "pwa"; sub?: boolean } = {}): Promise<Fx> {
  const w = new World();
  const s = await w.structure();
  const f = await w.field(s.id);
  const p = await w.player({ order: [f.id], auto: true });
  const primary = opts.primary ?? "whatsapp";
  if (primary === "whatsapp") await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "whatsapp", chatId: `+39333${Math.floor(1e6 + Math.random() * 8e6)}`, isPrimary: true });
  if (primary === "telegram") await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "telegram", chatId: `tg-${randomUUID()}`, isPrimary: true });
  if (primary === "pwa") await db.update(schema.users).set({ phoneVerifiedAt: null, phoneE164: null }).where(eq(schema.users.id, s.gestoreId));
  if (opts.sub !== false) await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
  return { w, s, f, playerId: p.id };
}
let day = 100;
const newCheck = async (fx: Fx) => {
  await search(fx.playerId, slot(day++));
  const [row] = await outbox({ kind: "check.request", structureId: fx.s.id });
  return row!;
};
const resetSent = () => {
  sent.whatsapp.length = 0;
  sent.telegram.length = 0;
};

describe("verifica: la riga viene trattenuta e poi confermata o inviata", () => {
  it("primo giro: trattenuta (pending, pushHold, nextAttemptAt = creazione + 90 s), nessuna chiamata al provider, notizia PWA una volta sola", async () => {
    resetSent();
    const row = await newCheck(await world());
    const after = await pass(row.id);
    expect(after.status).toBe("pending");
    expect((after.payload as { pushHold?: boolean }).pushHold).toBe(true);
    expect(Math.abs(after.nextAttemptAt.getTime() - (row.createdAt.getTime() + 90_000))).toBeLessThan(50);
    expect(after.attempts).toBe(0);
    expect(sent.whatsapp).toHaveLength(0);
    expect(pwaNotices()).toBe(1);
    // ripresa prima della scadenza: ancora trattenuta, nessun doppione
    await pass(row.id);
    expect(pwaNotices()).toBe(1);
  });

  it("conferma e poi scadenza: riga sent / push_acked, nessun invio, audit acked", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    const { markAlertAcked } = await import("../../src/channels/push-ack");
    await markAlertAcked("check", (row.payload as { checkId: string }).checkId, "push");
    await age(row.id, 100_000);
    const after = await pass(row.id);
    expect(after).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);
    expect(pwaNotices()).toBe(1);
    expect((await auditsOf(row.id)).find((a) => a.type === "notification.push_wait")?.payload).toMatchObject({ outcome: "acked", via: "push" });
  });

  it("conferma prima del primo giro: la riga si chiude subito, con la notizia PWA", async () => {
    resetSent();
    const row = await newCheck(await world());
    const { markAlertAcked } = await import("../../src/channels/push-ack");
    await markAlertAcked("check", (row.payload as { checkId: string }).checkId, "page");
    const after = await pass(row.id);
    expect(after).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);
    expect(pwaNotices()).toBe(1);
  });

  it("nessuna conferma: alla scadenza parte WhatsApp, la notizia PWA non si ripete, audit fallback", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    await age(row.id, 100_000);
    const after = await pass(row.id);
    expect(after.status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
    expect(pwaNotices()).toBe(1);
    expect((await auditsOf(row.id)).find((a) => a.type === "notification.push_wait")?.payload).toMatchObject({ outcome: "fallback" });
  });

  it("canale principale Telegram: trattenuta anche lei", async () => {
    resetSent();
    const row = await newCheck(await world({ primary: "telegram" }));
    expect((await pass(row.id)).status).toBe("pending");
    expect(sent.telegram).toHaveLength(0);
    await age(row.id, 100_000);
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.telegram).toHaveLength(1);
  });

  it("nessuna iscrizione e portale non visibile: parte subito", async () => {
    resetSent();
    const row = await newCheck(await world({ sub: false }));
    const after = await pass(row.id);
    expect(after.status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
    expect(pwaNotices()).toBe(1);
  });

  it("solo il portale visibile (nessuna iscrizione): trattenuta", async () => {
    resetSent();
    const fx = await world({ sub: false });
    setPresenceProbe((u) => u === fx.s.gestoreId);
    const row = await newCheck(fx);
    expect((await pass(row.id)).status).toBe("pending");
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("senza sender push registrato: parte subito anche con l'iscrizione", async () => {
    resetSent();
    teardownWebPush();
    const row = await newCheck(await world());
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
  });

  it("impostazione a 0: parte subito, come prima", async () => {
    resetSent();
    setDomainConfig({ gestorePushAckSeconds: 0 });
    const row = await newCheck(await world());
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
  });

  it("telefono o PWA come canale principale: invariati (nessuna trattenuta)", async () => {
    for (const primary of ["phone", "pwa"] as const) {
      resetSent();
      const row = await newCheck(await world({ primary }));
      const after = await pass(row.id);
      expect(after).toMatchObject({ status: "sent", lastError: primary === "phone" ? "phone_primary_pwa_only" : "pwa_only" });
      expect((after.payload as { pushHold?: boolean }).pushHold).toBeUndefined();
      expect(sent.whatsapp).toHaveLength(0);
    }
  });

  it("verifica che riceve risposta durante l'attesa: la riga non parte (failed, cancelled:not_pending)", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    await db.update(schema.availabilityChecks).set({ status: "ANSWERED" }).where(eq(schema.availabilityChecks.id, (row.payload as { checkId: string }).checkId));
    await age(row.id, 100_000);
    expect(await pass(row.id)).toMatchObject({ status: "failed", lastError: "cancelled:not_pending" });
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("«sì» senza campo durante l'attesa: la riga non parte", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    await db.update(schema.availabilityChecks).set({ yesAt: new Date() }).where(eq(schema.availabilityChecks.id, (row.payload as { checkId: string }).checkId));
    await age(row.id, 100_000);
    expect(await pass(row.id)).toMatchObject({ status: "failed", lastError: "cancelled:not_pending" });
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("la conferma di un secondo gestore della struttura ferma il ripiego", async () => {
    resetSent();
    const fx = await world();
    const [other] = await db.insert(schema.users).values({ role: "gestore", name: "Altro", email: `${randomUUID()}@test.local` }).returning();
    await db.insert(schema.structureMembers).values({ structureId: fx.s.id, userId: other!.id });
    const [sub] = await db.insert(schema.pushSubscriptions).values({ userId: other!.id, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "p".repeat(20), auth: "a".repeat(16) }).returning();
    const row = await newCheck(fx);
    await pass(row.id);
    const t = signAckToken({ subscriptionId: sub!.id, kind: "check", refId: (row.payload as { checkId: string }).checkId });
    expect((await request(app).post(`/api/push/ack?t=${t}`)).status).toBe(204);
    await age(row.id, 100_000);
    expect(await pass(row.id)).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("booking.notice: invariato (parte subito anche con la push raggiungibile)", async () => {
    resetSent();
    const fx = await world();
    const [row] = await db.insert(schema.notificationsOutbox).values({ kind: "booking.notice", userId: fx.s.gestoreId, structureId: fx.s.id, payload: { code: "CC-1", fieldName: "Campo", structureName: "S", startAt: new Date().toISOString(), endAt: new Date().toISOString() } }).returning();
    const after = await pass(row!.id);
    expect(after.status).toBe("sent");
    expect((after.payload as { pushHold?: boolean }).pushHold).toBeUndefined();
  });

  it("cancelCheckOutbox ritira anche la riga trattenuta", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    const { cancelCheckOutbox } = await import("../../src/domain/slots");
    await db.transaction((tx) => cancelCheckOutbox(tx as never, [(row.payload as { checkId: string }).checkId], "test"));
    expect(await reload(row.id)).toMatchObject({ status: "failed", lastError: "cancelled:test" });
  });
});

describe("richiesta di spostamento del giocatore", () => {
  const newMove = async (fx: Fx, d: number) => {
    const start = slot(d, 20);
    await delegate(fx.s, fx.f.id, start);
    const b = await (await import("../domain/helpers")).bookingOfSearch((await search(fx.playerId, start)).id);
    const r = await requestMove({ bookingId: b!.id, startAt: slot(d, 22), actor: { userId: fx.playerId, role: "player", channel: "pwa" } });
    if (r.status !== "requested") throw new Error(JSON.stringify(r));
    const [row] = await outbox({ kind: "gestore.move_request", structureId: fx.s.id });
    return { row: row!, requestId: (r as { requestId: string }).requestId };
  };

  it("trattenuta, poi WhatsApp alla scadenza; se la richiesta si chiude nell'attesa non parte nulla", async () => {
    resetSent();
    const fx = await world();
    const { row, requestId } = await newMove(fx, 110);
    expect((await pass(row.id)).status).toBe("pending");
    expect(sent.whatsapp).toHaveLength(0);
    await db.update(schema.changeRequests).set({ status: "declined" }).where(eq(schema.changeRequests.id, requestId));
    await age(row.id, 100_000);
    expect(await pass(row.id)).toMatchObject({ status: "failed", lastError: "cancelled:not_pending" });
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("ritirata dal dominio durante l'attesa (retireRequestOutbox): non parte nulla", async () => {
    resetSent();
    const fx = await world();
    const { row, requestId } = await newMove(fx, 111);
    await pass(row.id);
    await cancelMoveRequest({ requestId, actor: { userId: fx.playerId, role: "player", channel: "pwa" } });
    expect((await reload(row.id)).status).toBe("failed");
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("senza conferma parte WhatsApp; con la conferma della pagina si chiude push_acked", async () => {
    resetSent();
    const fx = await world();
    const { row } = await newMove(fx, 112);
    await pass(row.id);
    await age(row.id, 100_000);
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);

    resetSent();
    const fx2 = await world();
    const m2 = await newMove(fx2, 113);
    await pass(m2.row.id);
    expect((await as(fx2.s.gestoreId).post(`/api/gestore/alerts/ack?kind=move&id=${m2.requestId}`)).status).toBe(204);
    await age(m2.row.id, 100_000);
    expect(await pass(m2.row.id)).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);
  });
});

describe("ackUrl nei payload e conferma dal service worker", () => {
  it("check.created e move.requested portano ackUrl assoluto, booking.committed no; lastAlertSentAt si aggiorna", async () => {
    const fx = await world();
    await search(fx.playerId, slot(120));
    await waitFor(() => (pushed.some((m) => m.payload.title === "Verifica disponibilità") ? true : undefined));
    const m = pushed.find((x) => x.payload.title === "Verifica disponibilità")!;
    expect(m.payload.ackUrl).toMatch(/^http:\/\/localhost:3000\/api\/push\/ack\?t=[\w.-]+$/);
    // l'istante si scrive subito dopo l'invio
    const sub = await waitFor(async () => (await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId))).find((x) => x.lastAlertSentAt));
    expect(verifyAckToken(new URL(m.payload.ackUrl!).searchParams.get("t"))).toMatchObject({ subscriptionId: sub!.id, kind: "check" });

    const p2 = await fx.w.player({ order: [fx.f.id], auto: true });
    const start = slot(121, 20);
    await delegate(fx.s, fx.f.id, start);
    const b = await (await import("../domain/helpers")).bookingOfSearch((await search(p2.id, start)).id);
    await requestMove({ bookingId: b!.id, startAt: slot(121, 22), actor: { userId: p2.id, role: "player", channel: "pwa" } });
    await waitFor(() => (pushed.some((x) => x.payload.title === "Richiesta di spostamento") ? true : undefined));
    expect(pushed.find((x) => x.payload.title === "Richiesta di spostamento")!.payload.ackUrl).toContain("/api/push/ack?t=");

    const { bus } = await import("../../src/domain/ports");
    bus.publish({ type: "booking.committed", userId: fx.playerId, bookingId: b!.id, structureId: fx.s.id });
    await waitFor(() => (pushed.some((x) => x.payload.title === "Prenotazione effettuata") ? true : undefined));
    expect(pushed.find((x) => x.payload.title === "Prenotazione effettuata")!.payload.ackUrl).toBeUndefined();
  });

  it("andata e ritorno del token: sets last_ack_at e il marcatore sulla riga; senza cookie e senza body", async () => {
    const fx = await world();
    const row = await newCheck(fx);
    await waitFor(() => (pushed.length ? true : undefined));
    const url = new URL(pushed.at(-1)!.payload.ackUrl!);
    const res = await request(app).post(`${url.pathname}${url.search}`).set("Origin", "http://localhost:5173");
    expect(res.status).toBe(204);
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    expect(sub!.lastAckAt).toBeTruthy();
    const after = await reload(row.id);
    expect(after.payload).toMatchObject({ pushAckVia: "push" });
    expect((after.payload as { pushAckAt?: string }).pushAckAt).toBeTruthy();
    expect(after.nextAttemptAt.getTime()).toBe(row.nextAttemptAt.getTime());
  });

  it("token alterato, scaduto o non firmato: 204 senza effetti", async () => {
    const fx = await world();
    const row = await newCheck(fx);
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    const checkId = (row.payload as { checkId: string }).checkId;
    const good = signAckToken({ subscriptionId: sub!.id, kind: "check", refId: checkId });
    const tampered = `${good.slice(0, 10)}${good[10] === "A" ? "B" : "A"}${good.slice(11)}`;
    const expired = signAckToken({ subscriptionId: sub!.id, kind: "check", refId: checkId, exp: Date.now() - ACK_DEVICE_GRACE_MS - 1000 });
    for (const t of [tampered, expired, "garbage", ""]) {
      expect((await request(app).post(`/api/push/ack?t=${t}`)).status).toBe(204);
    }
    expect((await request(app).post("/api/push/ack")).status).toBe(204);
    expect(verifyAckToken(good)).not.toBeNull();
    expect(verifyAckToken(tampered)).toBeNull();
    expect(verifyAckToken(expired)).toBeNull();
    expect(ACK_TOKEN_TTL_MS).toBe(3_600_000);
    // scaduto da poco: la firma regge, il dispositivo si conferma ma la riga no
    const recent = signAckToken({ subscriptionId: sub!.id, kind: "check", refId: checkId, exp: Date.now() - 1000 });
    expect(verifyAckToken(recent)).toBeNull();
    expect(verifyAckToken(recent, ACK_DEVICE_GRACE_MS)).not.toBeNull();
    const [after] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, sub!.id));
    expect(after!.lastAckAt).toBeNull();
    expect((await reload(row.id)).payload).not.toHaveProperty("pushAckAt");
  });
});

describe("POST /api/gestore/alerts/ack", () => {
  it("struttura sbagliata: 403; la propria: marcatore sulla riga e 204; query non valida: 400", async () => {
    const fx = await world();
    const other = await world();
    const row = await newCheck(fx);
    const checkId = (row.payload as { checkId: string }).checkId;
    expect((await as(other.s.gestoreId).post(`/api/gestore/alerts/ack?kind=check&id=${checkId}`)).status).toBe(403);
    expect((await as(fx.s.gestoreId).post(`/api/gestore/alerts/ack?kind=check&id=${randomUUID()}`)).status).toBe(403);
    expect((await as(fx.s.gestoreId).post("/api/gestore/alerts/ack?kind=x&id=nope")).status).toBe(400);
    expect((await reload(row.id)).payload).not.toHaveProperty("pushAckAt");
    expect((await as(fx.s.gestoreId).post(`/api/gestore/alerts/ack?kind=check&id=${checkId}`)).status).toBe(204);
    expect((await reload(row.id)).payload).toMatchObject({ pushAckVia: "page" });
    // un secondo avviso non sovrascrive il primo
    const first = (await reload(row.id)).payload as { pushAckAt: string };
    await sleep(5);
    await as(fx.s.gestoreId).post(`/api/gestore/alerts/ack?kind=check&id=${checkId}`);
    expect(((await reload(row.id)).payload as { pushAckAt: string }).pushAckAt).toBe(first.pushAckAt);
  });
});

describe("POST /api/me/push-subscriptions/status", () => {
  it("sconosciuta: known false; stale solo con ultimo invio piu' vecchio dell'attesa e senza conferma successiva", async () => {
    const fx = await world();
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    const status = async (endpoint: string) => (await as(fx.s.gestoreId).post("/api/me/push-subscriptions/status").send({ endpoint })).body as Record<string, unknown>;
    expect(await status("https://fcm.googleapis.com/fcm/send/unknown")).toMatchObject({ known: false, stale: false });
    expect(await status(sub!.endpoint)).toMatchObject({ known: true, stale: false, lastAlertSentAt: null, lastAckAt: null });
    const set = (v: Partial<typeof schema.pushSubscriptions.$inferInsert>) => db.update(schema.pushSubscriptions).set(v).where(eq(schema.pushSubscriptions.id, sub!.id));
    const ago = (s: number) => new Date(Date.now() - s * 1000);
    await set({ lastAlertSentAt: ago(30) }); // piu' recente dell'attesa
    expect((await status(sub!.endpoint)).stale).toBe(false);
    await set({ lastAlertSentAt: ago(200), lastAckAt: null });
    expect((await status(sub!.endpoint)).stale).toBe(true);
    await set({ lastAckAt: ago(300) }); // conferma precedente all'ultimo invio
    expect((await status(sub!.endpoint)).stale).toBe(true);
    await set({ lastAckAt: ago(150) });
    expect(await status(sub!.endpoint)).toMatchObject({ stale: false, known: true });
    // la subscription di un altro utente non si vede
    const p = await new World().player();
    expect((await as(p.id).post("/api/me/push-subscriptions/status").send({ endpoint: sub!.endpoint })).body).toMatchObject({ known: false });
  });
});

describe("conferma in corsa, dispositivi non affidabili, impostazione cambiata (Fable review)", () => {
  const claimPass = async (id: string) => {
    // la riga passa in testa alla coda: dispatchOnce(1) prende lei
    await db.execute(`update notifications_outbox set next_attempt_at = '1990-01-01' where id = '${id}'` as never);
    expect(await dispatchOnce(1)).toBe(1);
    await flushNotices();
    return reload(id);
  };
  const checkIdOf = (r: { payload: unknown }) => (r.payload as { checkId: string }).checkId;

  it("dispatchOnce: trattenuta, conferma, scaduta -> push_acked; senza conferma -> WhatsApp", async () => {
    resetSent();
    const row = await newCheck(await world());
    const held = await claimPass(row.id);
    expect(held).toMatchObject({ status: "pending", attempts: 0 });
    expect((held.payload as { pushHold?: boolean }).pushHold).toBe(true);
    const { markAlertAcked } = await import("../../src/channels/push-ack");
    await markAlertAcked("check", checkIdOf(row), "push");
    await age(row.id, 100_000);
    expect(await claimPass(row.id)).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);

    const row2 = await newCheck(await world());
    await claimPass(row2.id);
    await age(row2.id, 100_000);
    expect((await claimPass(row2.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
    expect(pwaNotices()).toBe(2);
  });

  it("conferma arrivata tra claimDue e invio: la riga si chiude push_acked, nessun WhatsApp", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    await age(row.id, 100_000);
    const snapshot = { ...(await reload(row.id)), attempts: 1 }; // lo stato letto da claimDue, senza marcatore
    const { markAlertAcked } = await import("../../src/channels/push-ack");
    await markAlertAcked("check", checkIdOf(row), "push");
    await processRow(snapshot);
    expect(await reload(row.id)).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect(sent.whatsapp).toHaveLength(0);
  });

  it("impostazione portata a 0 durante l'attesa: confermata -> push_acked; non confermata -> parte dopo il controllo di stato", async () => {
    resetSent();
    const a = await newCheck(await world());
    await pass(a.id);
    const b = await newCheck(await world());
    await pass(b.id);
    const c = await newCheck(await world());
    await pass(c.id);
    setDomainConfig({ gestorePushAckSeconds: 0 });
    const { markAlertAcked } = await import("../../src/channels/push-ack");
    await markAlertAcked("check", checkIdOf(a), "push");
    expect(await pass(a.id)).toMatchObject({ status: "sent", lastError: "push_acked" });
    expect((await pass(b.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
    await db.update(schema.availabilityChecks).set({ status: "ANSWERED" }).where(eq(schema.availabilityChecks.id, checkIdOf(c)));
    expect(await pass(c.id)).toMatchObject({ status: "failed", lastError: "cancelled:not_pending" });
    expect(sent.whatsapp).toHaveLength(1);
  });

  it("errore ritentabile dopo il rilascio: la riga rientra, riparte senza un secondo audit di ripiego e senza notizia PWA doppia", async () => {
    resetSent();
    const row = await newCheck(await world());
    await pass(row.id);
    await age(row.id, 100_000);
    const { failNext } = await import("../fakes/providers");
    const { ProviderError } = await import("../../src/metering/providers/errors");
    failNext.whatsapp = new ProviderError("Telnyx /messages/whatsapp 503: unavailable", "telnyx", true, "503");
    const retry = await pass(row.id);
    expect(retry.status).toBe("pending");
    expect(sent.whatsapp).toHaveLength(0);
    await db.execute(`update notifications_outbox set next_attempt_at = now() where id = '${row.id}'` as never);
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);
    expect((await auditsOf(row.id)).filter((a) => a.type === "notification.push_wait")).toHaveLength(1);
    expect(pwaNotices()).toBe(1);
  });

  it("canale forzato ed email come principale: invariati", async () => {
    resetSent();
    const fx = await world();
    const row = await newCheck(fx);
    await db.update(schema.notificationsOutbox).set({ channel: "whatsapp" }).where(eq(schema.notificationsOutbox.id, row.id));
    expect((await pass(row.id)).status).toBe("sent");
    expect(sent.whatsapp).toHaveLength(1);

    resetSent();
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const p = await w.player({ order: [f.id], auto: true });
    await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "email", externalUserId: `e-${randomUUID()}`, isPrimary: true });
    await db.insert(schema.pushSubscriptions).values({ userId: s.gestoreId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "p".repeat(20), auth: "a".repeat(16) });
    await search(p.id, slot(day++));
    const [mail] = await outbox({ kind: "check.request", structureId: s.id });
    const after = await pass(mail!.id);
    expect(after.status).toBe("sent");
    expect((after.payload as { pushHold?: boolean }).pushHold).toBeUndefined();
  });

  it("dispositivi non affidabili non trattengono il messaggio; con l'impostazione a 0 nessun dispositivo e' non affidabile", async () => {
    const fx = await world();
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    const set = (v: Partial<typeof schema.pushSubscriptions.$inferInsert>) => db.update(schema.pushSubscriptions).set(v).where(eq(schema.pushSubscriptions.id, sub!.id));
    expect(await pushReachable(fx.s.id)).toBe(true); // mai avvisato: affidabile
    await set({ lastAlertSentAt: new Date(Date.now() - 200_000), lastAckAt: null });
    expect(await pushReachable(fx.s.id)).toBe(false);
    setPresenceProbe((u) => u === fx.s.gestoreId);
    expect(await pushReachable(fx.s.id)).toBe(true); // il portale visibile basta
    setPresenceProbe(isVisible);
    await set({ lastAckAt: new Date() });
    expect(await pushReachable(fx.s.id)).toBe(true);
    const old = { lastAlertSentAt: new Date(Date.now() - 200_000), lastAckAt: null };
    expect(isDeviceStale(old, 90)).toBe(true);
    expect(isDeviceStale(old, 0)).toBe(false);
    expect(isDeviceStale({ lastAlertSentAt: null, lastAckAt: null }, 90)).toBe(false);
  });

  it("con l'attesa a 0 lo stato del dispositivo non e' mai «stale»", async () => {
    const fx = await world();
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    await db.update(schema.pushSubscriptions).set({ lastAlertSentAt: new Date(Date.now() - 500_000) }).where(eq(schema.pushSubscriptions.id, sub!.id));
    const st = async () => (await as(fx.s.gestoreId).post("/api/me/push-subscriptions/status").send({ endpoint: sub!.endpoint })).body as { stale: boolean };
    expect((await st()).stale).toBe(true);
    setDomainConfig({ gestorePushAckSeconds: 0 });
    expect((await st()).stale).toBe(false);
  });

  it("token scaduto da poco: conferma il dispositivo ma non la riga", async () => {
    const fx = await world();
    const row = await newCheck(fx);
    const [sub] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    const t = signAckToken({ subscriptionId: sub!.id, kind: "check", refId: checkIdOf(row), exp: Date.now() - 60_000 });
    expect((await request(app).post(`/api/push/ack?t=${t}`)).status).toBe(204);
    const [after] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, sub!.id));
    expect(after!.lastAckAt).toBeTruthy();
    expect((await reload(row.id)).payload).not.toHaveProperty("pushAckAt");
  });

  it("una conferma arrivata durante l'invio non risulta precedente a lastAlertSentAt (istante preso prima del trasporto)", async () => {
    const fx = await world();
    setWebPushTransport(async (sub, payload) => {
      const url = new URL((JSON.parse(payload) as { ackUrl: string }).ackUrl);
      await sleep(5);
      await request(app).post(`${url.pathname}${url.search}`);
      pushed.push({ endpoint: sub.endpoint, payload: {} });
    });
    await search(fx.playerId, slot(day++));
    await waitFor(() => (pushed.length ? true : undefined));
    await sleep(100);
    const [r] = await db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, fx.s.gestoreId));
    expect(r!.lastAlertSentAt).toBeTruthy();
    expect(r!.lastAckAt!.getTime()).toBeGreaterThanOrEqual(r!.lastAlertSentAt!.getTime());
    expect(isDeviceStale({ lastAlertSentAt: r!.lastAlertSentAt, lastAckAt: r!.lastAckAt }, 0.001, Date.now() + 10_000)).toBe(false);
  });
});
