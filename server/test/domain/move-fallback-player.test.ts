/**
 * S7 (Trello #79/#80): chiamata di ripiego AL GIOCATORE per una richiesta di spostamento del gestore senza risposta. La riga ha solo `userId`
 * (nessun `structureId`): il dispatcher compone `users.phone_e164` e mai il telefono della struttura; finestra predefinita 09-21 Europe/Rome
 * (non quelle della struttura); mai a o dopo la scadenza. Test indipendenti dall'ora: `now` si passa, il dispatcher gira con `Date` finto.
 */
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { World, auditOf, bookingOfSearch, closeDb, db, delegate, gestoreActor, hasDb, migrateOnce, outbox, plus, resetConfig, schema, search, slot } from "./helpers";
import { answerMoveRequest, cancelMoveRequest, installScheduler, nextDefaultCallTime, nextWindowTime, recordCallOutcome, requestMove, runChangeRequestFallback, setDomainConfig, sweepDueChangeRequestFallbacks } from "../../src/domain";
import { processRow } from "../../src/channels/dispatcher";
import { sent } from "../fakes/providers";
import { getVoiceContext } from "../../src/channels/voice-context";
import { localToUtc, utcToLocal } from "../../src/domain/time";

describe.skipIf(!hasDb)("chiamata al giocatore per lo spostamento del gestore (Trello #79/#80 S7)", () => {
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
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    setDomainConfig({ moveRequests: false });
    installScheduler({ async scheduleChangeRequestFallback() {} });
    for (const w of worlds) await w.cleanup();
    await closeDb();
  });

  const oneHour = (structureId: string) =>
    db.insert(schema.callWindows).values([1, 2, 3, 4, 5, 6, 7].map((d) => ({ structureId, dayOfWeek: d, startMinute: 540, endMinute: 600 })));
  const requestRow = async (id: string) => (await db.select().from(schema.changeRequests).where(eq(schema.changeRequests.id, id)))[0]!;
  const callRows = (requestId: string, userId: string) =>
    outbox({ kind: "move.fallback_call", userId }).then((rows) => rows.filter((r) => (r.payload as { requestId?: string }).requestId === requestId));

  /** Prenotazione del giocatore (campo 1, 20:00 del giorno `day`) con la richiesta del gestore (campo 2 a € 95 se `field2`, 22:00 o `toHour`). */
  async function pendingMove(opts: { day: number; field2?: boolean; toHour?: number; allDay?: boolean; onDecline?: "keep" | "cancel" }) {
    const w = world();
    const s = await w.structure();
    await db.update(schema.structures).set({ contactPhoneE164: "+390212345678" }).where(eq(schema.structures.id, s.id));
    // (D65) an early proposed start (toHour 8) is outside 14:00-23:00: open all day
    if (opts.allDay) await db.update(schema.structures).set({ openingTime: "00:00", closingTime: "00:00" }).where(eq(schema.structures.id, s.id));
    const f = await w.field(s.id);
    const f2 = await w.field(s.id, { priceCents: 9500, name: `Arena-${w.tag}` });
    const start = slot(opts.day, 20);
    await delegate(s, f.id, start);
    const p = await w.player({ order: [f.id], auto: true });
    const b = (await bookingOfSearch((await search(p.id, start)).id))!;
    const to = slot(opts.day, opts.toHour ?? 22);
    const r = await requestMove({ bookingId: b.id, startAt: to, fieldId: opts.field2 ? f2.id : undefined, oldSlot: { outcome: "open" }, onDecline: opts.onDecline, actor: gestoreActor(s.gestoreId) });
    if (r.status !== "requested") throw new Error(`request failed: ${r.status}`);
    return { w, s, f, f2, p, b, start, to, requestId: r.requestId, row: await requestRow(r.requestId), calls: () => callRows(r.requestId, p.id) };
  }

  it("nextWindowTime / nextDefaultCallTime: finestra 09-21 Europe/Rome, mai prima dell'apertura, mai alla chiusura", () => {
    const d = (h: number, m = 0, day = 5) => localToUtc(2037, 6, day, h, m);
    expect(nextDefaultCallTime(d(3))!.getTime()).toBe(d(9).getTime());
    expect(nextDefaultCallTime(d(9))!.getTime()).toBe(d(9).getTime());
    expect(nextDefaultCallTime(d(14, 30))!.getTime()).toBe(d(14, 30).getTime());
    expect(nextDefaultCallTime(d(20, 59))!.getTime()).toBe(d(20, 59).getTime());
    expect(nextDefaultCallTime(d(21))!.getTime()).toBe(d(9, 0, 6).getTime());
    expect(nextDefaultCallTime(d(23, 15))!.getTime()).toBe(d(9, 0, 6).getTime());
    // il nucleo puro: le finestre del giorno le decide chi chiama
    expect(nextWindowTime(d(12), "Europe/Rome", (day) => (day.day === 5 ? [{ startMinute: 600, endMinute: 660 }] : [{ startMinute: 480, endMinute: 540 }]))!.getTime()).toBe(d(8, 0, 6).getTime());
    expect(nextWindowTime(d(12), "Europe/Rome", () => [])).toBeNull();
  });

  it("richiesta del gestore: il ripiego scatta dopo GESTORE_CHECK_FALLBACK_MINUTES, mai col telefono come canale principale", async () => {
    setDomainConfig({ gestoreCheckFallbackMinutes: 9 });
    const calls: Array<{ id: string; at: Date }> = [];
    installScheduler({ async scheduleChangeRequestFallback(id, at) { calls.push({ id, at }); } });
    const x = await pendingMove({ day: 170 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.id).toBe(x.requestId);
    expect(calls[0]!.at.getTime() - Date.now()).toBeGreaterThan(8 * 60_000);
    expect(calls[0]!.at.getTime() - Date.now()).toBeLessThan(10 * 60_000);
    expect(x.row.fallbackAt!.getTime()).toBe(calls[0]!.at.getTime());
  });

  it("accoda UNA riga col solo userId (nessun structureId), payload del giocatore; mai prima di fallbackAt", async () => {
    const x = await pendingMove({ day: 171, field2: true });
    expect(await runChangeRequestFallback(x.requestId, new Date(x.row.fallbackAt!.getTime() - 60_000))).toEqual({ status: "skipped", reason: "too_early" });
    const sl = utcToLocal(x.b.startAt);
    const now = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0); // il ripiego e' dovuto da un pezzo
    expect(await runChangeRequestFallback(x.requestId, now)).toEqual({ status: "enqueued", notBefore: now, recipientRole: "player" });
    const rows = await x.calls();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "phone", structureId: null, userId: x.p.id, bookingId: x.b.id, status: "pending" });
    expect(rows[0]!.payload).toMatchObject({
      requestId: x.requestId,
      recipientRole: "player",
      code: x.b.code,
      structureName: x.s.name,
      fieldName: x.f.name,
      newFieldName: x.f2.name,
      calleeName: x.p.name.split(" ")[0],
      counterpartName: x.s.name,
      priceCents: 8000,
      toPriceCents: 9500,
      startAt: x.b.startAt.toISOString(),
      toStartAt: x.to.toISOString(),
      phoneAttempt: 1,
    });
    expect(await auditOf(x.b.id, "booking.move.fallback_call.requested")).toHaveLength(1);
    expect((await requestRow(x.requestId)).phoneAttempts).toBe(1);
    expect(await runChangeRequestFallback(x.requestId, now)).toEqual({ status: "skipped", reason: "already_called" });
    expect(await x.calls()).toHaveLength(1);
  });

  it("finestra 09-21 (non quelle della struttura): di notte slitta alle 09:00, di giorno e' subito anche se la struttura e' chiusa; mai oltre la scadenza", async () => {
    const x = await pendingMove({ day: 172 });
    await oneHour(x.s.id); // la struttura chiama solo 09-10: il giocatore no
    const sl = utcToLocal(x.b.startAt);
    const at = (dayOffset: number, h: number, m = 0) => localToUtc(sl.year, sl.month, sl.day + dayOffset, h, m);
    // 22:30 del giorno prima: alle 09:00 del giorno dopo (la richiesta scade alle 20:00 della partita)
    expect(await runChangeRequestFallback(x.requestId, at(-2, 22, 30))).toEqual({ status: "enqueued", notBefore: at(-1, 9), recipientRole: "player" });
    expect((await x.calls())[0]!.nextAttemptAt.getTime()).toBe(at(-1, 9).getTime());

    const y = await pendingMove({ day: 173 });
    await oneHour(y.s.id);
    const sly = utcToLocal(y.b.startAt);
    const noon = localToUtc(sly.year, sly.month, sly.day - 2, 15, 0); // fuori dalla fascia della struttura, dentro 09-21
    expect(await runChangeRequestFallback(y.requestId, noon)).toEqual({ status: "enqueued", notBefore: noon, recipientRole: "player" });

    // scadenza alle 08:00 (orario proposto anticipato): la prima apertura utile e' dopo -> nessuna chiamata, nulla reclamato
    const z = await pendingMove({ day: 174, toHour: 8, allDay: true });
    const slz = utcToLocal(z.b.startAt);
    expect(z.row.expiresAt.getTime()).toBe(z.to.getTime());
    expect(await runChangeRequestFallback(z.requestId, localToUtc(slz.year, slz.month, slz.day - 1, 22, 0))).toEqual({ status: "skipped", reason: "too_late" });
    expect(await runChangeRequestFallback(z.requestId, plus(z.to, 1))).toEqual({ status: "skipped", reason: "too_late" });
    expect(await z.calls()).toHaveLength(0);
    expect((await requestRow(z.requestId)).phoneAttempts).toBe(0);
  });

  it("giocatore senza telefono: nessuna chiamata, nulla reclamato; sweep filtrato accoda per chi lo ha", async () => {
    const x = await pendingMove({ day: 175 });
    await db.update(schema.users).set({ phoneE164: null, phoneVerifiedAt: null }).where(eq(schema.users.id, x.p.id));
    // un istante lontano, dentro la finestra e dopo fallbackAt
    const sl = utcToLocal(x.b.startAt);
    const t = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0);
    expect(await runChangeRequestFallback(x.requestId, t)).toEqual({ status: "skipped", reason: "no_phone" });
    // claimed once with an audit: the sweep does not run it again; the request stays pending
    expect((await requestRow(x.requestId)).phoneAttempts).toBe(1);
    expect((await requestRow(x.requestId)).status).toBe("pending");
    expect(await auditOf(x.b.id, "booking.move.fallback_call.escalated")).toHaveLength(1);
    expect(await sweepDueChangeRequestFallbacks(t, { requestIds: [x.requestId] })).toBe(0);
    expect(await auditOf(x.b.id, "booking.move.fallback_call.escalated")).toHaveLength(1);
    expect(await x.calls()).toHaveLength(0);
    // an unverified number is not dialed either
    const u = await pendingMove({ day: 184 });
    await db.update(schema.users).set({ phoneVerifiedAt: null }).where(eq(schema.users.id, u.p.id));
    const slu = utcToLocal(u.b.startAt);
    expect(await runChangeRequestFallback(u.requestId, localToUtc(slu.year, slu.month, slu.day - 2, 12, 0))).toEqual({ status: "skipped", reason: "no_phone" });

    const y = await pendingMove({ day: 176 });
    const sly = utcToLocal(y.b.startAt);
    expect(await sweepDueChangeRequestFallbacks(localToUtc(sly.year, sly.month, sly.day - 2, 12, 0), { requestIds: [y.requestId] })).toBe(1);
    expect(await y.calls()).toHaveLength(1);
  });

  it("dispatcher: compone il telefono del GIOCATORE, mai quello della struttura o del gestore; apertura e variabili del giocatore", async () => {
    sent.calls.length = 0;
    const x = await pendingMove({ day: 177, field2: true });
    const sl = utcToLocal(x.b.startAt);
    const noon = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0);
    await runChangeRequestFallback(x.requestId, noon);
    const row = (await x.calls())[0]!;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(noon);
    await processRow({ ...row, attempts: 1 });
    vi.useRealTimers();
    expect(sent.calls).toHaveLength(1);
    const [pl] = await db.select({ phone: schema.users.phoneE164 }).from(schema.users).where(eq(schema.users.id, x.p.id));
    const [g] = await db.select({ phone: schema.users.phoneE164 }).from(schema.users).where(eq(schema.users.id, x.s.gestoreId));
    expect(sent.calls[0]!.to).toBe(pl!.phone);
    expect(sent.calls[0]!.to).not.toBe(g!.phone);
    expect(sent.calls[0]!.to).not.toBe("+390212345678");
    expect(sent.calls[0]).toMatchObject({ clientState: { outboxId: row.id, kind: "move.fallback_call" } });
    expect((await x.calls())[0]!.status).toBe("sent");
    const vars = (await getVoiceContext(sent.calls[0]!.callControlId))?.variables;
    const first = x.p.name.split(" ")[0]!;
    expect(vars).toMatchObject({
      call_mode: "move_request",
      call_purpose: "move_request",
      callee_role: "player",
      callee_name: first,
      counterpart_name: x.s.name,
      field_name: x.f.name,
      new_field_name: x.f2.name,
      player_name: "",
    });
    expect(vars!.opening_line).toMatch(new RegExp(`^Buongiorno ${first}, sono .+, l'assistente virtuale di .+\\. ${x.s.name} chiede di spostare la tua partita da .+ a .+, sul campo ${x.f2.name}\\. Il prezzo diventa 95 euro\\. Ti va bene\\?$`));
  });

  it("#111: con onDecline cancel il ripiego porta onDecline e la chiamata dice che un rifiuto annulla la prenotazione; con keep l'apertura e' quella di prima", async () => {
    for (const [i, onDecline] of (["cancel", "keep"] as const).entries()) {
      sent.calls.length = 0;
      const x = await pendingMove({ day: 190 + i, onDecline });
      const sl = utcToLocal(x.b.startAt);
      const noon = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0);
      await runChangeRequestFallback(x.requestId, noon);
      const row = (await x.calls())[0]!;
      expect(row.payload).toMatchObject({ onDecline });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(noon);
      await processRow({ ...row, attempts: 1 });
      vi.useRealTimers();
      expect(sent.calls).toHaveLength(1);
      const opening = (await getVoiceContext(sent.calls[0]!.callControlId))!.variables!.opening_line!;
      if (onDecline === "cancel") expect(opening).toMatch(/ a .+\. Se non accetti, la prenotazione viene annullata\. Ti va bene lo spostamento\?$/);
      else expect(opening).toMatch(/ a .+\. Ti va bene\?$/);
    }
  });

  it("dispatcher: stesso campo = nessuna frase sul prezzo e nessun campo nuovo; fuori da 09-21 la riga slitta alle 09:00 senza consumare il tentativo", async () => {
    sent.calls.length = 0;
    const x = await pendingMove({ day: 178 });
    const sl = utcToLocal(x.b.startAt);
    const noon = localToUtc(sl.year, sl.month, sl.day - 2, 12, 0);
    await runChangeRequestFallback(x.requestId, noon);
    const row = (await x.calls())[0]!;
    // 23:10: fuori finestra -> rinvio all'apertura, tentativo restituito, nessuna chiamata
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(localToUtc(sl.year, sl.month, sl.day - 2, 23, 10));
    await processRow({ ...row, attempts: 1 });
    vi.useRealTimers();
    expect(sent.calls).toHaveLength(0);
    const after = (await x.calls())[0]!;
    expect(after.status).toBe("pending");
    expect(after.attempts).toBe(0);
    expect(after.nextAttemptAt.getTime()).toBe(localToUtc(sl.year, sl.month, sl.day - 1, 9, 0).getTime());

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(localToUtc(sl.year, sl.month, sl.day - 1, 9, 5));
    await processRow({ ...after, attempts: 1 });
    vi.useRealTimers();
    expect(sent.calls).toHaveLength(1);
    const opening = (await getVoiceContext(sent.calls[0]!.callControlId))!.variables!.opening_line!;
    expect(opening).not.toContain("prezzo");
    expect(opening).not.toContain(", sul ");
    expect(opening).toContain(`${x.s.name} chiede di spostare la tua partita da `);
    expect((await getVoiceContext(sent.calls[0]!.callControlId))!.variables!.new_field_name).toBe("");
  });

  it("dispatcher: oltre la scadenza la riga non compone e si ritira; richiesta decisa mentre la riga era affittata: ritirata", async () => {
    sent.calls.length = 0;
    const x = await pendingMove({ day: 179 });
    const sl = utcToLocal(x.b.startAt);
    await runChangeRequestFallback(x.requestId, localToUtc(sl.year, sl.month, sl.day - 2, 12, 0));
    const row = (await x.calls())[0]!;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(localToUtc(sl.year, sl.month, sl.day, 20, 30));
    await processRow({ ...row, attempts: 1 });
    vi.useRealTimers();
    expect(sent.calls).toHaveLength(0);
    expect((await x.calls())[0]).toMatchObject({ status: "failed", lastError: "request_expired" });

    const y = await pendingMove({ day: 180 });
    const sly = utcToLocal(y.b.startAt);
    await runChangeRequestFallback(y.requestId, localToUtc(sly.year, sly.month, sly.day - 2, 12, 0));
    const leased = (await y.calls())[0]!;
    expect(await answerMoveRequest({ requestId: y.requestId, answer: "decline", actor: { userId: y.p.id, role: "player", channel: "pwa" } })).toEqual({ status: "declined" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(localToUtc(sly.year, sly.month, sly.day - 2, 12, 5));
    await processRow({ ...leased, attempts: 1 });
    vi.useRealTimers();
    expect(sent.calls).toHaveLength(0);
    expect((await y.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_answered" });
  });

  it("richiamata: risposta senza esito = non risposta, riga con solo userId dentro 09-21 e prima della scadenza; esauriti i tentativi la richiesta resta pending", async () => {
    setDomainConfig({ phoneRetryMax: 1, phoneRetryIntervalMin: 10 });
    const x = await pendingMove({ day: 181 });
    const sl = utcToLocal(x.b.startAt);
    const t0 = localToUtc(sl.year, sl.month, sl.day - 3, 20, 55);
    await runChangeRequestFallback(x.requestId, t0);
    const first = (await x.calls())[0]!;
    // risposto ma senza alcun tool: la richiesta e' ancora pending -> non risposta; +10 minuti sarebbe le 21:05: apre il giorno dopo alle 09:00
    await recordCallOutcome({ outboxId: first.id, outcome: "answered", providerRef: "cc-p1" }, t0);
    const rows = await x.calls();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === first.id)).toMatchObject({ status: "failed", lastError: "no_answer" });
    const retry = rows.find((r) => r.id !== first.id)!;
    expect(retry).toMatchObject({ status: "pending", channel: "phone", structureId: null, userId: x.p.id, bookingId: x.b.id });
    expect((retry.payload as { phoneAttempt: number; recipientRole: string }).phoneAttempt).toBe(2);
    expect((retry.payload as { recipientRole: string }).recipientRole).toBe("player");
    expect(retry.nextAttemptAt.getTime()).toBe(localToUtc(sl.year, sl.month, sl.day - 2, 9, 0).getTime());
    // esauriti i tentativi: escalated, nessuna nuova riga, richiesta pending
    await recordCallOutcome({ outboxId: retry.id, outcome: "no_answer" }, retry.nextAttemptAt);
    expect(await x.calls()).toHaveLength(2);
    expect(await auditOf(x.b.id, "booking.move.fallback_call.escalated")).toHaveLength(1);
    expect((await requestRow(x.requestId)).status).toBe("pending");

    // la richiamata che cadrebbe dopo la scadenza non si inserisce
    const y = await pendingMove({ day: 182 });
    setDomainConfig({ phoneRetryMax: 3 });
    const t1 = plus(y.b.startAt, -1);
    expect(await runChangeRequestFallback(y.requestId, plus(y.b.startAt, -180))).toMatchObject({ status: "enqueued" });
    await recordCallOutcome({ outboxId: (await y.calls())[0]!.id, outcome: "no_answer" }, t1);
    expect(await y.calls()).toHaveLength(1);
    expect(await auditOf(y.b.id, "booking.move.fallback_call.expired")).toHaveLength(1);
  });

  it("richiesta chiusa dopo l'accodamento: la riga si ritira (risposta, ritiro del gestore)", async () => {
    const x = await pendingMove({ day: 183 });
    const sl = utcToLocal(x.b.startAt);
    await runChangeRequestFallback(x.requestId, localToUtc(sl.year, sl.month, sl.day - 2, 12, 0));
    expect((await x.calls())[0]!.status).toBe("pending");
    expect(await answerMoveRequest({ requestId: x.requestId, answer: "accept", actor: { userId: x.p.id, role: "player", channel: "pwa" } })).toEqual({ status: "accepted" });
    expect((await x.calls())[0]).toMatchObject({ status: "failed", lastError: "cancelled:move_request_answered" });
  });

  it("proposta arrivata solo con la chiamata di ripiego (avviso mai inviato): il ritiro del gestore avvisa il giocatore; con la chiamata solo in coda no", async () => {
    const x = await pendingMove({ day: 184 });
    const sl = utcToLocal(x.b.startAt);
    await runChangeRequestFallback(x.requestId, localToUtc(sl.year, sl.month, sl.day - 2, 12, 0));
    const results = async () => (await outbox({ kind: "player.move_result", userId: x.p.id })).filter((o) => (o.payload as { requestId?: string }).requestId === x.requestId);
    // la chiamata e' ancora in coda: la proposta non e' stata consegnata
    expect(await cancelMoveRequest({ requestId: x.requestId, actor: gestoreActor(x.s.gestoreId) })).toEqual({ status: "cancelled" });
    expect(await results()).toHaveLength(0);

    const y = await pendingMove({ day: 185 });
    const sly = utcToLocal(y.b.startAt);
    await runChangeRequestFallback(y.requestId, localToUtc(sly.year, sly.month, sly.day - 2, 12, 0));
    await db.update(schema.notificationsOutbox).set({ status: "sent", sentAt: new Date() }).where(eq(schema.notificationsOutbox.id, (await y.calls())[0]!.id));
    expect(await cancelMoveRequest({ requestId: y.requestId, actor: gestoreActor(y.s.gestoreId) })).toEqual({ status: "cancelled" });
    const res = (await outbox({ kind: "player.move_result", userId: y.p.id })).filter((o) => (o.payload as { requestId?: string }).requestId === y.requestId);
    expect(res.map((o) => (o.payload as { outcome: string }).outcome)).toEqual(["withdrawn"]);
  });
});
