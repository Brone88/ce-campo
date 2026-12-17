/**
 * Chat dell'agente (task 4): widget tipizzati, messaggi e corpo delle richieste.
 * Additivo: nessuno schema esistente cambia. I testi dei widget sono gia risolti lato server
 * ({agentName}/{serviceName} interpolati), il client li mostra senza ulteriore sostituzione.
 */
import { z } from "zod";
import { FootballTypeSchema } from "./schemas";

export const CHAT_ACTION_VARIANTS = ["primary", "secondary", "ghost", "danger"] as const;
export type ChatActionVariant = (typeof CHAT_ACTION_VARIANTS)[number];

/** Comandi di dominio che il server esegue senza passare dal modello. */
export const CHAT_COMMANDS = [
  "authorize_search",
  "set_search_mode",
  "save_search_default",
  "edit_search",
  "show_options",
  "option_accept",
  "option_decline",
  "search_stop",
  "search_keep",
  "review_search",
  "alt_request",
  "alt_accept",
  "alt_keep",
  "alt_decline",
  "alternatives_set",
  "check_answer",
  "check_field",
  "check_busy_confirm",
  "check_no_confirm",
  "external_confirm",
  "external_change_duration",
  "external_release",
  "external_other",
  "closure_reopen",
  "closure_confirm",
  "delegation_confirm",
  "delegation_cancel",
  "delegation_revoke_confirm",
  "conflict_report",
  "g_note_send",
  "p_booking_cancel",
  "p_booking_keep",
  "p_move_send",
  "p_move_answer",
  "g_move_send",
  "g_move_answer",
  "retry_search",
  "retry_skip",
  "proposal_cancel",
] as const;
export type ChatCommand = (typeof CHAT_COMMANDS)[number];

/**
 * Cosa succede al click:
 * - command: il server esegue il comando (il client rimanda solo l'`id` dell'azione);
 * - text: il client invia `text` come messaggio dell'utente (suggerimenti);
 * - navigate: solo navigazione client (`target`);
 * - client: azione puramente di interfaccia (es. «Registra di nuovo»).
 */
export const ChatActionPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("command"), command: z.enum(CHAT_COMMANDS) }),
  z.object({ type: z.literal("text"), text: z.string().min(1) }),
  z.object({ type: z.literal("navigate"), target: z.string().min(1) }),
  z.object({ type: z.literal("client"), op: z.string().min(1) }),
]);
export type ChatActionPayload = z.infer<typeof ChatActionPayloadSchema>;

export const ChatActionSchema = z.object({
  /** Identificativo opaco generato dal server: e l'unico dato che il client rimanda. */
  id: z.string().min(1),
  label: z.string().min(1),
  variant: z.enum(CHAT_ACTION_VARIANTS),
  action: ChatActionPayloadSchema,
  /** Per i controlli a scelta singola («Automatica» / «Scelta manuale»). */
  selected: z.boolean().optional(),
  disabled: z.boolean().optional(),
});
export type ChatAction = z.infer<typeof ChatActionSchema>;

export const CHAT_RESULT_STATES = ["pending", "available", "booked", "unavailable", "lost", "external", "conflict", "declined"] as const;
export type ChatResultState = (typeof CHAT_RESULT_STATES)[number];

const RefsSchema = z
  .object({
    searchId: z.string().uuid().optional(),
    optionId: z.string().uuid().optional(),
    bookingId: z.string().uuid().optional(),
    checkId: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    fieldId: z.string().uuid().optional(),
    structureId: z.string().uuid().optional(),
    /** Scheda «Completa il tuo accesso»: l'app la nasconde appena il giocatore può prenotare. */
    access: z.literal(true).optional(),
  })
  .strict();

export const ChatRowSchema = z.object({
  indicator: z.string().optional(),
  title: z.string(),
  subtitle: z.string().optional(),
  /** Visual del campo (foto del preferito o segnaposto del formato): facoltativo, i widget salvati prima non ce l'hanno. */
  visual: z.object({ footballType: FootballTypeSchema, photoUrl: z.string().nullable().optional() }).optional(),
});
export type ChatRow = z.infer<typeof ChatRowSchema>;

export const ActionsWidgetSchema = z.object({
  type: z.literal("actions"),
  actions: z.array(ChatActionSchema).min(1),
  /** Pulsanti della scheda «Completa il tuo accesso» (vedi `refs.access`). */
  access: z.literal(true).optional(),
});

export const ResultCardWidgetSchema = z.object({
  type: z.literal("result_card"),
  state: z.enum(CHAT_RESULT_STATES),
  title: z.string(),
  subtitle: z.string().optional(),
  details: z.array(z.string()).optional(),
  /** Proposta a un altro orario da quello chiesto: riga sotto data e ora («Orario proposto dalla struttura: avevi chiesto le 17:00»). */
  alternative: z.string().optional(),
  priceCents: z.number().int().nonnegative().optional(),
  /** Etichetta di stato al posto di quella dello stato (es. «Annullata»). */
  statusLabel: z.string().optional(),
  /** Motivo («Motivo: …») sotto la scheda. Opzionale: i widget salvati prima non lo hanno. */
  note: z.string().optional(),
  /** Domanda sotto la scheda, in grassetto; resta anche dopo che i pulsanti sono ritirati. */
  question: z.string().optional(),
  refs: RefsSchema.optional(),
  /** Fine della partita (ISO) sulle schede di prenotazione: dopo, la scheda non mostra piu gli avvisi attivi. */
  endsAt: z.string().optional(),
  /** Inizio della partita (ISO) sulle schede di prenotazione: serve a filtrare gli avvisi con periodo sui canali di testo. */
  startsAt: z.string().optional(),
  /** Visual del campo (placeholder per formato o foto). Opzionale: i widget salvati prima non lo hanno. */
  visual: z.object({ footballType: FootballTypeSchema, photoUrl: z.string().nullable().optional() }).optional(),
  actions: z.array(ChatActionSchema).optional(),
  /** Come i canali di testo chiamano questa scheda quando ce ne sono piu d'una («Olimpia · Campo 2»): la risposta scritta la sceglie per nome. Non si mostra nell'app. */
  hint: z.string().optional(),
  /** Aspetto della scheda al posto di quello dello stato: «proposal» = scheda base, «closed» = riempimento grigio dell'esito di una chiusura. */
  look: z.enum(["proposal", "closed"]).optional(),
  /** Righe del corpo, una per riga (al posto dei dettagli uniti da «·» quando l'app le conosce). */
  lines: z.array(z.string()).optional(),
  /** Conseguenze della conferma (prenotazioni da annullare), in un blocco dentro la scheda. */
  impact: z.object({ title: z.string(), rows: z.array(z.string()).optional(), foot: z.string().optional() }).optional(),
  /** Campo di testo nella scheda (motivo facoltativo): il testo scritto viaggia come `input.note` con il tocco del pulsante. */
  noteInput: z.object({ label: z.string(), placeholder: z.string().optional(), maxLength: z.number().int().positive(), value: z.string().optional() }).optional(),
});

export const RecapWidgetSchema = z.object({
  type: z.literal("recap"),
  title: z.string(),
  /** «Venerdi 30 ottobre · 21:00–22:30 · Calcetto 5 · 90 minuti» */
  subtitle: z.string(),
  recapId: z.string().min(1),
  mode: z.object({
    question: z.string(),
    value: z.enum(["auto", "manual"]),
    editable: z.boolean(),
    options: z.array(ChatActionSchema),
    description: z.string(),
    scopeNote: z.string(),
  }),
  rows: z.array(ChatRowSchema),
  infoNote: z.string().optional(),
  actions: z.array(ChatActionSchema),
});

/** Una struttura della lista per singola ricerca: scheda con casella (condivisa da selettore e conferma). */
export const StructureItemSchema = z.object({
  structureId: z.string().uuid(),
  title: z.string(),
  subtitle: z.string().optional(),
  visual: z.object({ footballType: FootballTypeSchema, photoUrl: z.string().nullable().optional() }).optional(),
  checked: z.boolean(),
  /** Campi candidati della struttura per questa ricerca: servono a scegliere gli avvisi di campo pertinenti. */
  fieldIds: z.array(z.string().uuid()).optional(),
  /** Etichetta già scritta dal server per una struttura non scegliibile («Chiuso», «Chiuso · Ferie», «Non disponibile»). */
  status: z.string().optional(),
});
export type StructureItem = z.infer<typeof StructureItemSchema>;

/** Step (a) della ricerca: le strutture proposte come alternative (casella per includerle, ordine modificabile). */
export const ChatSlotSchema = z.object({ startAt: z.string(), endAt: z.string() });
export const StructurePickerWidgetSchema = z.object({
  type: z.literal("structure_picker"),
  /** Orario cercato: serve a mostrare solo gli avvisi con periodo che lo toccano (Trello #145). */
  slot: ChatSlotSchema.optional(),
  title: z.string(),
  items: z.array(
    StructureItemSchema.extend({
      /** Non si può togliere (la struttura nominata dal giocatore). */
      locked: z.boolean().optional(),
    }),
  ),
  action: ChatActionSchema,
  /** L'azione non è più disponibile: il selettore resta in sola lettura, senza pulsante. Le app vecchie ignorano il campo. */
  spent: z.literal(true).optional(),
});

/**
 * Step (b): modalità e conferma. `statement` è per i canali testuali (la PWA non lo mostra).
 * Con `items` (PWA) la lista è modificabile: casella e ordine per questa ricerca, `labels` dà il sottotitolo
 * «prima preferenza» / «alternativa» in base alla posizione tra le spuntate. I messaggi salvati prima hanno solo `rows`.
 */
export const SearchConfirmWidgetSchema = z.object({
  type: z.literal("search_confirm"),
  recapId: z.string().min(1),
  /** Orario cercato: serve a mostrare solo gli avvisi con periodo che lo toccano (Trello #145). */
  slot: ChatSlotSchema.optional(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  rows: z.array(ChatRowSchema),
  items: z.array(StructureItemSchema).optional(),
  labels: z.object({ first: z.string(), other: z.string(), excluded: z.string().optional() }).optional(),
  /** Spiegazione della lista (nell'app, il corpo di un suggerimento accanto al titolo). */
  hint: z.string().optional(),
  /** false = lista in sola lettura (assente = modificabile). */
  editable: z.boolean().optional(),
  checkbox: z.object({ label: z.string(), checked: z.boolean(), editable: z.boolean() }),
  statement: z.string(),
  action: ChatActionSchema,
  /** L'azione non è più disponibile: la scheda resta in sola lettura, senza pulsante. Le app vecchie ignorano il campo. */
  spent: z.literal(true).optional(),
});

export const RowsWidgetSchema = z.object({ type: z.literal("rows"), title: z.string().optional(), rows: z.array(ChatRowSchema) });

export const FieldsWidgetSchema = z.object({
  type: z.literal("fields"),
  items: z.array(z.object({ label: z.string(), value: z.string() })),
});

export const InfoWidgetSchema = z.object({
  type: z.literal("info"),
  text: z.string(),
  /** La scheda che segue porta già questo testo in `impact`: l'app non lo mostra due volte. */
  inCard: z.literal(true).optional(),
});

/** UC02 «Campo / Trascrizione» con «Usa questa richiesta» / «Registra di nuovo». */
export const TranscriptWidgetSchema = z.object({
  type: z.literal("transcript"),
  label: z.string(),
  text: z.string(),
  actions: z.array(ChatActionSchema),
});

/** UC15 «Campo / Intervallo occupato» + motivi + «Registra indisponibilita». */
export const IntervalPickerWidgetSchema = z.object({
  type: z.literal("interval_picker"),
  title: z.string(),
  subtitle: z.string(),
  checkId: z.string().uuid(),
  from: z.string().datetime(),
  to: z.string().datetime(),
  reasons: z.array(z.object({ value: z.enum(["external", "other", "maintenance", "closure"]), label: z.string(), selected: z.boolean() })),
  actions: z.array(ChatActionSchema),
});

/** UC17 «Problema segnalato»: cronologia. */
export const TimelineWidgetSchema = z.object({
  type: z.literal("timeline"),
  title: z.string().optional(),
  items: z.array(z.object({ time: z.string(), title: z.string(), subtitle: z.string().optional() })),
});

export const ChatWidgetSchema = z.discriminatedUnion("type", [
  ActionsWidgetSchema,
  ResultCardWidgetSchema,
  RecapWidgetSchema,
  StructurePickerWidgetSchema,
  SearchConfirmWidgetSchema,
  RowsWidgetSchema,
  FieldsWidgetSchema,
  InfoWidgetSchema,
  TranscriptWidgetSchema,
  IntervalPickerWidgetSchema,
  TimelineWidgetSchema,
]);
export type ChatWidget = z.infer<typeof ChatWidgetSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["user", "assistant", "system"]),
  text: z.string().nullable(),
  widgets: z.array(ChatWidgetSchema),
  createdAt: z.string().datetime(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/** Input accettato insieme a un'azione (UC15: intervallo e motivo scelti nel widget). */
export const ChatActionInputSchema = z
  .object({
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    reason: z.enum(["external", "other", "maintenance", "closure"]).optional(),
    /** `search_confirm`: casella «Prenotazione automatica». */
    automatic: z.boolean().optional(),
    /** `structure_picker`: le strutture spuntate, nell'ordine mostrato. */
    structureIds: z.array(z.string().uuid()).optional(),
    /** `closure_confirm`: il motivo scritto nella scheda (vuoto = nessun motivo). */
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export type ChatActionInput = z.infer<typeof ChatActionInputSchema>;

/** POST /api/chat/messages */
export const ChatPostBodySchema = z.union([
  z.object({ text: z.string().trim().min(1).max(4000) }).strict(),
  z
    .object({
      type: z.literal("action"),
      actionId: z.string().min(1),
      /** Ignorato dal server (usa quello salvato): resta per compatibilita con il client. */
      payload: z.unknown().optional(),
      input: ChatActionInputSchema.optional(),
    })
    .strict(),
]);
export type ChatPostBody = z.infer<typeof ChatPostBodySchema>;

/** Risposta di POST /api/chat/messages. */
export const ChatPostResponseSchema = z.object({ messages: z.array(ChatMessageSchema) });
export type ChatPostResponse = z.infer<typeof ChatPostResponseSchema>;

export const ChatHistoryResponseSchema = z.object({
  messages: z.array(ChatMessageSchema),
  /** Passare a `before` per la pagina precedente; null = inizio della cronologia. */
  nextBefore: z.string().datetime().nullable(),
});
export type ChatHistoryResponse = z.infer<typeof ChatHistoryResponseSchema>;

/** Risposta di GET /api/chat/draft: i campi della bozza che il modulo sa usare (data e ora locali). Vuota = niente bozza. */
export const ChatDraftSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  footballType: z.number().int().optional(),
  environment: z.enum(["indoor", "outdoor"]).optional(),
  maxPriceCents: z.number().int().optional(),
  radiusKm: z.number().optional(),
  mode: z.enum(["auto", "manual"]).optional(),
});
export type ChatDraft = z.infer<typeof ChatDraftSchema>;

/** Risposta di POST /api/chat/transcribe. */
export const ChatTranscribeResponseSchema = z.object({ transcript: TranscriptWidgetSchema });
export type ChatTranscribeResponse = z.infer<typeof ChatTranscribeResponseSchema>;
