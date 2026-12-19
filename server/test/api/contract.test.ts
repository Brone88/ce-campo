/**
 * Contratto client <-> server: il client tipizzato di @cecampo/shared (schemi zod di richieste e risposte) contro l'app vera.
 * Se una risposta si discosta dallo schema condiviso, `schema.parse` nel client fallisce qui.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { ApiError, createApiClient } from "@cecampo/shared";
import { env } from "../../src/config/env";
import { schema } from "../../src/db/client";
import { totp } from "../../src/http/totp";
import { resetAdminLockouts } from "../../src/routes/admin/auth";
import { checkFor } from "../domain/helpers";
import { closeDb, createTestSession, db, listen, slot, World } from "./helpers";

afterAll(closeDb);

/** fetch con jar di cookie; con `userId` parte con una sessione vera di quell'utente (stesso cookie del login). */
function jarFetch(userId?: string): typeof fetch {
  const jar = new Map<string, string>();
  let ready: Promise<void> | undefined;
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    if (userId) ready ??= createTestSession(userId).then((t) => void jar.set("cc_session", t));
    await ready;
    const headers = new Headers(init.headers);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetch(input as string, { ...init, headers });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const [k, ...v] = kv!.split("=");
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(k!);
      else jar.set(k!, v.join("="));
    }
    return res;
  }) as typeof fetch;
}

describe("typed client against the real API", () => {
  it("player flow: me, prefs, catalog, preview, search, accept (idempotent), bookings, channels", async () => {
    const w = new World();
    const s1 = await w.structure();
    const s2 = await w.structure();
    const f1 = await w.field(s1.id);
    const f2 = await w.field(s2.id);
    const p = await w.player({ order: [f1.id, f2.id], auto: false });
    const gest2 = await w.player(); // un secondo giocatore, per i 404
    const srv = await listen();
    try {
      const api = createApiClient(srv.base, { fetch: jarFetch(p.id) });
      const g = createApiClient(srv.base, { fetch: jarFetch(s2.gestoreId) });

      const config = await api.getConfig();
      expect(config.features).toEqual({ providers: expect.any(Object), moveRequests: expect.any(Boolean) });
      expect(config.appMode).toBe("dev");
      const me = await api.me.get();
      expect(me).toMatchObject({ canBook: true, missing: [], user: { id: p.id } });
      const prefs = await api.me.prefs();
      expect(prefs.orderedStructureIds).toEqual([s1.id, s2.id]);
      await g.gestore.updateStructure({ street: "Via Roma", streetNumber: "1", postalCode: "00100", city: "Roma", lat: 41.9, lng: 12.5 }, s2.id);
      // L'API accetta solo coordinate italiane; il test world sta altrove: si rimette la struttura accanto al giocatore.
      const [orig] = await db.select({ lat: schema.structures.lat, lng: schema.structures.lng }).from(schema.structures).where(eq(schema.structures.id, s1.id));
      await db.update(schema.structures).set({ lat: orig!.lat!, lng: orig!.lng! }).where(eq(schema.structures.id, s2.id));
      expect((await api.me.savePrefs({ ...prefs, radiusKm: 15 })).radiusKm).toBe(15);
      const prof = await api.me.profiles.create({ name: "Giovedì" });
      expect(prof).toMatchObject({ name: "Giovedì", orderedStructureIds: prefs.orderedStructureIds });
      expect((await api.me.profiles.update(prof.id, { name: "Lunedì", orderedStructureIds: [s2.id] })).orderedStructureIds).toEqual([s2.id]);
      expect((await api.me.profiles.list()).profiles.map((x) => x.name)).toEqual(["Lunedì"]);
      expect((await api.player.previewSearch({ startAt: slot(60).toISOString(), overrides: { profileId: prof.id } })).profile).toEqual({ id: prof.id, name: "Lunedì" });
      await api.me.profiles.remove(prof.id);
      expect((await api.me.profiles.list()).profiles).toEqual([]);
      expect((await api.player.catalog()).fields.map((f) => f.fieldId)).toEqual(expect.arrayContaining([f1.id, f2.id]));

      const start = slot(60).toISOString();
      const prev = await api.player.previewSearch({ startAt: start });
      expect(prev.list.map((x) => x.structureId)).toEqual([s1.id, s2.id]);
      expect(prev.list[0]).toMatchObject({ fieldIds: [f1.id], minPriceCents: 8000, maxPriceCents: 8000 });
      expect(prev.effectiveFirstChoiceStructureId).toBe(s1.id);
      const created = await api.player.createSearch({ startAt: start });
      expect(created.search.options).toHaveLength(2);
      // l'opzione porta struttura e tipo di campo: le pagine non consultano piu' il catalogo
      expect(created.search.options.map((o) => o.structureName).sort()).toEqual([s1.name, s2.name].sort());
      expect(created.search.options.every((o) => o.footballType > 0)).toBe(true);
      await expect(api.player.createSearch({ startAt: start })).rejects.toMatchObject({ status: 409, code: "active_search_exists" });
      expect((await api.player.activeSearch()).search?.id).toBe(created.search.id);
      expect((await api.player.search(created.search.id)).search.status).toBe("SEARCHING");

      // il gestore della 2a scelta risponde SI tramite il client gestore
      const checks = await g.gestore.checks();
      expect(checks.checks).toHaveLength(1);
      const c2 = (await checkFor(f2.id, slot(60)))!;
      expect(checks.checks[0]!.id).toBe(c2.id);
      expect(await g.gestore.answerCheck(c2.id, { answer: "yes" })).toEqual({ status: "applied" });
      const opt = (await api.player.search(created.search.id)).search.options.find((o) => o.structureId === s2.id)!;
      expect(opt.state).toBe("available");
      expect(opt).toMatchObject({ fieldId: f2.id, priceCents: 8000, fieldCount: 1 });

      const a1 = await api.player.acceptOption(created.search.id, opt.optionId!, "k-1");
      const a2 = await api.player.acceptOption(created.search.id, opt.optionId!, "k-1");
      expect(a2.bookingId).toBe(a1.bookingId);
      expect(a2.duplicate).toBe(true);
      expect((await api.player.bookings()).bookings[0]).toMatchObject({ id: a1.bookingId, status: "BOOKED" });
      const detail = (await api.player.booking(a1.bookingId)).booking;
      expect(detail.code).toBe(a1.code);
      expect(detail.structureName).toBe(s2.name);
      expect(detail.structureAddress).toMatchObject({ street: "Via Roma", streetNumber: "1", postalCode: "00100", city: "Roma" });
      expect((await g.gestore.booking(a1.bookingId)).booking.structureAddress.city).toBe(detail.structureAddress.city);
      // audit dell'annullamento: nessuno finché la prenotazione è attiva; «Altro» senza motivo è un 422 tipizzato
      expect(detail.conflict).toBeNull();
      expect(detail.cancellation).toBeNull();
      expect((await g.gestore.booking(a1.bookingId)).booking.cancellation).toBeNull();
      await expect(g.gestore.reportConflict(a1.bookingId, { reason: "other" })).rejects.toMatchObject({ status: 422, body: { error: "details_required" } });
      // avviso sulla prenotazione (Trello #79 S2): compare nelle due viste, la prenotazione resta BOOKED, la rimozione lo toglie
      expect(detail.notes).toEqual([]);
      const note = await g.gestore.addBookingNote(a1.bookingId, { text: "Le docce oggi non funzionano" }, "note-k1");
      expect(note).toMatchObject({ status: "applied", noteId: expect.any(String) });
      expect((await g.gestore.addBookingNote(a1.bookingId, { text: "Le docce oggi non funzionano" }, "note-k1")).status).toBe("duplicate");
      expect((await api.player.booking(a1.bookingId)).booking).toMatchObject({ status: "BOOKED", notes: [{ id: note.noteId, text: "Le docce oggi non funzionano" }] });
      expect((await g.gestore.booking(a1.bookingId)).booking.notes).toHaveLength(1);
      await expect(g.gestore.addBookingNote(a1.bookingId, { text: "ab" })).rejects.toMatchObject({ status: 400 });
      expect((await g.gestore.removeBookingNote(a1.bookingId, note.noteId!)).status).toBe("applied");
      expect((await api.player.booking(a1.bookingId)).booking.notes).toEqual([]);

      // il gestore vede la prenotazione con i dati autorizzati
      expect((await g.gestore.booking(a1.bookingId)).booking.player?.name).toBe(p.name);
      expect((await g.gestore.bookings()).bookings.map((b) => b.id)).toContain(a1.bookingId);

      const ch = await api.me.channels();
      expect(ch.channels.map((c) => c.provider)).toEqual(["whatsapp", "telegram", "email"]);
      await expect(api.me.setPrimaryChannel({ provider: "telegram" })).rejects.toBeInstanceOf(ApiError);
      const gw = createApiClient(srv.base, { fetch: jarFetch(gest2.id) });
      await expect(gw.player.booking(a1.bookingId)).rejects.toMatchObject({ status: 404 });
      // annullamento del giocatore (Trello #79 S3): chi non è il proprietario 403, il proprietario annulla (idempotente), le viste lo mostrano
      await expect(gw.player.cancelBooking(a1.bookingId)).rejects.toMatchObject({ status: 403, code: "forbidden" });
      expect(await api.player.cancelBooking(a1.bookingId, "cancel-k1")).toEqual({ status: "cancelled" });
      expect(await api.player.cancelBooking(a1.bookingId, "cancel-k1")).toEqual({ status: "duplicate" });
      expect((await api.player.booking(a1.bookingId)).booking).toMatchObject({ status: "CANCELLED", cancellation: { by: "player", reason: "player", structureReason: null } });
      expect((await g.gestore.booking(a1.bookingId)).booking.cancellation).toMatchObject({ by: "player", reason: "player" });
    } finally {
      await srv.close();
    }
  });

  it("gestore flow: structure, calendar, delegation preview, channels, call windows, usage, service state", async () => {
    const w = new World();
    const s = await w.structure();
    const f = await w.field(s.id);
    const srv = await listen();
    try {
      const g = createApiClient(srv.base, { fetch: jarFetch(s.gestoreId) });
      const st = await g.gestore.structure();
      expect(st.structure.id).toBe(s.id);
      expect(st.fields.map((x) => x.id)).toEqual([f.id]);
      expect(st.structure.geocoded).toBe(true);
      const day = slot(70).toISOString().slice(0, 10);
      const cal = await g.gestore.calendar({ fieldId: f.id, from: day, to: day });
      expect(cal.slots[0]!.state).toBe("UNKNOWN");
      // Trello #117: gli orari di gioco e nessun ritaglio su un giorno senza ancore
      expect(cal).toMatchObject({ openingTime: "14:00", closingTime: "23:00" });
      expect(cal.slots).toHaveLength(18); // mezz'ore
      expect(cal.slots.every((x) => !("remnant" in x))).toBe(true);
      // Trello #103: «Segna aperto» (stesse rotte della delega) con i campi nuovi; le deleghe non esistono piu'
      const prev = await g.gestore.previewDelegation({ kind: "single", fieldId: f.id, startAt: cal.slots[0]!.startAt, overwrite: true });
      expect(prev.included).toBe(3); // una partita = tre mezz'ore
      expect(prev).toMatchObject({ bookings: 0, previewToken: expect.any(String) });
      const made = await g.gestore.createDelegation({ kind: "single", fieldId: f.id, startAt: cal.slots[0]!.startAt, overwrite: true, previewToken: prev.previewToken }, "open-k1");
      expect(made).toMatchObject({ status: "applied", cancelledBookingIds: [] });
      expect((await g.gestore.createDelegation({ kind: "single", fieldId: f.id, startAt: cal.slots[0]!.startAt, overwrite: true, previewToken: prev.previewToken }, "open-k1")).status).toBe("duplicate");
      expect((await g.gestore.delegations()).delegations).toEqual([]);
      await expect(g.gestore.revokeDelegation(made.delegationId)).rejects.toMatchObject({ status: 404, body: { error: "not_found" } });
      const ev = await g.gestore.createExternalEvent({ fieldId: f.id, from: cal.slots[1]!.startAt, to: cal.slots[1]!.endAt });
      expect(ev.eventId).toBeTruthy();
      // Trello #103: the closure preview carries a token, the batch records several intervals at once
      const closing = { structureId: s.id, ranges: [{ from: cal.slots[0]!.startAt, to: cal.slots[0]!.endAt }] };
      const pv = await g.gestore.previewClosure(closing);
      expect(pv.previewToken).toBeTruthy();
      expect((await g.gestore.closeStructure({ ...closing, previewToken: pv.previewToken }, "contract-closure")).status).toBe("applied");
      const batch = await g.gestore.createExternalEvents({ fieldId: f.id, ranges: [{ from: cal.slots[3]!.startAt, to: cal.slots[3]!.endAt }, { from: cal.slots[5]!.startAt, to: cal.slots[5]!.endAt }], ifUnbooked: true }, "contract-batch");
      expect(batch.eventIds).toHaveLength(2);
      expect((await g.gestore.checks()).checks).toEqual([]);
      const chans = await g.gestore.channels();
      expect(chans.primary).toBe("phone");
      expect((await g.gestore.setCallWindows({ windows: [{ dayOfWeek: 1, startMinute: 540, endMinute: 720 }], exceptions: [] })).windows).toHaveLength(1);
      expect((await g.gestore.serviceState()).serviceState).toBeTruthy();
      const nf = await g.gestore.createField({ name: "Campo extra", footballType: 7, environment: "indoor", price90Cents: 9000 });
      expect(nf.field.footballType).toBe(7);
      const f8 = await g.gestore.createField({ name: "Campo a 8", footballType: 8, environment: "outdoor", price90Cents: 9000 });
      expect(f8.field.footballType).toBe(8);
      expect((await g.gestore.structure()).fields.some((x) => x.footballType === 8)).toBe(true);
      await expect(g.gestore.structure(slot(1).toISOString())).rejects.toMatchObject({ status: 403 });
    } finally {
      await srv.close();
    }
  });

  it("admin flows through the typed client", async () => {
    await resetAdminLockouts();
    const w = new World();
    const p = await w.player();
    const srv = await listen();
    try {
      const a = createApiClient(srv.base, { fetch: jarFetch() });
      expect(await a.admin.config()).toEqual({ configured: true });
      const l = await a.admin.login({ email: env.ADMIN_EMAIL!, password: env.ADMIN_PASSWORD! });
      expect(await a.admin.mfa({ mfaToken: l.mfaToken, code: totp(env.ADMIN_TOTP_SECRET!) })).toEqual({ email: env.ADMIN_EMAIL });
      const list = await a.admin.structures({ pageSize: 5 });
      expect(list.items.length).toBeGreaterThan(0);
      const detail = await a.admin.structure(list.items[0]!.id);
      expect(detail.structure.id).toBe(list.items[0]!.id);
      const created = await a.admin.createStructure({ name: `Contratto ${Date.now().toString(36)}` });
      expect(created.structure.status).toBe("draft");
      expect((await a.admin.setServiceState(created.structure.id, "trial")).structure.serviceState).toBe("trial");
      const sum = await a.admin.reportSummary({ dataMode: "demo" });
      expect(sum.filters.dataMode).toBe("demo");
      expect((await a.admin.reportOperations({ limit: 3 })).items.length).toBeLessThanOrEqual(3);
      expect((await a.admin.reportQuality()).reconciliation.diffMicros).toBe(0);
      expect((await a.admin.reportPriceList()).creditsPerEur).toBe(env.CREDITS_PER_EUR);
      await a.admin.logout();
      await expect(a.admin.structures()).rejects.toMatchObject({ status: 401, code: "admin_unauthenticated" });
    } finally {
      await srv.close();
    }
  });
});
