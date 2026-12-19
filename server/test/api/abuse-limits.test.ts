/** Trello #155: limiti contro l'abuso (push, SSE, ricerche, export, WhatsApp da sconosciuti, chiamate in ingresso, tool vocali). */
import { randomUUID } from "node:crypto";
import http from "node:http";
import { and, eq, like } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isPushEndpoint } from "@cecampo/shared";
import * as orchestrator from "../../src/agent/orchestrator";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { dispatchWaits, flushNotices, processRow } from "../../src/channels/dispatcher";
import { claimUnlinkedReply, unlinkedReplyLimits } from "../../src/channels/events";
import { createWhatsAppLinkRequest } from "../../src/channels/linking";
import { sendPush, setPushSender } from "../../src/channels/push";
import { getVoiceContext, isCallOver, markActiveCall, saveCallToken, setVoiceContext, TOOL_AFTER_END_MS } from "../../src/channels/voice-context";
import { INBOUND_MAX_CALL_MS, maxCallMs, runVoiceHangup } from "../../src/channels/voice-hangup";
import { cancelSearch, createSearch, installScheduler, previewSearch } from "../../src/domain";
import { searchLimits } from "../../src/domain/search-limits";
import { EVICTED_RETRY_MS, isVisible, liveConnectionCount, MAX_CONNECTIONS_PER_USER } from "../../src/http/events";
import { MAX_PUSH_SUBSCRIPTIONS, pushLimits, setupWebPush, setWebPushTransport, teardownWebPush, type WebPushTransport } from "../../src/http/push";
import { ProviderError } from "../../src/metering/providers/errors";
import { csvCell } from "../../src/routes/admin/report";
import { onAnswered } from "../../src/routes/webhooks/telnyx-voice";
import { app, as, closeDb, db, listen, sent, sessionCookie, slot, waitFor, World } from "./helpers";

vi.mock("../../src/channels/telnyx-signature", () => ({ verifyTelnyxRequest: () => true }));

const world = new World();
afterAll(async () => {
  await world.cleanup();
  await closeDb();
});

const FCM = "https://fcm.googleapis.com/fcm/send/";
const keys = { p256dh: "p".repeat(30), auth: "a".repeat(16) };
const never = () => new Promise<void>(() => undefined);

describe("push: solo servizi noti, invii con un limite di tempo", () => {
  const { pushSubscriptions: subs } = schema;
  const insert = (userId: string, endpoint: string, extra: Partial<typeof subs.$inferInsert> = {}) => db.insert(subs).values({ userId, endpoint, ...keys, ...extra });
  const endpointsOf = async (userId: string) => (await db.select({ e: subs.endpoint }).from(subs).where(eq(subs.userId, userId))).map((r) => r.e);
  const useTransport = (t: WebPushTransport) => {
    setWebPushTransport(t);
    setupWebPush();
  };
  const deadline = pushLimits.sendDeadlineMs;
  const waits = { ...dispatchWaits };
  afterEach(() => {
    teardownWebPush();
    setWebPushTransport(null);
    pushLimits.sendDeadlineMs = deadline;
    Object.assign(dispatchWaits, waits);
  });

  it("riconosce gli endpoint dei servizi push e rifiuta tutto il resto", () => {
    for (const ok of [
      `${FCM}abc:APA91b`,
      "https://android.googleapis.com/gcm/send/x",
      "https://updates.push.services.mozilla.com/wpush/v2/x",
      "https://wns2-par02p.notify.windows.com/w/?token=BQ%3d",
      "https://web.push.apple.com/Qx",
    ])
      expect(isPushEndpoint(ok), ok).toBe(true);
    for (const bad of [
      "http://fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com@evil.example/x",
      "https://evil.example\\@fcm.googleapis.com/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilfcm.googleapis.com/x",
      "https://evilpush.apple.com/x",
      "https://push.apple.com.evil.example/x",
      "https://127.0.0.1/x",
      "https://postgres/x",
      "non un url",
    ])
      expect(isPushEndpoint(bad), bad).toBe(false);
  });

  it("iscrizione a un host qualsiasi: 400; togliere e leggere lo stato di una riga vecchia funziona ancora", async () => {
    const p = await world.player();
    const bad = `https://internal.example/${randomUUID()}`;
    expect((await as(p.id).post("/api/me/push-subscriptions").send({ endpoint: bad, keys })).status).toBe(400);
    expect(await endpointsOf(p.id)).toEqual([]);
    await insert(p.id, bad);
    expect((await as(p.id).post("/api/me/push-subscriptions/status").send({ endpoint: bad })).body).toMatchObject({ known: true });
    expect((await as(p.id).delete("/api/me/push-subscriptions").send({ endpoint: bad })).status).toBe(200);
    expect(await endpointsOf(p.id)).toEqual([]);
  });

  it("una riga vecchia non valida si cancella senza inviare; quella buona riceve", async () => {
    const p = await world.player();
    const good = FCM + randomUUID();
    await insert(p.id, `https://internal.example/${randomUUID()}`);
    await insert(p.id, good);
    const hit: string[] = [];
    useTransport(async (s, _b, o) => {
      hit.push(s.endpoint);
      expect(o.timeout).toBe(10_000);
    });
    await sendPush(p.id, { title: "t", body: "b" });
    expect(hit).toEqual([good]);
    expect(await endpointsOf(p.id)).toEqual([good]);
  });

  it("un endpoint che non risponde mai non blocca: l'invio scade e gli altri dispositivi ricevono", async () => {
    const p = await world.player();
    const dead = FCM + randomUUID();
    const good = FCM + randomUUID();
    await insert(p.id, dead);
    await insert(p.id, good);
    pushLimits.sendDeadlineMs = 100;
    const hit: string[] = [];
    useTransport((s) => (s.endpoint === dead ? never() : (hit.push(s.endpoint), Promise.resolve())));
    await sendPush(p.id, { title: "t", body: "b" });
    expect(hit).toEqual([good]);
    expect((await endpointsOf(p.id)).sort()).toEqual([dead, good].sort());
  });

  it("al massimo 10 iscrizioni: esce quella in disuso da piu' tempo, mai la nuova ne' una vecchia ancora usata", async () => {
    const p = await world.player();
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const used = FCM + randomUUID();
    const stale = FCM + randomUUID();
    await insert(p.id, used, { createdAt: day(400), lastOkAt: day(0) });
    await insert(p.id, stale, { createdAt: day(300) });
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS - 2; i++) await insert(p.id, FCM + randomUUID(), { createdAt: day(10 + i) });
    const fresh = FCM + randomUUID();
    expect((await as(p.id).post("/api/me/push-subscriptions").send({ endpoint: fresh, keys })).status).toBe(201);
    const left = await endpointsOf(p.id);
    expect(left).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(left).toContain(fresh);
    expect(left).toContain(used);
    expect(left).not.toContain(stale);
  });

  it("il dispatcher non aspetta oltre il limite una push appesa: la riga si chiude", async () => {
    const p = await world.player();
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ userId: p.id, kind: "player.search_exhausted", payload: { startAt: slot(1).toISOString() }, nextAttemptAt: new Date("2099-01-01T00:00:00Z") })
      .returning();
    dispatchWaits.pushMs = 100;
    setPushSender(never);
    await processRow({ ...row!, attempts: 1 });
    await flushNotices();
    const [after] = await db.select().from(schema.notificationsOutbox).where(eq(schema.notificationsOutbox.id, row!.id));
    expect(after!.status).toBe("sent");
  });

  it("la coda della chat del gestore ferma (turno lungo) non blocca il dispatcher", async () => {
    const s = await world.structure();
    const chatId = String(Math.floor(1e9 + Math.random() * 8e9));
    await db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "telegram", chatId, externalUserId: chatId, isPrimary: true });
    const [row] = await db
      .insert(schema.notificationsOutbox)
      .values({ userId: s.gestoreId, structureId: s.id, kind: "gestore.booking_cancelled", payload: { startAt: slot(1).toISOString(), endAt: slot(1, 21, 30).toISOString() }, nextAttemptAt: new Date("2099-01-01T00:00:00Z") })
      .returning();
    dispatchWaits.chatMs = 100;
    let free = () => undefined as void;
    const notice = vi.spyOn(orchestrator, "recordNotice").mockReturnValue(new Promise<void>((r) => (free = r)));
    try {
      await processRow({ ...row!, attempts: 1 });
      expect(sent.telegram.some((m) => m.chatId === chatId)).toBe(true);
      expect(notice).toHaveBeenCalled();
    } finally {
      free();
      await flushNotices();
      notice.mockRestore();
    }
  });

  it("Resend che non risponde: errore ritentabile entro il limite", async () => {
    const real = await vi.importActual<typeof import("../../src/metering/providers/resend")>("../../src/metering/providers/resend");
    real.setResendClient({ emails: { send: never } } as never);
    vi.useFakeTimers();
    try {
      const out = real.sendEmail({ to: "a@test.invalid", subject: "s", html: "<p>x</p>" }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(real.RESEND_TIMEOUT_MS);
      const e = await out;
      expect(e).toBeInstanceOf(ProviderError);
      expect((e as ProviderError).retryable).toBe(true);
    } finally {
      vi.useRealTimers();
      real.setResendClient(null);
    }
  });
});

describe("SSE: connessioni per utente", () => {
  interface Tab {
    id: string;
    raw: () => string;
    ended: () => boolean;
    close: () => void;
  }
  async function openTab(base: string, userId: string): Promise<Tab> {
    const id = randomUUID();
    const cookie = await sessionCookie(userId);
    return new Promise((resolve, reject) => {
      let raw = "";
      let ended = false;
      const req = http.get(`${base}/api/events?tab=${id}`, { headers: { Cookie: cookie }, agent: false }, (res) => {
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c));
        res.on("end", () => (ended = true));
        res.on("error", () => undefined);
        resolve({ id, raw: () => raw, ended: () => ended, close: () => req.destroy() });
      });
      req.on("error", (e) => ((e as NodeJS.ErrnoException).code === "ECONNRESET" ? undefined : reject(e)));
    });
  }
  const show = async (base: string, userId: string, tab: string) =>
    (await fetch(`${base}/api/events/presence?tab=${tab}&visible=1`, { method: "POST", headers: { Cookie: await sessionCookie(userId) } })).status;

  it("la nona chiude la piu' vecchia non visibile, che riprova solo dopo minuti; la scheda visibile resta e la presenza e' giusta", async () => {
    const p = await world.player();
    const other = await world.player();
    const srv = await listen();
    const tabs: Tab[] = [];
    try {
      const stranger = await openTab(srv.base, other.id);
      for (let i = 0; i < MAX_CONNECTIONS_PER_USER; i++) tabs.push(await openTab(srv.base, p.id));
      expect(await show(srv.base, p.id, tabs[0]!.id)).toBe(204);
      tabs.push(await openTab(srv.base, p.id));
      await waitFor(() => (tabs[1]!.ended() ? true : undefined));
      const retries = [...tabs[1]!.raw().matchAll(/^retry: (\d+)$/gm)].map((m) => Number(m[1]));
      expect(retries.at(-1)).toBeGreaterThanOrEqual(EVICTED_RETRY_MS);
      expect(tabs.filter((t) => t.ended())).toHaveLength(1);
      expect(isVisible(p.id)).toBe(true);
      expect(liveConnectionCount()).toBe(MAX_CONNECTIONS_PER_USER + 1);
      expect(await show(srv.base, p.id, tabs[1]!.id)).toBe(409);
      expect(await show(srv.base, p.id, tabs.at(-1)!.id)).toBe(204);
      expect(stranger.ended()).toBe(false);
      stranger.close();
    } finally {
      for (const t of tabs) t.close();
      await srv.close();
    }
  });
});

describe("ricerche: limite per utente e anticipo massimo", () => {
  const { searches } = schema;
  const saved = { ...searchLimits };
  afterEach(() => void Object.assign(searchLimits, saved));
  const scene = async () => {
    const s = await world.structure();
    const f = await world.field(s.id);
    return world.player({ order: [f.id] });
  };
  /** Ricerche gia' chiuse, create `ago` ms fa. */
  const past = (userId: string, n: number, ago: number) =>
    db.insert(searches).values(Array.from({ length: n }, () => ({ userId, snapshot: {}, mode: "manual" as const, status: "CANCELLED" as const, startAt: slot(1), endAt: slot(1, 21, 30), createdAt: new Date(Date.now() - ago) })));
  const H = 3_600_000;

  it("crea e annulla in ciclo: la undicesima in un'ora e' rifiutata (429), anche in anteprima", async () => {
    const p = await scene();
    for (let i = 0; i < saved.perHour; i++) {
      const r = await createSearch(p.id, { startAt: slot(2) });
      if (!r.ok) throw new Error(JSON.stringify(r));
      await cancelSearch(p.id, r.search.id);
    }
    const res = await as(p.id).post("/api/searches").send({ startAt: slot(2).toISOString() });
    expect([res.status, res.body.error]).toEqual([429, "too_many_searches"]);
    expect((await as(p.id).post("/api/searches/preview").send({ startAt: slot(2).toISOString() })).status).toBe(429);
    expect(await previewSearch(p.id, { startAt: slot(2) })).toEqual({ error: "too_many_searches" });
  });

  it("30 nelle 24 ore; quelle piu' vecchie, o di un altro utente, non contano", async () => {
    const p = await scene();
    await past(p.id, saved.perDay - 1, 2 * H);
    await past(p.id, 20, 25 * H);
    const r = await createSearch(p.id, { startAt: slot(2) });
    if (!r.ok) throw new Error(JSON.stringify(r));
    await cancelSearch(p.id, r.search.id);
    expect(await createSearch(p.id, { startAt: slot(2) })).toEqual({ ok: false, error: "too_many_searches" });
    expect((await createSearch((await scene()).id, { startAt: slot(2) })).ok).toBe(true);
  });

  it("la sostituzione oltre il limite e' rifiutata e la ricerca attiva resta", async () => {
    const p = await scene();
    const r = await createSearch(p.id, { startAt: slot(2) });
    if (!r.ok) throw new Error(JSON.stringify(r));
    await past(p.id, saved.perHour - 1, 60_000);
    expect(await createSearch(p.id, { startAt: slot(3) }, undefined, { replaceSearchId: r.search.id })).toEqual({ ok: false, error: "too_many_searches" });
    const [row] = await db.select().from(searches).where(eq(searches.id, r.search.id));
    expect(row!.status).not.toBe("CANCELLED");
  });

  it("richieste in parallelo non superano il limite", async () => {
    const p = await scene();
    await past(p.id, saved.perHour - 1, 60_000);
    // ognuna annulla appena creata, cosi' a fermare le altre non e' l'unicita' della ricerca attiva
    const out = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const r = await createSearch(p.id, { startAt: slot(2) });
        if (r.ok) await cancelSearch(p.id, r.search.id);
        return r.ok;
      }),
    );
    expect(out.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(searches).where(eq(searches.userId, p.id))).toHaveLength(saved.perHour);
  });

  it("inizio oltre 90 giorni: start_too_far; entro, si cerca", async () => {
    const p = await scene();
    searchLimits.horizonDays = 90;
    // le 18 UTC sono dentro gli orari di gioco a Roma tutto l'anno
    const at = (days: number) => new Date(Math.floor((Date.now() + days * 86_400_000) / 86_400_000) * 86_400_000 + 18 * H);
    expect(await createSearch(p.id, { startAt: at(92) })).toEqual({ ok: false, error: "start_too_far" });
    const res = await as(p.id).post("/api/searches").send({ startAt: at(92).toISOString() });
    expect([res.status, res.body.error]).toEqual([422, "start_too_far"]);
    expect((await createSearch(p.id, { startAt: at(88) })).ok).toBe(true);
  });
});

describe("export CSV: niente formule", () => {
  it("i testi che sembrano formule prendono un apostrofo, i numeri negativi no", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(["+1+1", "-1+cmd", "@SUM(A1)", "\tx"].map(csvCell)).toEqual(["'+1+1", "'-1+cmd", "'@SUM(A1)", "'\tx"]);
    expect(csvCell("\r=1")).toBe(`"'\r=1"`);
    expect([-12, "-0.000123", "-1,5", 3, null, "Campo A-B", "a;b"].map(csvCell)).toEqual(["-12", "-0.000123", "-1,5", "3", "", "Campo A-B", '"a;b"']);
  });
});

describe("WhatsApp da numeri non collegati", () => {
  const { channelEvents } = schema;
  const PROVIDER = "wa-unlinked-reply";
  const clear = () => db.delete(channelEvents).where(eq(channelEvents.provider, PROVIDER));
  const globalMax = unlinkedReplyLimits.globalPerHour;
  beforeEach(clear);
  afterEach(() => void (unlinkedReplyLimits.globalPerHour = globalMax));
  const phoneOf = () => `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
  /** Invia e aspetta che il messaggio sia stato elaborato (i messaggi di un mittente vanno in fila). */
  const write = async (from: string, body: string) => {
    const { body: _ignored, status } = await request(app)
      .post("/webhooks/telnyx-whatsapp")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: { event_type: "whatsapp.messages", payload: { messages: [{ id: randomUUID(), from, type: "text", text: { body } }] } } }));
    expect(status).toBe(200);
  };
  const to = (phone: string) => sent.whatsapp.filter((m) => m.to === phone).map((m) => m.text);
  const badCode = () => `DM-WA-${Array.from({ length: 16 }, () => "ABCDEFGH"[Math.floor(Math.random() * 8)]).join("")}`;

  it("un saluto ogni 12 ore e 5 «codice non valido» all'ora; il codice giusto collega sempre", async () => {
    const phone = phoneOf();
    const p = await world.player({});
    const { code } = await createWhatsAppLinkRequest(p.id);
    for (let i = 0; i < 3; i++) await write(phone, "ciao");
    for (let i = 0; i < 7; i++) await write(phone, badCode());
    await write(phone, code);
    await waitFor(() => (to(phone).some((t) => t.startsWith("Account WhatsApp collegato")) ? true : undefined));
    expect(to(phone).filter((t) => t.includes("collega il tuo account"))).toHaveLength(1);
    expect(to(phone).filter((t) => t.startsWith("Codice non valido"))).toHaveLength(5);
    const [link] = await db.select().from(schema.channelLinks).where(and(eq(schema.channelLinks.userId, p.id), eq(schema.channelLinks.provider, "whatsapp")));
    expect(link?.status).toBe("active");
  });

  it("passate 12 ore il saluto riparte; il numero non si salva in chiaro", async () => {
    const phone = phoneOf();
    expect(await claimUnlinkedReply(phone, "greeting")).toBe(true);
    expect(await claimUnlinkedReply(phone, "greeting")).toBe(false);
    expect(await db.select().from(channelEvents).where(like(channelEvents.eventId, `%${phone.slice(1)}%`))).toHaveLength(0);
    await db.update(channelEvents).set({ receivedAt: new Date(Date.now() - 12 * 3_600_000 - 1000) }).where(eq(channelEvents.provider, PROVIDER));
    expect(await claimUnlinkedReply(phone, "greeting")).toBe(true);
  });

  it("tetto complessivo: oltre, nessuna risposta a numeri nuovi ma il codice giusto collega; regge le richieste in parallelo", async () => {
    unlinkedReplyLimits.globalPerHour = 3;
    const got = await Promise.all(Array.from({ length: 8 }, () => claimUnlinkedReply(phoneOf(), "greeting")));
    expect(got.filter(Boolean)).toHaveLength(3);
    const phone = phoneOf();
    const { code } = await createWhatsAppLinkRequest((await world.player({})).id);
    await write(phone, "ciao");
    await write(phone, code);
    await waitFor(() => (to(phone).length > 0 ? true : undefined));
    expect(to(phone)).toHaveLength(1);
    expect(to(phone)[0]).toMatch(/^Account WhatsApp collegato/);
  });
});

describe("chiamate: durata massima in ingresso e tool dopo la fine", () => {
  const SECRET = `tools-${randomUUID()}`;
  const saved = env.TELNYX_TOOLS_SECRET;
  beforeAll(() => void (env.TELNYX_TOOLS_SECRET = SECRET));
  afterAll(() => void (env.TELNYX_TOOLS_SECRET = saved));
  const jobs: { id: string; reason: string; at: Date }[] = [];
  beforeEach(() => {
    jobs.length = 0;
    installScheduler({ scheduleVoiceHangup: async (id, _peer, at, reason) => void jobs.push({ id, reason, at }) });
  });
  afterEach(() => installScheduler({ scheduleVoiceHangup: async () => undefined }));
  const newId = () => `v3:${randomUUID()}`;

  it("una chiamata in ingresso risposta ha il riaggancio di durata massima, piu' lungo di quelle in uscita", async () => {
    for (const extra of [{}, { maintenance: true }]) {
      const id = newId();
      const phone = `+39333${Math.floor(1000000 + Math.random() * 8999999)}`;
      await setVoiceContext(id, { direction: "incoming", peerPhone: phone, ...extra });
      await onAnswered({ call_control_id: id });
      const job = jobs.find((j) => j.id === id);
      expect(job?.reason).toBe("max_duration");
      expect(Math.abs(job!.at.getTime() - Date.now() - INBOUND_MAX_CALL_MS)).toBeLessThan(5000);
      // una seconda chiamata dallo stesso numero non salva la prima
      await markActiveCall(phone, newId());
      expect(await runVoiceHangup(id, phone, "max_duration")).toBe(true);
      expect(sent.hangups).toContain(id);
      await setVoiceContext(id, { endedAt: new Date().toISOString() });
      expect(await runVoiceHangup(id, phone, "max_duration")).toBe(false);
    }
    expect(INBOUND_MAX_CALL_MS).toBeGreaterThan(maxCallMs());
  });

  it("tool rifiutati oltre 60 s dalla fine della chiamata, accettati prima e durante", async () => {
    expect(isCallOver(null)).toBe(false);
    const s = await world.structure();
    await world.field(s.id);
    const call = async (path: string, endedAgo: number | null) => {
      const id = newId();
      const token = randomUUID();
      await saveCallToken(token, { callControlId: id, result: null });
      await setVoiceContext(id, { structureIds: [s.id], gestoreUserId: s.gestoreId, ...(endedAgo === null ? {} : { endedAt: new Date(Date.now() - endedAgo).toISOString() }) });
      const res = await request(app)
        .post(`/webhooks/telnyx/assistant/tools/${path}`)
        .set({ "Content-Type": "application/json", Authorization: `Bearer ${SECRET}`, "x-call-token": token })
        .send(JSON.stringify(path === "get-calendar" ? { date: "2037-06-02" } : { availability: "unknown" }));
      return { res, ctx: await getVoiceContext(id) };
    };
    for (const path of ["get-calendar", "record-structure-response", "release-events"]) {
      const late = (await call(path, TOOL_AFTER_END_MS + 5000)).res;
      expect([late.status, late.body.error], path).toEqual([409, "CALL_ENDED"]);
      for (const ago of [null, 5000]) expect((await call(path, ago)).res.body.error, path).not.toBe("CALL_ENDED");
    }
  });
});
