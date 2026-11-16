/** Strumenti del giocatore. Il dominio autorizza; qui si passa sempre l'attore reale. */
import { z } from "zod";
import { FOOTBALL_TYPES, FootballTypeSchema } from "@cecampo/shared";
import { getActiveSearch } from "../../domain";
import { setPlayerHome } from "../../domain/prefs";
import { dedupeByLabel } from "../../routes/api/geo";
import { geocode } from "../../metering/providers/photon";
import { acceptAlt, optionAnswer, proposeStop, requestAlternatives, requireAuth, showRecap, startSearch } from "../commands";
import { draftToSearch } from "../draft";
import { euro, slotLabel } from "../format";
import { playerBooking, playerBookings, playerContext } from "../queries";
import type { DraftState } from "../state";
import { bookingCard, searchWidgets } from "../widgets";
import { bool, defineTool, num, obj, oneOf, str } from "./types";

export const playerTools = [
  defineTool({
    name: "get_preferences",
    roles: ["player"],
    description: "Preferenze del giocatore: sport predefinito, raggio, ambiente, budget, modalità automatica/manuale, posizione e strutture preferite.",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const { prefs } = await playerContext(t.user.id);
      if (!prefs) return { hasPreferences: false };
      return {
        hasPreferences: true,
        footballType: prefs.footballType,
        radiusKm: prefs.radiusKm,
        environment: prefs.environment,
        maxPrice: prefs.maxPriceCents != null ? euro(prefs.maxPriceCents) : null,
        automaticBookingDefault: prefs.automaticBookingDefault,
        hasHomeLocation: prefs.homeLat != null && prefs.homeLng != null,
        homeLabel: prefs.homeLabel,
        rankedStructuresCount: prefs.orderedStructureIds.length,
        excludedStructuresCount: prefs.excludedStructureIds.length,
      };
    },
  }),

  defineTool({
    name: "draft_search",
    roles: ["player"],
    description:
      "Aggiorna la bozza di ricerca con ciò che l'utente ha detto (date e orari locali Europe/Rome). Restituisce la bozza e i dati ancora mancanti. Non cerca e non prenota nulla.",
    parameters: obj({
      date: str("Data YYYY-MM-DD (risolvi 'venerdi', 'domani' dalla data odierna)"),
      time: str("Ora di inizio HH:MM (24h)"),
      football_type: { type: "integer", enum: [...FOOTBALL_TYPES], description: `Giocatori per squadra: 5 (calcetto), ${FOOTBALL_TYPES.filter((n) => n !== 5).join(", ")}` },
      environment: oneOf(["indoor", "outdoor"], "Ambiente"),
      max_price_eur: num("Prezzo massimo per 90 minuti in euro"),
      radius_km: num("Raggio in km (0-48)"),
      near_me: bool("L'utente ha detto 'vicino a me'"),
      reset: bool("Ricomincia la bozza da zero"),
    }),
    schema: z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
        football_type: FootballTypeSchema.optional(),
        environment: z.enum(["indoor", "outdoor"]).optional(),
        max_price_eur: z.number().positive().max(1000).optional(),
        radius_km: z.number().min(0).max(48).optional(),
        near_me: z.boolean().optional(),
        reset: z.boolean().optional(),
      })
      .strict(),
    async run(t, a) {
      const d: DraftState = a.reset ? {} : { ...(t.conv.scope.draft ?? {}) };
      if (a.date) d.date = a.date;
      if (a.time) d.time = a.time.padStart(5, "0");
      if (a.football_type) d.footballType = a.football_type;
      if (a.environment) d.environment = a.environment;
      if (a.max_price_eur != null) d.maxPriceCents = Math.round(a.max_price_eur * 100);
      if (a.radius_km != null) d.radiusKm = a.radius_km;
      if (a.near_me) d.nearMe = true;
      t.conv.scope.draft = d;
      const r = await draftToSearch(t, d);
      const { prefs } = await playerContext(t.user.id);
      const hasHome = prefs?.homeLat != null && prefs?.homeLng != null;
      return {
        draft: d,
        missing: "missing" in r ? r.missing : [],
        ready: !("missing" in r),
        starts: "startAt" in r ? slotLabel(r.startAt, new Date(r.startAt.getTime() + 90 * 60_000)) : null,
        locationNote: d.nearMe && !hasHome ? "posizione non impostata: chiedi l’indirizzo e usa set_home_location" : undefined,
      };
    },
  }),

  defineTool({
    name: "set_home_location",
    roles: ["player"],
    description:
      "Salva la posizione abituale del giocatore a partire da un indirizzo (via e città). Se gli indirizzi possibili sono più d'uno, mostra i candidati da scegliere: richiama lo strumento con l'etichetta esatta scelta.",
    parameters: obj({ address: str("Indirizzo scritto dall'utente, oppure l'etichetta esatta di un candidato proposto") }, ["address"]),
    schema: z.object({ address: z.string().trim().min(3).max(200) }).strict(),
    async run(t, a) {
      const norm = (s: string) => s.trim().toLowerCase();
      const known = t.conv.scope.addressCandidates?.items.find((c) => norm(c.label) === norm(a.address));
      let hit = known;
      if (!hit) {
        const { prefs } = await playerContext(t.user.id);
        const bias = prefs?.homeLat != null && prefs?.homeLng != null ? { lat: prefs.homeLat, lng: prefs.homeLng } : undefined;
        let results: Awaited<ReturnType<typeof geocode>>;
        try {
          results = dedupeByLabel(await geocode(a.address, { kind: "place", bias }));
        } catch (e) {
          console.error("[agent] geocode failed:", (e as Error).message);
          return { saved: false, error: "geocoder_unavailable" };
        }
        if (results.length === 0) return { saved: false, found: 0 };
        if (results.length > 1) {
          const items = results.slice(0, 3);
          t.conv.scope.addressCandidates = { items, createdAt: new Date().toISOString() };
          t.widgets.push({ type: "actions", actions: items.map((c) => t.textAction(c.label, c.label)) });
          return { saved: false, candidates: items.map((c) => c.label) };
        }
        hit = results[0];
      }
      await setPlayerHome(t.user.id, { lat: hit!.lat, lng: hit!.lng, label: hit!.label });
      delete t.conv.scope.addressCandidates;
      return { saved: true, label: hit!.label };
    },
  }),

  defineTool({
    name: "preview_search",
    roles: ["player"],
    description:
      "Mostra al giocatore il riepilogo (modalità, lista dei campi) della bozza e chiede l'autorizzazione. Obbligatorio prima di start_search. Non avvia nulla.",
    parameters: obj({ mode: oneOf(["auto", "manual"], "Modalità solo per questa ricerca (se l'utente la chiede)") }),
    schema: z.object({ mode: z.enum(["auto", "manual"]).optional() }).strict(),
    async run(t, a) {
      const d = t.conv.scope.draft;
      if (!d) return { status: "no_draft", hint: "chiama prima draft_search" };
      const r = await draftToSearch(t, d);
      if ("missing" in r) return { status: "missing_details", missing: r.missing };
      return showRecap(t, r.draft, a.mode);
    },
  }),

  defineTool({
    name: "start_search",
    roles: ["player"],
    description:
      "Avvia la ricerca del riepilogo mostrato. Funziona SOLO se in questo stesso messaggio l'utente ha autorizzato esplicitamente (pulsante o 'sì'). Usa il riepilogo salvato: non servono argomenti.",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const recap = t.conv.scope.recap;
      if (!recap) return { status: "recap_required", hint: "mostra prima il riepilogo con preview_search" };
      if (requireAuth(t, `search:${recap.id}`)) {
        return { status: "authorization_required", hint: "l'utente non ha ancora autorizzato il riepilogo in questo messaggio" };
      }
      const r = await startSearch(t, recap.id);
      return r.ok ? { status: "started" } : { status: "not_started", reason: r.code };
    },
  }),

  defineTool({
    name: "get_active_search",
    roles: ["player"],
    description: "Stato della ricerca attiva del giocatore e delle sue opzioni (verifica in corso, disponibile, prenotato...).",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const a = await getActiveSearch(t.user.id);
      if (!a) return { active: false };
      t.widgets.push(...searchWidgets(t, a));
      return {
        active: true,
        status: a.status,
        mode: a.mode,
        startsAt: a.startAt.toISOString(),
        exhausted: a.exhausted,
        options: a.options.map((o) => ({
          option_id: o.optionId,
          structure: o.structureName,
          structure_id: o.structureId,
          field: o.fieldName,
          fields: o.fieldCount,
          state: o.state,
        })),
      };
    },
  }),

  defineTool({
    name: "answer_option",
    roles: ["player"],
    description:
      "Risponde a una disponibilità proposta ('Vuoi prenotare?'). 'decline' = No, continua. 'accept' prenota solo se l'utente ha appena confermato con il pulsante o un 'sì' riferito a quell'unica proposta.",
    parameters: obj({ option_id: str("Identificativo option_id della struttura disponibile (dai risultati di get_active_search)"), answer: oneOf(["accept", "decline"], "Risposta") }, ["option_id", "answer"]),
    schema: z.object({ option_id: z.string().uuid(), answer: z.enum(["accept", "decline"]) }).strict(),
    async run(t, a) {
      const s = await getActiveSearch(t.user.id);
      const o = s?.options.find((x) => x.optionId === a.option_id);
      if (!s || !o?.optionId) return { status: "not_found" };
      const r = await optionAnswer(t, a.answer, s.id, o.optionId);
      return { status: r.ok ? "done" : "refused", message: r.text };
    },
  }),

  defineTool({
    name: "cancel_search",
    roles: ["player"],
    description:
      "Propone di interrompere la ricerca attiva per prepararne una nuova (UC11): mostra 'Interrompi e prepara nuova richiesta' / 'Mantieni la ricerca attuale'. Non interrompe senza conferma esplicita.",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const a = await getActiveSearch(t.user.id);
      if (!a) return { status: "no_active_search" };
      await proposeStop(t, a.id, a.startAt);
      return { status: "confirmation_requested" };
    },
  }),

  defineTool({
    name: "list_bookings",
    roles: ["player"],
    description: "Prenotazioni del giocatore (le più recenti).",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const rows = await playerBookings(t.user.id, 8);
      for (const b of rows.slice(0, 5)) t.widgets.push(bookingCard(t, b));
      return rows.map((b) => ({ code: b.code, status: b.status, field: `${b.structureName} ${b.fieldName}`, when: slotLabel(b.startAt, b.endAt), price: euro(b.priceCents) }));
    },
  }),

  defineTool({
    name: "booking_details",
    roles: ["player"],
    description: "Dettaglio di una prenotazione del giocatore, per codice (es. CC-1042).",
    parameters: obj({ booking: str("Codice della prenotazione") }, ["booking"]),
    schema: z.object({ booking: z.string().min(3).max(64) }).strict(),
    async run(t, a) {
      const b = await playerBooking(t.user.id, a.booking);
      if (!b) return { status: "not_found" };
      t.widgets.push(bookingCard(t, b));
      return { code: b.code, status: b.status, field: `${b.structureName} ${b.fieldName}`, when: slotLabel(b.startAt, b.endAt), price: euro(b.priceCents) };
    },
  }),

  defineTool({
    name: "request_alternatives",
    roles: ["player"],
    description:
      "Dopo un problema segnalato dalla struttura su una prenotazione, cerca alternative con gli stessi vincoli. Usalo solo se il giocatore l'ha chiesto ('Sì, cerca alternative').",
    parameters: obj({ booking: str("Codice della prenotazione in conflitto") }, ["booking"]),
    schema: z.object({ booking: z.string().min(3).max(64) }).strict(),
    async run(t, a) {
      return requestAlternatives(t, a.booking);
    },
  }),

  defineTool({
    name: "accept_alternative",
    roles: ["player"],
    description:
      "Autorizza un'alternativa e sostituisce la prenotazione in conflitto. Richiede il consenso esplicito dato in questo messaggio ('Autorizza questa alternativa' o un 'sì' riferito a quell'alternativa).",
    parameters: obj({ booking: str("Codice della prenotazione"), field_id: str("Identificativo del campo alternativo") }, ["booking", "field_id"]),
    schema: z.object({ booking: z.string().min(3).max(64), field_id: z.string().uuid() }).strict(),
    async run(t, a) {
      const b = await playerBooking(t.user.id, a.booking);
      if (!b) return { status: "not_found" };
      if (requireAuth(t, `alt:${b.id}:${a.field_id}`)) return { status: "authorization_required" };
      const r = await acceptAlt(t, b.id, a.field_id);
      return { status: r.ok ? "done" : "refused", message: r.text };
    },
  }),
];
