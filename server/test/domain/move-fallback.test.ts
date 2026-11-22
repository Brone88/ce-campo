/**
 * S6b (Trello #79/#80): chiamata di ripiego al gestore per una richiesta di spostamento senza risposta. Come per le verifiche
 * (`phone.test.ts`) i test non dipendono dall'ora in cui girano: gli sweep sono filtrati sulle richieste del test e `now` si passa
 * alle funzioni, relativo all'inizio della prenotazione.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import {
  answerMoveRequest,
  cancelMoveRequest,
  installScheduler,
  recordCallOutcome,
  requestMove,
  runChangeRequestFallback,
  setDomainConfig,
  sweepDueChangeRequestFallbacks,
  sweepExpiredChangeRequests,
} from "../../src/domain";
import { domainConfig } from "../../src/domain/config";
import { processRow } from "../../src/channels/dispatcher";
import { failNext, sent } from "../fakes/providers";
import { ProviderError } from "../../src/metering/providers/errors";
import { getVoiceContext } from "../../src/channels/voice-context";
import { localToUtc, utcToLocal } from "../../src/domain/time";

describe.skipIf(!hasDb)("chiamata di ripiego delle richieste di spostamento (Trello #79/#80 S6b)", () => {
  const worlds: World[] = [];
  const world = () => {
    const w = new World();
    worlds.push(w);
    return w;
  };
  beforeAll(async () => {
    await migrateOnce();
  });
  beforeEach(() => {
    resetConfig();
    setDomainConfig({ moveRequests: true });
    installScheduler({ async scheduleChangeRequestFallback() {} });
  });
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    installScheduler({ async scheduleChangeRequestFallback() {} });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const playerActor = (id: string) => ({ userId: id, role: "player" as const, channel: "pwa" as const });
  const allDay = (structureId: string) =>
    db.insert(schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId, dayOfWeek: d, startMinute: 0, endMinute: 1440 })));
  /** Un solo giorno, una sola ora: 09:00-10:00 (Europe/Rome). */
  const oneHour = (structureId: string) =>
    db.insert(schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId, dayOfWeek: d, startMinute: 540, endMinute: 600 })));
  const telegramPrimary = (s: { gestoreId: string }) =>
    db.insert(schema.channelLinks).values({ userId: s.gestoreId, provider: "telegram", chatId: s.gestoreId, externalUserId: s.gestoreId, isPrimary: true });
  const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
  const callRows = (requestId: string, structureId: string) =>
    outbox({ kind: "move.fallback_call", structureId }).then((rows) => rows.filter((r) => (r.payload as { requestId?: string }).requestId === requestId));

  async function pendingMove(opts: { day: number; telegram?: boolean }) {
    const w = world();
    const s = await w.structure();
    if (opts.telegram) await telegramPrimary(s);
    const f = await w.field(s.id);
    const start = slot(opts.day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    const to = slot(opts.day, 22);
    const r = await requestMove({ bookingId: b.id, startAt: to, actor: playerActor(p.id) });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    const requestId = r.requestId;
    return { w, s, f, p, b, start, to, requestId, row: await requestRow(requestId), calls: () => callRows(requestId, s.id) };
  }

  it("requestMove pianifica il ripiego: subito col telefono come canale principale, dopo GESTORE_CHECK_FALLBACK_MINUTES altrimenti", async () => {
    setDomainConfig({ gestoreCheckFallbackMinutes: 7 });
    const calls: Array<{ id: string; at: Date }> = [];
    installScheduler({
      async scheduleChangeRequestFallback(id, at) {
        calls.push({ id, at });
      },
    });
    const before = Date.now();
    const phone = await pendingMove({ day: 140 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe(phone.requestId);
    expect(calls[0]!.at.getTime()).toBeGreaterThanOrEqual(before);
    expect(calls[0]!.at.getTime() - Date.now()).toBeLessThan(5_000);
    expect(phone.row.fallbackAt!.getTime()).toBe(calls[0]!.at.getTime());

    const tg = await pendingMove({ day: 141, telegram: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.id).toBe(tg.requestId);
    expect(calls[1]!.at.getTime() - Date.now()).toBeGreaterThan(6 * 60_000);
    expect(calls[1]!.at.getTime() - Date.now()).toBeLessThan(8 * 60_000);
    expect(tg.row.fallbackAt!.getTime()).toBe(calls[1]!.at.getTime());
  });

  it("dopo N minuti: troppo presto non chiama; a fallbackAt accoda UNA chiamata move.fallback_call col payload completo", async () => {
    const x = await pendingMove({ day: 142, telegram: true });
    await allDay(x.s.id);
    // prima di fallbackAt
    expect(await runChangeRequestFallback(x.requestId, new Date(x.row.fallbackAt!.getTime() - 60_000))).toEqual({ status: "skipped", reason: "too_early" });
    expect(await x.calls()).toHaveLength(0);

    const now = new Date(x.row.fallbackAt!.getTime() + 1_000);
    expect(await runChangeRequestFallback(x.requestId, now)).toEqual({ status: "enqueued", notBefore: now, recipientRole: "gestore" });
    const rows = await x.calls();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "phone", structureId: x.s.id, bookingId: x.b.id, userId: null, status: "pending" });
    expect(rows[0]!.payload).toMatchObject({
      requestId: x.requestId,
      recipientRole: "gestore",
      bookingId: x.b.id,
      code: x.b.code,
      fieldName: x.f.name,
      newFieldName: x.f.name,
      startAt: x.b.startAt.toISOString(),
      endAt: x.b.endAt.toISOString(),
      toStartAt: x.to.toISOString(),
      toEndAt: plus(x.to, 90).toISOString(),
      counterpartName: x.p.name,
      phoneAttempt: 1,
    });
    expect(await auditOf(x.b.id, "booking.move.fallback_call.requested")).toHaveLength(1);
    expect((await requestRow(x.requestId)).phoneAttempts).toBe(1);
    // una sola volta
    expect(await runChangeRequestFallback(x.requestId, now)).toEqual({ status: "skipped", reason: "already_called" });
    expect(await x.calls()).toHaveLength(1);
  });

  it("telefono come canale principale: il ripiego e' dovuto subito (fallbackAt = adesso) e lo sweep filtrato lo accoda", async () => {
    const x = await pendingMove({ day: 143 });
    await allDay(x.s.id);
    expect(x.row.fallbackAt!.getTime()).toBeLessThanOrEqual(Date.now());
    // l'avviso scritto e la chiamata sono due righe diverse: la chiamata nasce dal ripiego
    expect(await x.calls()).toHaveLength(0);
    expect(await sweepDueChangeRequestFallbacks(new Date(), { requestIds: [x.requestId] })).toBe(1);
    expect(await x.calls()).toHaveLength(1);
    expect(await sweepDueChangeRequestFallbacks(new Date(), { requestIds: [x.requestId] })).toBe(0);
  });

  it("fuori fascia: la chiamata slitta all'apertura successiva; mai a o dopo la scadenza della richiesta", async () => {
    const x = await pendingMove({ day: 144 });
    await oneHour(x.s.id);
    // due giorni prima dell'inizio, alle 12:00 Rome: la fascia 09:00-10:00 riapre il giorno dopo alle 09:00
    const sl = utcToLocal(x.b.startAt);
    const now = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0);
    const next = localToUtc(sl.year, sl.month, sl.day - 1, 9, 0);
    expect(await runChangeRequestFallback(x.requestId, now)).toEqual({ status: "enqueued", notBefore: next, recipientRole: "gestore" });
    expect((await x.calls())[0]!.nextAttemptAt.getTime()).toBe(next.getTime());

    // il giorno dell'inizio, alle 12:00: la prossima apertura sarebbe dopo la partita -> nessuna chiamata
    const late = await pendingMove({ day: 145 });
    await oneHour(late.s.id);
    const ll = utcToLocal(late.b.startAt);
    expect(await runChangeRequestFallback(late.requestId, localToUtc(ll.year, ll.month, ll.day, 12, 0))).toEqual({ status: "skipped", reason: "too_late" });
    expect(await runChangeRequestFallback(late.requestId, plus(late.b.startAt, 1))).toEqual({ status: "skipped", reason: "too_late" });
    expect(await late.calls()).toHaveLength(0);
    expect((await requestRow(late.requestId)).phoneAttempts).toBe(0);
  });

  it("richiesta chiusa prima del ripiego: nessuna chiamata; chiusa dopo l'accodamento: la riga si ritira", async () => {
    const a = await pendingMove({ day: 146 });
    await allDay(a.s.id);
    expect(await cancelMoveRequest({ requestId: a.requestId, actor: playerActor(a.p.id) })).toMatchObject({ status: "cancelled" });
    expect(await runChangeRequestFallback(a.requestId, new Date())).toEqual({ status: "skipped", reason: "not_pending" });
    expect(await a.calls()).toHaveLength(0);

    // risposta del gestore dopo l'accodamento
    const b = await pendingMove({ day: 147 });
    await allDay(b.s.id);
    await runChangeRequestFallback(b.requestId, new Date());
    expect((await b.calls())[0]!.status).toBe("pending");
    expect(await answerMoveRequest({ requestId: b.requestId, answer: "decline", actor: gestoreActor(b.s.gestoreId) })).toEqual({ status: "declined" });
    expect((await b.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_answered" });

    // ritiro del giocatore
    const c = await pendingMove({ day: 148 });
    await allDay(c.s.id);
    await runChangeRequestFallback(c.requestId, new Date());
    await cancelMoveRequest({ requestId: c.requestId, actor: playerActor(c.p.id) });
    expect((await c.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_withdrawn" });

    // scadenza
    const d = await pendingMove({ day: 149 });
    await allDay(d.s.id);
    await runChangeRequestFallback(d.requestId, new Date());
    await sweepExpiredChangeRequests(10, plus(d.b.startAt, 1), { requestIds: [d.requestId] });
    expect((await d.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_expired" });
  });

  it("chiamata risposta ma richiesta ancora pending: vale come senza risposta, si richiama; richiesta decisa: nessuna richiamata", async () => {
    setDomainConfig({ phoneRetryMax: 2 });
    const x = await pendingMove({ day: 150 });
    await allDay(x.s.id);
    const t0 = new Date();
    await runChangeRequestFallback(x.requestId, t0);
    const first = (await x.calls())[0]!;

    await recordCallOutcome({ outboxId: first.id, outcome: "answered", providerRef: "cc-1" }, t0);
    const afterFirst = await x.calls();
    expect(afterFirst).toHaveLength(2);
    expect(afterFirst.find((r) => r.id === first.id)).toMatchObject({ status: "failed", lastError: "no_answer" });
    const retry = afterFirst.find((r) => r.id !== first.id)!;
    expect(retry).toMatchObject({ status: "pending", channel: "phone", structureId: x.s.id, bookingId: x.b.id });
    expect((retry.payload as { phoneAttempt: number }).phoneAttempt).toBe(2);
    expect(retry.nextAttemptAt.getTime() - t0.getTime()).toBe(domainConfig.phoneRetryIntervalMin * 60_000);
    expect(await auditOf(x.b.id, "booking.move.fallback_call.no_answer")).toHaveLength(1);

    // la richiesta e' decisa mentre la seconda chiamata squilla: il suo esito non produce altre chiamate
    await answerMoveRequest({ requestId: x.requestId, answer: "accept", actor: gestoreActor(x.s.gestoreId) });
    await recordCallOutcome({ outboxId: retry.id, outcome: "no_answer" }, t0);
    expect(await x.calls()).toHaveLength(2);

    // una chiamata risposta con la richiesta decisa: finisce come risposta
    const y = await pendingMove({ day: 151 });
    await allDay(y.s.id);
    await runChangeRequestFallback(y.requestId, new Date());
    const row = (await y.calls())[0]!;
    await db.update(schema.notificationsOutbox).set({ status: "sent" }).where(eq(schema.notificationsOutbox.id, row.id));
    await answerMoveRequest({ requestId: y.requestId, answer: "decline", actor: gestoreActor(y.s.gestoreId) });
    await recordCallOutcome({ outboxId: row.id, outcome: "answered", providerRef: "cc-2" }, t0);
    expect(await y.calls()).toHaveLength(1);
    expect((await y.calls())[0]!.status).toBe("sent");
    expect(await auditOf(y.b.id, "booking.move.fallback_call.answered")).toHaveLength(1);
  });

  it("tentativi esauriti: audit escalated, nessuna nuova chiamata e la richiesta resta pending", async () => {
    setDomainConfig({ phoneRetryMax: 1 });
    const x = await pendingMove({ day: 152 });
    await allDay(x.s.id);
    const t0 = new Date();
    await runChangeRequestFallback(x.requestId, t0);
    await recordCallOutcome({ outboxId: (await x.calls())[0]!.id, outcome: "no_answer" }, t0);
    const rows = await x.calls();
    expect(rows).toHaveLength(2);
    const retry = rows.find((r) => (r.payload as { phoneAttempt: number }).phoneAttempt === 2)!;
    expect(await auditOf(x.b.id, "booking.move.fallback_call.escalated")).toHaveLength(0);
    await recordCallOutcome({ outboxId: retry.id, outcome: "no_answer" }, t0);
    expect(await x.calls()).toHaveLength(2);
    expect(await auditOf(x.b.id, "booking.move.fallback_call.escalated")).toHaveLength(1);
    expect((await requestRow(x.requestId)).status).toBe("pending");
  });

  it("la richiamata non esce dalle fasce e non supera la scadenza della richiesta", async () => {
    setDomainConfig({ phoneRetryMax: 3 });
    // fascia 09:00-10:00: il tentativo fallito alle 09:58 si richiama il giorno dopo alle 09:00 (dentro la scadenza)
    const x = await pendingMove({ day: 153 });
    await oneHour(x.s.id);
    const sl = utcToLocal(x.b.startAt);
    const t0 = localToUtc(sl.year, sl.month, sl.day - 3, 9, 58);
    await runChangeRequestFallback(x.requestId, t0);
    await recordCallOutcome({ outboxId: (await x.calls())[0]!.id, outcome: "no_answer" }, t0);
    const retry = (await x.calls()).find((r) => (r.payload as { phoneAttempt: number }).phoneAttempt === 2)!;
    expect(retry.nextAttemptAt.getTime()).toBe(localToUtc(sl.year, sl.month, sl.day - 2, 9, 0).getTime());

    // l'ultimo tentativo utile e' a un minuto dall'inizio: la richiamata cadrebbe dopo la scadenza -> nessuna riga, audit expired
    const y = await pendingMove({ day: 154 });
    await allDay(y.s.id);
    const t1 = plus(y.b.startAt, -60);
    await runChangeRequestFallback(y.requestId, t1);
    await recordCallOutcome({ outboxId: (await y.calls())[0]!.id, outcome: "no_answer" }, plus(y.b.startAt, -1));
    expect(await y.calls()).toHaveLength(1);
    expect(await auditOf(y.b.id, "booking.move.fallback_call.expired")).toHaveLength(1);
    expect((await requestRow(y.requestId)).status).toBe("pending");
  });

  it("un guasto tecnico non si ripete in un ciclo di richiamate: failed, nessuna nuova riga", async () => {
    const x = await pendingMove({ day: 155 });
    await allDay(x.s.id);
    await runChangeRequestFallback(x.requestId, new Date());
    const row = (await x.calls())[0]!;
    await recordCallOutcome({ outboxId: row.id, outcome: "failed", reason: "provider_failure" });
    expect(await x.calls()).toHaveLength(1);
    expect((await x.calls())[0]).toMatchObject({ status: "failed", lastError: "provider_failure" });
    expect(await auditOf(x.b.id, "booking.move.fallback_call.failed")).toHaveLength(1);
  });

  it("flag spento: nessuna chiamata di ripiego e nessuna richiamata", async () => {
    const x = await pendingMove({ day: 157 });
    await allDay(x.s.id);
    setDomainConfig({ moveRequests: false });
    expect(await runChangeRequestFallback(x.requestId, new Date())).toEqual({ status: "skipped", reason: "disabled" });
    expect(await sweepDueChangeRequestFallbacks(new Date(), { requestIds: [x.requestId] })).toBe(0);
    expect(await x.calls()).toHaveLength(0);
    // una chiamata gia' accodata: se il flag si spegne, l'esito non genera richiamate
    setDomainConfig({ moveRequests: true });
    await runChangeRequestFallback(x.requestId, new Date());
    const first = (await x.calls())[0]!;
    setDomainConfig({ moveRequests: false });
    await recordCallOutcome({ outboxId: first.id, outcome: "no_answer" });
    expect(await x.calls()).toHaveLength(1);
  });

  it("dispatcher: richiesta decisa mentre la riga era affittata -> nessuna chiamata, riga ritirata con audit; richiesta in attesa -> chiama", async () => {
    sent.calls.length = 0;
    const x = await pendingMove({ day: 158 });
    await allDay(x.s.id);
    await runChangeRequestFallback(x.requestId, new Date());
    const leased = (await x.calls())[0]!; // la copia che il dispatcher tiene in mano
    await answerMoveRequest({ requestId: x.requestId, answer: "decline", actor: gestoreActor(x.s.gestoreId) }); // la risposta arriva in chat
    await processRow({ ...leased, attempts: 1 });
    expect(sent.calls).toHaveLength(0);
    expect((await x.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_answered" });
    const audits = await auditOf(x.b.id, "booking.move.fallback_call.cancelled");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.payload).toMatchObject({ requestId: x.requestId, reason: "request_not_pending" });

    // richiesta ancora in attesa: la chiamata parte e la riga diventa sent
    const y = await pendingMove({ day: 159 });
    await allDay(y.s.id);
    await runChangeRequestFallback(y.requestId, new Date());
    const row = (await y.calls())[0]!;
    await processRow({ ...row, attempts: 1 });
    expect(sent.calls).toHaveLength(1);
    expect((await y.calls())[0]!.status).toBe("sent");
    // al numero del gestore, senza ritardo d'avviso, con le variabili dello spostamento
    const [g] = await db.select({ phone: schema.users.phoneE164 }).from(schema.users).where(eq(schema.users.id, y.s.gestoreId));
    expect(sent.calls[0]).toMatchObject({ to: g!.phone, clientState: { outboxId: row.id, kind: "move.fallback_call" } });
    const vars = (await getVoiceContext(sent.calls[0]!.callControlId))?.variables;
    expect(vars).toMatchObject({
      call_mode: "move_request",
      call_purpose: "move_request",
      callee_role: "gestore",
      counterpart_name: y.p.name,
      booking_code: [...y.b.code.replace(/[#-]/g, "")].join(", "),
      field_name: y.f.name,
      new_field_name: "",
    });
    expect(vars!.opening_line).toContain(`${y.p.name} chiede di spostare la prenotazione `);
    expect(vars!.opening_line).toMatch(/ a .+\. Va bene\?$/);
  });

  it("dispatcher: Telnyx 90042 rinvia la chiamata senza consumare il tentativo", async () => {
    const x = await pendingMove({ day: 161 });
    await allDay(x.s.id);
    await runChangeRequestFallback(x.requestId, new Date());
    const row = (await x.calls())[0]!;
    failNext.call = new ProviderError("Telnyx /calls 403: 90042 concurrent", "telnyx", false, "90042");
    await processRow({ ...row, attempts: 3 });
    const after = (await x.calls())[0]!;
    expect(after.status).toBe("pending");
    expect(after.attempts).toBe(2);
    expect((after.payload as { deferrals: number }).deferrals).toBe(1);
  });

  it("richiamata: una risposta confermata tra l'esito e l'inserimento non lascia una riga orfana", async () => {
    const x = await pendingMove({ day: 160 });
    await allDay(x.s.id);
    await runChangeRequestFallback(x.requestId, new Date());
    const first = (await x.calls())[0]!;
    // un'altra transazione tiene il blocco della richiesta e la chiude mentre l'esito e' in elaborazione
    let held!: () => void;
    const heldP = new Promise<void>((r) => (held = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.transaction(async (tx) => {
      await tx.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, x.requestId)).for("update");
      held();
      await gate;
      await tx.update(schema.changeRequests).set({ status: "declined", resolvedAt: new Date() }).where(eq(schema.changeRequests.id, x.requestId));
    });
    await heldP;
    const outcome = recordCallOutcome({ outboxId: first.id, outcome: "no_answer" });
    await new Promise((r) => setTimeout(r, 400));
    release();
    await Promise.all([holder, outcome]);
    expect(await x.calls()).toHaveLength(1);
    expect((await x.calls())[0]!.status).toBe("failed");
  });

  it("richiesta inesistente: nessuna chiamata", async () => {
    const x = await pendingMove({ day: 156 });
    expect(await runChangeRequestFallback(randomUUID(), new Date())).toEqual({ status: "skipped", reason: "not_found" });
    expect(await x.calls()).toHaveLength(0);
  });
});

