/** Strumenti del giocatore. Il dominio autorizza; qui si passa sempre l'attore reale. */
import { z } from "zod";
import type { TurnCtx } from "../turn";
import { FOOTBALL_TYPES, FootballTypeSchema, type ChatWidget } from "@cecampo/shared";
import { forPlayer } from "../../domain/change-requests";
import { activeNotesOf, activeStructureNotices, getActiveSearch, getRecentNoAvailability, loadCatalog, pendingMoveRequestsOf, pendingRequestRow, previewSearch, structureOrder, verificationMissing } from "../../domain";
import { domainConfig, SLOT_MS } from "../../domain/config";
import { closingLabel, gridTimesOf, startInWindow } from "../../domain/grid";
import { db } from "../../db/client";
import { isHalfHour, localToUtc, parseHHMM, parseYMD } from "../../domain/time";
import { matchByName, stripLeadingArticles } from "../../domain/names";
import { setPlayerHome } from "../../domain/prefs";
import { listProfiles } from "../../domain/profiles";
import { dedupeByLabel } from "../../routes/api/geo";
import { geocode } from "../../metering/providers/photon";
import { acceptAlt, answerMoveCmd, cancelOwnBooking, declineAlt, optionAnswer, proposeStop, requestAlternatives, moveDeclineGuard, requireAuth, retrySearch, searchOverrides, sendMoveRequest, startSearch, proposeSearch } from "../commands";
import { draftToSearch, publicDraft } from "../draft";
import { euro, slotLabel } from "../format";
import { MOVE_PLAYER_NO_CANCEL_LABEL, MOVE_PLAYER_YES_LABEL, visibleReasonOf } from "../../channels/templates";
import { latestConflictOf, pendingMoveRequestsForPlayer, playerBooking, playerBookings, playerContext, resolvePlayerBooking, type BookingRowView } from "../queries";
import { hasLiveConflict, isFresh, newId, type DraftState } from "../state";
import { noticeBrief, relevantNotices } from "../notices";
import { bookingCard, completeAccessWidgets, hasAccessWidget, searchWidgets } from "../widgets";
import { bool, defineTool, num, obj, oneOf, str } from "./types";

/** Nomi delle strutture nell'ordine scelto (preferenza personale o profilo), senza quelle escluse. */
async function rankedStructureNames(prefs: { orderedStructureIds: string[]; excludedStructureIds: string[] }): Promise<string[]> {
  const catalog = await loadCatalog();
  const names = new Map(catalog.map((f) => [f.structureId, f.structureName]));
  const excluded = new Set(prefs.excludedStructureIds);
  return structureOrder(catalog, prefs.orderedStructureIds)
    .filter((id) => !excluded.has(id))
    .map((id) => names.get(id)!);
}

/** Per il confronto dei nomi dei profili: minuscolo, senza accenti, spazi singoli e ai margini tolti. */
const normProfileName = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Il profilo che il giocatore ha nominato: nome uguale (normalizzato), altrimenti l'unico che inizia o contiene quel testo. */
function matchProfile<T extends { name: string }>(list: T[], said: string): { hit?: T; ambiguous: boolean } {
  const q = normProfileName(said);
  if (!q) return { ambiguous: false };
  const exact = list.filter((p) => normProfileName(p.name) === q);
  if (exact.length === 1) return { hit: exact[0], ambiguous: false };
  for (const test of [(n: string) => n.startsWith(q), (n: string) => n.includes(q)]) {
    const hits = list.filter((p) => test(normProfileName(p.name)));
    if (hits.length === 1) return { hit: hits[0], ambiguous: false };
    if (hits.length > 1) return { ambiguous: true };
  }
  return { ambiguous: exact.length > 1 };
}

const bookingBrief = (b: BookingRowView) => ({ code: b.code, field: `${b.structureName} ${b.fieldName}`, when: slotLabel(b.startAt, b.endAt), status: b.status });

/** Quale prenotazione: le candidate come righe, mai un codice inventato. */
const whichBooking = (t: TurnCtx, candidates: BookingRowView[]) => {
  t.widgets.push({ type: "rows", title: t.c.text.whichBooking, rows: candidates.map((b) => ({ indicator: b.code, title: `${b.structureName} · ${b.fieldName}`, subtitle: slotLabel(b.startAt, b.endAt) })) });
  return { status: "which_booking", candidates: candidates.map(bookingBrief) };
};

export const playerTools = [
  defineTool({
    name: "get_preferences",
    roles: ["player"],
    description: "Preferenze del giocatore: sport predefinito, raggio, budget, modalità automatica/manuale, posizione e strutture preferite, più i nomi dei suoi profili di strutture. Con `profile` mostra le strutture di quel profilo al posto di quelle personali.",
    parameters: obj({ profile: str("Nome del profilo/gruppo di strutture di cui mostrare ordine ed esclusioni; ometti per la preferenza personale") }),
    schema: z.object({ profile: z.string().trim().max(100).optional() }).strict(),
    async run(t, a) {
      const [{ prefs }, profiles] = await Promise.all([playerContext(t.user.id), listProfiles(t.user.id)]);
      const profileNames = profiles.map((p) => p.name);
      let chosen: (typeof profiles)[number] | undefined;
      if (a.profile) {
        const m = matchProfile(profiles, a.profile);
        if (!m.hit) return { error: "unknown_profile", profiles: profileNames };
        chosen = m.hit;
      }
      if (!prefs) return { hasPreferences: false, profiles: profileNames, ...(chosen ? { profile: chosen.name, rankedStructures: await rankedStructureNames(chosen), rankedStructuresCount: chosen.orderedStructureIds.length, excludedStructuresCount: chosen.excludedStructureIds.length } : {}) };
      const structurePrefs = chosen ?? prefs;
      return {
        profiles: profileNames,
        ...(chosen ? { profile: chosen.name } : {}),
        hasPreferences: true,
        footballType: prefs.footballType,
        radiusKm: prefs.radiusKm,
        maxPrice: prefs.maxPriceCents != null ? euro(prefs.maxPriceCents) : null,
        automaticBookingDefault: prefs.automaticBookingDefault,
        hasHomeLocation: prefs.homeLat != null && prefs.homeLng != null,
        homeLabel: prefs.homeLabel,
        rankedStructures: await rankedStructureNames(structurePrefs),
        rankedStructuresCount: structurePrefs.orderedStructureIds.length,
        excludedStructuresCount: structurePrefs.excludedStructureIds.length,
      };
    },
  }),

  defineTool({
    name: "draft_search",
    roles: ["player"],
    description:
      "Aggiorna la bozza di ricerca con ciò che l'utente ha detto (date e orari locali Europe/Rome). Restituisce la bozza e i dati ancora mancanti. Non cerca e non prenota nulla. Con ready:true chiama subito preview_search.",
    parameters: obj({
      date: str("Data YYYY-MM-DD (risolvi 'venerdi', 'domani' dalla data odierna)"),
      time: str("Ora di inizio HH:MM (24h)"),
      football_type: { type: "integer", enum: [...FOOTBALL_TYPES], description: `Giocatori per squadra: 5 (calcetto), ${FOOTBALL_TYPES.filter((n) => n !== 5).join(", ")}` },
      environment: oneOf(["indoor", "outdoor"], "Ambiente"),
      max_price_eur: num("Prezzo massimo per 90 minuti in euro"),
      radius_km: num("Raggio in km (0-48)"),
      near_me: bool("L'utente ha detto 'vicino a me'"),
      reset: bool("Ricomincia la bozza da zero"),
      structures: { type: "array", items: { type: "string" }, description: "Elenco COMPLETO e ordinato dei nomi delle strutture che l'utente ha nominato o vuole per questa ricerca: solo il nome della struttura, senza articoli o preposizioni («all'Antistadio» → «Antistadio»). Elenco vuoto = torna alla lista della preferenza personale o del profilo scelto." },
      profile: str("Nome del profilo/gruppo di strutture nominato dal giocatore (es. «gruppo calcetto giovedì»); ometti per la preferenza personale. Stringa vuota = torna alla preferenza personale"),
      alternatives: oneOf(["all", "none"], "Risposta dell'utente a «Vuoi valutare anche queste alternative?»: all = sì, anche le altre della preferenza personale o del profilo scelto; none = no, solo quelle scelte"),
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
        structures: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
        profile: z.string().trim().max(100).optional(),
        alternatives: z.enum(["all", "none"]).optional(),
      })
      .strict(),
    async run(t, a) {
      // profile named by the player: resolved first, so an unknown name changes nothing in the draft
      let profileHit: { id: string; name: string } | undefined;
      if (a.profile) {
        const profiles = await listProfiles(t.user.id);
        const m = matchProfile(profiles, a.profile);
        if (!m.hit) {
          return { error: m.ambiguous ? "ambiguous_profile" : "unknown_profile", unknownProfile: a.profile, profiles: profiles.map((p) => p.name), hint: "nessuna modifica alla bozza: chiedi al giocatore quale di questi profili intende (o se vuole la preferenza personale)" };
        }
        profileHit = { id: m.hit.id, name: m.hit.name };
      }
      const d: DraftState = a.reset ? {} : { ...(t.conv.scope.draft ?? {}) };
      if (profileHit) {
        if (d.profileId !== profileHit.id) {
          // another profile changes the list the picker was about: ask again
          delete d.alternatives;
          delete d.offered;
          delete d.askId;
        }
        d.profileId = profileHit.id;
        d.profileName = profileHit.name;
      } else if (a.profile !== undefined) {
        if (d.profileId) {
          // back to the personal preference: the list changes here too, so the picker asks again
          delete d.alternatives;
          delete d.offered;
          delete d.askId;
        }
        delete d.profileId;
        delete d.profileName;
      }
      if (a.date) d.date = a.date;
      if (a.time) d.time = a.time.padStart(5, "0");
      if (a.football_type) d.footballType = a.football_type;
      if (a.environment) d.environment = a.environment;
      if (a.max_price_eur != null) d.maxPriceCents = Math.round(a.max_price_eur * 100);
      if (a.radius_km != null) d.radiusKm = a.radius_km;
      if (a.near_me) d.nearMe = true;

      // structures named by the player: each name must match exactly one structure of the catalog
      const unknownStructures: string[] = [];
      const ambiguousStructures: Array<{ said: string; candidates: string[] }> = [];
      if (a.structures) {
        const catalog = await loadCatalog();
        const pool = [...new Map(catalog.map((f) => [f.structureId, { id: f.structureId, name: f.structureName }])).values()];
        const found: Array<{ id: string; name: string }> = [];
        for (const said of a.structures) {
          let hits = matchByName(pool, said);
          if (hits.length === 0) hits = matchByName(pool, stripLeadingArticles(said));
          if (hits.length === 0) unknownStructures.push(said);
          else if (hits.length > 1) ambiguousStructures.push({ said, candidates: hits.map((h) => h.name) });
          else if (!found.some((x) => x.id === hits[0]!.id)) found.push(hits[0]!);
        }
        if (a.structures.length === 0) {
          delete d.structures;
          delete d.alternatives;
          delete d.offered;
          delete d.askId;
        } else if (found.length > 0) {
          const same = d.structures?.length === found.length && d.structures.every((x, i) => x.id === found[i]!.id);
          if (same) {
            // the same list while the picker is open = «only those»
            if (d.alternatives === "asked") {
              d.alternatives = "done";
              delete d.askId;
              delete d.offered;
            }
          } else {
            const answeredPicker = d.alternatives === "asked";
            d.structures = found;
            delete d.offered;
            delete d.askId;
            // a list sent while the picker is open is the answer to it; otherwise a different set asks again
            if (answeredPicker) d.alternatives = "done";
            else delete d.alternatives;
          }
        }
      }
      let notReady = false;
      if (a.alternatives) {
        if (a.alternatives === "all" && d.structures) {
          // the chosen ones first, then the profile order (profile exclusions and draft filters applied) without repeating them
          const sd = await draftToSearch(t, d);
          if ("missing" in sd) notReady = true;
          else {
            const profile = await previewSearch(t.user.id, sd.draft, await searchOverrides(undefined, undefined, d.profileId));
            if ("error" in profile) notReady = true;
            else {
              const have = new Set(d.structures.map((x) => x.id));
              d.structures = [...d.structures, ...profile.list.filter((st) => !have.has(st.structureId)).map((st) => ({ id: st.structureId, name: st.structureName }))];
            }
          }
        }
        if (!notReady) {
          d.alternatives = "done";
          delete d.askId;
        }
      }
      t.conv.scope.draft = d;
      if (!isFresh(t.conv.scope.draftAt, t.now)) t.conv.scope.draftAt = t.now.toISOString();
      t.conv.scope.recap = undefined; // the draft changed: a recap shown before is no longer the one to authorize
      const r = await draftToSearch(t, d);
      const { prefs } = await playerContext(t.user.id);
      const hasHome = prefs?.homeLat != null && prefs?.homeLng != null;
      const locationNote = d.nearMe && !hasHome ? "posizione non impostata: chiedi l’indirizzo e usa set_home_location" : undefined;
      const ready = !("missing" in r);
      const clean = ready && !unknownStructures.length && !ambiguousStructures.length && !locationNote && !notReady;
      return {
        draft: publicDraft(d),
        missing: "missing" in r ? r.missing : [],
        ready,
        starts: "startAt" in r ? slotLabel(r.startAt, new Date(r.startAt.getTime() + 90 * 60_000)) : null,
        locationNote,
        ...(unknownStructures.length ? { unknownStructures } : {}),
        ...(ambiguousStructures.length ? { ambiguousStructures } : {}),
        ...(clean ? { next: "chiama ora preview_search in questa stessa risposta, prima di scrivere al giocatore: strutture e modalità le decidono la preferenza personale o il profilo scelto, non chiederle" } : {}),
        ...(notReady ? { alternativesNotApplied: "mancano dati della bozza o la ricerca non è valida: completa i dati e riprova" } : {}),
      };
    },
  }),

  defineTool({
    name: "show_access_card",
    roles: ["player"],
    description:
      "Mostra la scheda «Completa il tuo accesso». Chiamala quando il giocatore non verificato chiede di prenotare e la scheda non è già stata allegata a questa risposta.",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const missing = await verificationMissing(t.user.id);
      if (!Array.isArray(missing) || missing.length === 0) return { status: "verified" };
      if (!hasAccessWidget(t.widgets as ChatWidget[])) t.widgets.push(...completeAccessWidgets(t, missing));
      return { status: "access_card_shown", missing };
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
      "Mostra al giocatore la lista delle strutture e, se sono più di una, la modalità, e chiede conferma (status confirm_shown). Va chiamato appena draft_search risponde ready:true, senza altre domande: le strutture e la modalità vengono dalla preferenza personale o dal profilo scelto. Solo se il giocatore ha nominato lui delle strutture può prima proporre le alternative (status alternatives_offered: aspetta la risposta). Obbligatorio prima di start_search. Non avvia nulla.",
    parameters: obj({ mode: oneOf(["auto", "manual"], "Modalità solo per questa ricerca (se l'utente la chiede)") }),
    schema: z.object({ mode: z.enum(["auto", "manual"]).optional() }).strict(),
    async run(t, a) {
      const d = t.conv.scope.draft;
      if (!d) return { status: "no_draft", hint: "chiama prima draft_search" };
      const r = await draftToSearch(t, d);
      if ("missing" in r) return { status: "missing_details", missing: r.missing };
      return proposeSearch(t, r.draft, a.mode);
    },
  }),

  defineTool({
    name: "start_search",
    roles: ["player"],
    description:
      "Avvia la ricerca confermata al giocatore. Funziona SOLO se in questo stesso messaggio l'utente ha confermato esplicitamente (pulsante, 'sì', «fai manuale» / «automatica»). Usa la conferma salvata: non servono argomenti.",
    parameters: obj({}),
    schema: z.object({}).strict(),
    async run(t) {
      const recap = t.conv.scope.recap;
      if (!recap) return { status: "recap_required", hint: "mostra prima la conferma con preview_search" };
      if (requireAuth(t, `search:${recap.id}`)) {
        return { status: "authorization_required", hint: "l'utente non ha ancora confermato in questo messaggio: se ha chiesto una modalità, chiama preview_search con mode e attendi la sua conferma" };
      }
      const r = await startSearch(t, recap.id);
      if (r.ok && r.code === "no_availability") return { status: "no_availability", hint: "ricerca chiusa subito senza disponibilità: il sistema ha già risposto, la bozza resta per riprovare" };
      if (r.code === "unknown_profile") return { status: "not_started", reason: r.code, hint: "il profilo scelto è stato eliminato: dillo al giocatore e chiedi se usare la preferenza personale o un altro profilo" };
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
      if (!a) {
        // a search just closed without availability: let the model propose another time with the same structures
        const last = await getRecentNoAvailability(t.user.id);
        if (last) {
          return { active: false, lastSearch: { status: "no_availability", startAt: last.startAt.toISOString(), footballType: last.footballType, structures: last.structures } };
        }
        return { active: false };
      }
      t.widgets.push(...searchWidgets(t, a));
      // avvisi attivi: della struttura, e del campo assegnato (o dei campi candidati finche non c'e)
      const notices = await activeStructureNotices(a.options.map((o) => o.structureId));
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
          starts: slotLabel(o.startAt, o.endAt),
          alternative_to: o.alternativeTo ? o.alternativeTo.toISOString() : null,
          state: o.state,
          outcome: o.outcome,
          closed_reason: o.closedReason,
          unavailable_reason: o.unavailableReason,
          notices: relevantNotices(notices.get(o.structureId), o.fieldId ? [o.fieldId] : o.fieldIds, o).map(noticeBrief),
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
      if (r.code === "no_availability") return { status: "no_availability", message: r.text };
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
    description: "Dettaglio di una prenotazione del giocatore, per codice (es. CC-1042): stato, campo, orario, prezzo, avvisi inviati dalla struttura su questa prenotazione (notes), avvisi attivi della struttura o del campo (structure_notices, da citare così come sono) e, se la struttura ha segnalato un problema o annullato, il motivo (conflict e reasonText, da riferire così com'è). Senza codice usa la prenotazione dell'ultimo avviso della chat o l'unica attiva non ancora iniziata (nessuna: no_upcoming_bookings; più d'una: which_booking).",
    parameters: obj({ booking: str("Codice della prenotazione") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      const r = await resolvePlayerBooking(t, a.booking, { relevant: () => true });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      t.widgets.push(bookingCard(t, b));
      const [cf, notes] = await Promise.all([latestConflictOf(b.id), activeNotesOf(b.id)]);
      // avvisi attivi di struttura e di campo: solo per una prenotazione valida e non finita
      const live = b.status === "BOOKED" && b.endAt.getTime() > t.now.getTime();
      const structureNotices = live ? relevantNotices((await activeStructureNotices([b.structureId])).get(b.structureId), [b.fieldId], b).map(noticeBrief) : [];
      // il motivo del problema o dell'annullamento della struttura, in parole, da riferire al giocatore così com'è
      const reasonText = (cf ? visibleReasonOf({ reason: cf.reasonCode, details: cf.details }) : "") || null;
      return {
        code: b.code,
        status: b.status,
        field: `${b.structureName} ${b.fieldName}`,
        when: slotLabel(b.startAt, b.endAt),
        price: euro(b.priceCents),
        conflict: cf ? { status: cf.status, reason: cf.reasonCode, details: cf.details } : null,
        reasonText,
        notes: notes.map((n) => ({ text: n.text, sent_at: n.createdAt })),
        structure_notices: structureNotices,
      };
    },
  }),

  defineTool({
    name: "request_alternatives",
    roles: ["player"],
    description:
      "SOLO per una prenotazione sospesa dalla struttura (avviso «Problema segnalato dalla struttura» con alternative; non per una prenotazione già annullata, vedi retry_search): cerca alternative con gli stessi vincoli. Usalo solo se il giocatore l'ha chiesto ('Sì, cerca alternative').",
    parameters: obj({ booking: str("Codice della prenotazione con un problema segnalato; omesso: quella dell'ultimo avviso della chat") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      const r = await resolvePlayerBooking(t, a.booking, { relevant: (b) => b.status === "CONFLICT_REPORTED" });
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      return requestAlternatives(t, r.booking.id);
    },
  }),

  defineTool({
    name: "decline_alternatives",
    roles: ["player"],
    description:
      "SOLO per una prenotazione sospesa dalla struttura (avviso con alternative): il giocatore non vuole nessuna alternativa (risponde «no» all'avviso o alle alternative, «annulla»). Annulla la prenotazione con un problema segnalato e propone di riprovare con un altro orario.",
    parameters: obj({ booking: str("Codice della prenotazione con un problema segnalato; omesso: quella dell'ultimo avviso della chat") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      // gate deterministico: si annulla solo se la chat tiene ancora l'avviso o le alternative di quella prenotazione
      const found = await resolvePlayerBooking(t, a.booking, { relevant: (b) => b.status === "CONFLICT_REPORTED" });
      if (found.status === "not_found" || found.status === "no_upcoming_bookings") return { status: found.status };
      if (found.status === "which_booking") return whichBooking(t, found.candidates);
      const b = found.booking;
      if (!hasLiveConflict(t.conv.scope, b.id)) return { status: "refused", message: t.c.text.stale };
      const r = await declineAlt(t, b.id);
      return { status: r.ok ? "cancelled" : "refused", message: r.text };
    },
  }),

  defineTool({
    name: "cancel_booking",
    roles: ["player"],
    description:
      "Il giocatore vuole annullare una sua prenotazione (in qualsiasi momento prima dell'inizio). Mostra la prenotazione e chiede conferma «Annulla la prenotazione» / «No, la tengo»: annulla SOLO dopo la conferma esplicita del giocatore in questo messaggio. Senza booking usa la prenotazione dell'ultimo avviso della chat (meno di 48 ore) o l'unica attiva non ancora iniziata (nessuna: no_upcoming_bookings; più d'una: which_booking, non inventare il codice). La struttura viene avvisata (se la prenotazione era già sospesa dalla struttura, si chiude come un rifiuto delle alternative: nessun avviso alla struttura).",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx)") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      // «sì» a una conferma già mostrata: la prenotazione è quella autorizzata (una sola `cancel:<id>` registrata)
      const confirmed = [...t.authorized].filter((k) => k.startsWith("cancel:"));
      const ref = a.booking ?? (confirmed.length === 1 ? confirmed[0]!.slice("cancel:".length) : undefined);
      const r = await resolvePlayerBooking(t, ref);
      if (r.status === "not_found" || r.status === "no_upcoming_bookings") return { status: r.status };
      if (r.status === "which_booking") return whichBooking(t, r.candidates);
      const b = r.booking;
      if ((b.status !== "BOOKED" && b.status !== "CONFLICT_REPORTED") || b.startAt.getTime() <= Date.now()) {
        return { status: b.status === "CANCELLED" ? "booking_not_active" : "already_started", booking: b.code };
      }
      // gate deterministico: si annulla solo con la conferma registrata (pulsante, «sì» in chat); altrimenti si chiede
      if (requireAuth(t, `cancel:${b.id}`)) {
        t.widgets.push(bookingCard(t, b));
        t.widgets.push({
          type: "actions",
          actions: [
            t.act(t.c.label.cancelBooking, "primary", "p_booking_cancel", { bookingId: b.id }, { yes: true }),
            t.act(t.c.label.keepBooking, "ghost", "p_booking_keep", { bookingId: b.id }, { no: true }),
          ],
        });
        return { status: "confirmation_requested", booking: b.code, resolved_by: r.resolvedBy };
      }
      const done = await cancelOwnBooking(t, b.id);
      return { status: done.ok ? "cancelled" : "refused", message: done.text };
    },
  }),

  defineTool({
    name: "request_move",
    roles: ["player"],
    enabled: () => domainConfig.moveRequests,
    description:
      "Il giocatore vuole spostare la partita di una sua prenotazione ad un altro giorno o a un'altra ora (stessa struttura e stesso campo). Con date e time propone la richiesta e chiede conferma «Invia richiesta»; con proposal_id e conferma esplicita nel messaggio la invia alla struttura. La prenotazione NON cambia finché la struttura non risponde (l'esito arriva come avviso): non dire mai che è spostata. Senza booking usa la prenotazione dell'ultimo avviso della chat (meno di 48 ore) o l'unica attiva non ancora iniziata (nessuna: no_upcoming_bookings; più d'una: which_booking, non inventare il codice). Risposte: confirmation_requested, request_pending (c'è già una richiesta), same_slot, start_in_past, start_not_aligned, booking_not_active.",
    parameters: obj({
      booking: str("Codice della prenotazione (CC-xxxx)"),
      date: str("Nuova data YYYY-MM-DD (risolvi 'venerdi', 'domani' dalla data odierna)"),
      time: str("Nuova ora di inizio HH:MM (24h)"),
      note: str("Messaggio facoltativo per la struttura (max 300 caratteri)"),
      proposal_id: str("Per confermare una proposta già mostrata"),
    }),
    schema: z
      .object({
        booking: z.string().min(3).max(64).optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
        note: z.string().max(300).optional(),
        proposal_id: z.string().optional(),
      })
      .strict(),
    async run(t, a) {
      if (a.proposal_id) {
        if (requireAuth(t, `move:${a.proposal_id}`)) return { status: "authorization_required", hint: "mostra prima la proposta e attendi la conferma" };
        const r = await sendMoveRequest(t, a.proposal_id);
        return { status: r.ok ? "sent" : "refused", message: r.text };
      }
      if (!a.date || !a.time) return { status: "date_time_required", hint: "chiedi a che giorno e a che ora vuole spostare la partita" };
      const found = await resolvePlayerBooking(t, a.booking);
      if (found.status === "not_found" || found.status === "no_upcoming_bookings") return { status: found.status };
      if (found.status === "which_booking") return whichBooking(t, found.candidates);
      const b = found.booking;
      if (b.status !== "BOOKED" || b.startAt.getTime() <= Date.now()) return { status: "booking_not_active", booking: b.code };
      const ymd = parseYMD(a.date);
      const hm = parseHHMM(a.time);
      // niente normalizzazione («31 febbraio», «25:00»): una data o un'ora impossibili si rifiutano
      const daysIn = new Date(Date.UTC(ymd.year, ymd.month, 0)).getUTCDate();
      if (ymd.month < 1 || ymd.month > 12 || ymd.day < 1 || ymd.day > daysIn || hm.hour > 23 || hm.minute > 59) return { status: "invalid_date_time", hint: "chiedi di nuovo giorno e ora" };
      const start = localToUtc(ymd.year, ymd.month, ymd.day, hm.hour, hm.minute);
      if (start.getTime() <= Date.now()) return { status: "start_in_past" };
      if (!isHalfHour(start)) return { status: "start_not_aligned", hint: "le partite iniziano solo all'ora esatta o alla mezz'ora (es. 18:00 o 18:30): chiedi quale orario vicino va bene" };
      if (start.getTime() === b.startAt.getTime()) return { status: "same_slot" };
      const times = await gridTimesOf(db, b.fieldId);
      if (!startInWindow(start, times)) return { status: "outside_hours", hint: `l'orario e' fuori dagli orari di apertura della struttura (dalle ${times.openingTime} alle ${closingLabel(times.closingTime)}): l'inizio deve cadere dentro; chiedi un altro orario` };
      if (await pendingRequestRow(b.id)) return { status: "request_pending", booking: b.code };
      const id = newId();
      t.conv.scope.proposals[id] = { kind: "move", id, bookingId: b.id, startAt: start.toISOString(), ...(a.note?.trim() ? { note: a.note.trim() } : {}), createdAt: new Date().toISOString() };
      const end = new Date(start.getTime() + SLOT_MS);
      t.widgets.push(bookingCard(t, b));
      t.widgets.push({ type: "info", text: `Chiedo alla struttura di spostare la partita (#${b.code}) a ${slotLabel(start, end)}.${a.note?.trim() ? ` Messaggio: «${a.note.trim()}»` : ""}` });
      t.widgets.push({
        type: "actions",
        actions: [
          t.act(t.c.label.sendMoveRequest, "primary", "p_move_send", { proposalId: id, bookingId: b.id }, { yes: true }),
          t.act(t.c.label.cancel, "ghost", "proposal_cancel", { proposalId: id }, { no: true }),
        ],
      });
      return { status: "confirmation_requested", proposal_id: id, booking: b.code, resolved_by: found.resolvedBy };
    },
  }),

  defineTool({
    name: "answer_move_request",
    roles: ["player"],
    enabled: () => domainConfig.moveRequests,
    description:
      "Risponde alla richiesta della STRUTTURA di spostare la partita del giocatore (avviso «Richiesta di spostamento»). answer 'accept' sposta la prenotazione al nuovo orario (e al nuovo campo, con il nuovo prezzo se cambia): mostra la conferma «Accetta lo spostamento» e accetta SOLO dopo la conferma esplicita del giocatore in questo messaggio (un «sì» all'avviso). answer 'decline' rifiuta (reason facoltativo): la prenotazione resta com'è, salvo quando l'avviso dice che il rifiuto annulla la prenotazione: allora il primo decline non rifiuta, mostra la domanda «Se rifiuti, la prenotazione di … viene annullata. Confermi?» (status confirmation_required: ripetila al giocatore) e rifiuta solo dopo il suo sì esplicito, quindi richiamalo con decline. Senza booking usa la prenotazione dell'ultimo avviso della chat o l'unica con una richiesta in attesa (nessuna: no_pending_request; più d'una: which_booking, non inventare il codice). La struttura viene avvisata dell'esito.",
    parameters: obj({ booking: str("Codice della prenotazione (CC-xxxx)"), answer: oneOf(["accept", "decline"], "accept = accetta lo spostamento, decline = rifiuta"), reason: str("Motivo del rifiuto (facoltativo)") }, ["answer"]),
    schema: z.object({ booking: z.string().min(3).max(64).optional(), answer: z.enum(["accept", "decline"]), reason: z.string().max(300).optional() }).strict(),
    async run(t, a) {
      const pending = await pendingMoveRequestsForPlayer(t.user.id);
      if (pending.size === 0) return { status: "no_pending_request" };
      // senza codice: l'ultimo avviso se e' una richiesta ancora in attesa, altrimenti l'unica richiesta in attesa, altrimenti quale
      const fromNotice = !a.booking && t.conv.scope.lastNotice?.kind === "player.move_request" ? t.conv.scope.lastNotice.bookingId : undefined;
      const ref = a.booking ?? (fromNotice && pending.has(fromNotice) ? fromNotice : pending.size === 1 ? [...pending.keys()][0] : undefined);
      if (!ref) {
        const all = await playerBookings(t.user.id);
        return whichBooking(t, all.filter((b) => pending.has(b.id)));
      }
      const r = await resolvePlayerBooking(t, ref, { relevant: () => true });
      if (r.status !== "ok") return { status: r.status === "not_found" ? "not_found" : "no_pending_request" };
      const b = r.booking;
      const req = pending.get(b.id);
      if (!req) return { status: "no_pending_request", booking: b.code };
      if (a.answer === "accept" && requireAuth(t, `moveans:${req.id}:accept`)) {
        const move = forPlayer((await pendingMoveRequestsOf([b.id])).get(b.id) ?? null) ?? undefined;
        const to = move ? slotLabel(new Date(move.toStartAt), new Date(move.toEndAt)) : "";
        const newField = move && move.toFieldId !== b.fieldId ? ` · ${move.toFieldName}` : "";
        const price = move && move.toPriceCents !== b.priceCents ? ` · ${euro(move.toPriceCents)}` : "";
        t.widgets.push({ type: "info", text: `La struttura chiede di spostare la tua partita #${b.code} (${b.fieldName} · ${slotLabel(b.startAt, b.endAt)})${to ? ` a ${to}${newField}${price}` : ""}.` });
        t.widgets.push({
          type: "actions",
          actions: [
            t.act(move?.onDecline === "cancel" ? MOVE_PLAYER_YES_LABEL : t.c.label.acceptMove, "primary", "p_move_answer", { requestId: req.id, bookingId: b.id, answer: "accept" }, { yes: true }),
            t.act(move?.onDecline === "cancel" ? MOVE_PLAYER_NO_CANCEL_LABEL : t.c.label.declineMove, "secondary", "p_move_answer", { requestId: req.id, bookingId: b.id, answer: "decline" }, { no: true }),
          ],
        });
        return { status: "confirmation_requested", booking: b.code, resolved_by: r.resolvedBy, ...(move && move.toPriceCents !== b.priceCents ? { new_price: euro(move.toPriceCents) } : {}) };
      }
      // un rifiuto che annulla la prenotazione (proposta del gestore con `cancel`) si conferma: senza il sì del giocatore chiede (Trello #111)
      if (a.answer === "decline" && requireAuth(t, `movedecline:${req.id}`)) {
        const question = await moveDeclineGuard(t, "p_move_answer", { requestId: req.id, bookingId: b.id, answer: "decline" });
        if (question) {
          return { status: "confirmation_required", booking: b.code, question, hint: "ripeti la domanda al giocatore così com'è: la prenotazione si annulla solo dopo il suo sì" };
        }
      }
      const done = await answerMoveCmd(t, req.id, a.answer, a.reason?.trim() || undefined);
      return { status: done.ok ? "done" : "refused", ...(done.status ? { result: done.status } : {}), message: done.text };
    },
  }),

  defineTool({
    name: "retry_search",
    roles: ["player"],
    description:
      "Dopo che la struttura ha annullato una prenotazione, il giocatore ha risposto sì a «Vuoi che cerchi un altro campo alla stessa ora?»: avvia una NUOVA ricerca per lo stesso orario con le strutture della ricerca d'origine meno quella che ha annullato. Usalo solo dopo quel sì (altrimenti authorization_required): non cambia orario né strutture.",
    parameters: obj({ booking: str("Codice della prenotazione annullata (CC-xxxx)") }),
    schema: z.object({ booking: z.string().min(3).max(64).optional() }).strict(),
    async run(t, a) {
      const confirmed = [...t.authorized].filter((k) => k.startsWith("retry:"));
      const ref = a.booking ?? (confirmed.length === 1 ? confirmed[0]!.slice("retry:".length) : undefined);
      const found = await resolvePlayerBooking(t, ref, { candidates: "retry", relevant: (b) => b.status === "CANCELLED" && b.cancelReason === "structure" });
      if (found.status === "not_found" || found.status === "no_upcoming_bookings") return { status: found.status };
      if (found.status === "which_booking") return whichBooking(t, found.candidates);
      const r = await retrySearch(t, found.booking.id);
      if (r.code === "authorization_required") return { status: "authorization_required", hint: "chiedi «Vuoi che cerchi un altro campo alla stessa ora?» e attendi il sì" };
      return { status: r.ok ? "done" : "refused", message: r.text, ...(r.code ? { code: r.code } : {}) };
    },
  }),

  defineTool({
    name: "accept_alternative",
    roles: ["player"],
    description:
      "Autorizza un'alternativa e sostituisce la prenotazione con un problema segnalato. Richiede il consenso esplicito dato in questo messaggio ('Autorizza questa alternativa' o un 'sì' riferito a quell'alternativa).",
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
