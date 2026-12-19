/**
 * Contesto di un turno dell'agente: utente autenticato, stato, widget in costruzione e misurazione (docs/07 §4).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { ChatAction, ChatActionVariant, ChatCommand, ChatWidget } from "@cecampo/shared";
import { brand as runtimeBrand } from "../config/env";
import { db, schema } from "../db/client";
import { searchOperationId } from "../domain/metering";
import { ACTIVE_SEARCH } from "../domain/slots";
import {
  completeOperation,
  ensureConversationOperation,
  runInOperation,
  startOperation,
  type OperationContext,
} from "../metering";
import { createResponse } from "../metering/providers/openai";
import { copy, type AgentBrand } from "./copy";
import { newId, type AgentChannel, type Conv } from "./state";

export interface AgentUser {
  id: string;
  role: "player" | "gestore";
  name: string;
  firstName?: string | null;
  /** Strutture del gestore, lette dal DB (mai fidarsi della sessione per i canali testuali). */
  structureIds: string[];
}

export class TurnMeter {
  private ctx?: OperationContext;
  private convOpCreated = false;
  readonly responseIds: string[] = [];
  /** Operazione conversation_free creata/riusata in questo turno (da chiudere se parte una ricerca). */
  private convOp?: OperationContext;

  constructor(
    private readonly user: AgentUser,
    private readonly channel: AgentChannel,
  ) {}

  get current(): OperationContext | undefined {
    return this.ctx;
  }

  private async resolve(): Promise<OperationContext> {
    if (this.ctx) return this.ctx;
    if (this.user.role === "player") {
      const [active] = await db
        .select({ id: schema.searches.id })
        .from(schema.searches)
        .where(and(eq(schema.searches.userId, this.user.id), inArray(schema.searches.status, [...ACTIVE_SEARCH])))
        .limit(1);
      const opId = active ? await searchOperationId(active.id) : undefined;
      if (opId) {
        this.ctx = { operationId: opId, type: "search" };
        return this.ctx;
      }
    }
    this.convOp = await ensureConversationOperation({
      userId: this.user.id,
      actorRole: this.user.role,
      channel: this.channel,
      structureId: this.user.role === "gestore" ? (this.user.structureIds[0] ?? null) : null,
    });
    this.convOpCreated = true;
    this.ctx = this.convOp;
    return this.ctx;
  }

  /** Esegue `fn` nell'operazione corrente del turno (la crea se serve). */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return runInOperation(await this.resolve(), fn);
  }

  /** I comandi di dominio girano nell'operazione del turno se esiste, altrimenti aprono le proprie. */
  domain<T>(fn: () => Promise<T>): Promise<T> {
    return this.ctx ? runInOperation(this.ctx, fn) : fn();
  }

  /** Ogni giro del modello gira nell'operazione corrente e ne traccia l'id di risposta. */
  async model(params: Parameters<typeof createResponse>[0]) {
    const r = await this.run(() => createResponse(params));
    this.responseIds.push(r.id);
    return r;
  }

  /** Una ricerca e partita in questo turno: da qui i consumi sono della `search`. */
  async attachToSearch(searchId: string): Promise<void> {
    const opId = await searchOperationId(searchId);
    if (!opId) return;
    await this.moveTurnUsage(opId);
    // docs/07 §4: la conversazione prosegue come `search`, la precedente si chiude `no_booking`
    // (anche se in questo turno non c'e stato nessun giro del modello, es. clic su «Avvia ricerca disponibilità»)
    const open = await db
      .select({ id: schema.operations.id })
      .from(schema.operations)
      .where(
        and(
          eq(schema.operations.type, "conversation_free"),
          eq(schema.operations.outcome, "open"),
          eq(schema.operations.userId, this.user.id),
        ),
      );
    // docs/07 §11.1: la conversazione che ha preparato la ricerca diventa figlia della `search` (ciclo di prenotazione)
    for (const o of open) {
      if (o.id === opId) continue;
      await completeOperation(o.id, "no_booking", { parentOperationId: opId }).catch(() => undefined);
    }
    this.ctx = { operationId: opId, type: "search" };
  }

  /** Un comando del gestore ha agito su un'entita con una propria operazione. */
  async attachToOperation(opId: string, ctx: OperationContext["type"]): Promise<void> {
    await this.moveTurnUsage(opId);
    this.ctx = { operationId: opId, type: ctx };
  }

  /** `gestore_command` quando il messaggio produce un'azione senza un'operazione propria. */
  async attachToGestoreCommand(): Promise<void> {
    const op = await startOperation({
      type: "gestore_command",
      userId: this.user.id,
      actorRole: "gestore",
      channel: this.channel,
      structureId: this.user.structureIds[0] ?? null,
      parentOperationId: null,
    });
    await this.moveTurnUsage(op.operationId);
    this.ctx = op;
    await completeOperation(op.operationId, "completed").catch(() => undefined);
  }

  private async moveTurnUsage(toOperationId: string): Promise<void> {
    if (this.responseIds.length === 0) return;
    await db
      .update(schema.usageEvents)
      .set({ operationId: toOperationId })
      .where(and(eq(schema.usageEvents.provider, "openai"), inArray(schema.usageEvents.providerRef, this.responseIds)));
  }

  /** Operazione figlia piu recente aperta dal dominio durante il turno (external_event, delegation…). */
  async latestChildOf(type: "external_event" | "delegation"): Promise<string | undefined> {
    const parent = this.ctx?.operationId;
    if (!parent) return undefined;
    const [row] = await db
      .select({ id: schema.operations.id })
      .from(schema.operations)
      .where(and(eq(schema.operations.parentOperationId, parent), eq(schema.operations.type, type)))
      .orderBy(desc(schema.operations.startedAt))
      .limit(1);
    return row?.id;
  }

  get createdConversationOp(): boolean {
    return this.convOpCreated;
  }
}

export async function operationOfCheck(checkId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: schema.operations.id })
    .from(schema.operations)
    .where(and(eq(schema.operations.type, "availability_check"), eq(schema.operations.checkId, checkId)))
    .orderBy(sql`${schema.operations.startedAt} desc`)
    .limit(1);
  return row?.id;
}

export interface TurnCtx {
  user: AgentUser;
  channel: AgentChannel;
  conv: Conv;
  now: Date;
  brand: AgentBrand;
  meter: TurnMeter;
  /** Chiavi sbloccate dalla conferma esplicita dell'utente in QUESTO turno (pulsante o «sì» in chat). */
  authorized: Set<string>;
  /** L'ingresso del turno e' un testo scritto dall'utente (non un tocco, non un suggerimento): vale per la conferma parziale (Trello #103). */
  typed?: boolean;
  /** Il testo scritto dall'utente che ha aperto questo turno col modello (assente per i tocchi): lo legge il cancello di `answer-gate.ts`. */
  userText?: string;
  /** Widget accumulati per il messaggio dell'assistente. */
  widgets: ChatWidget[];
  /** Esiti da raccontare al modello al prossimo turno. */
  notes: string[];
  c: ReturnType<typeof copy>;
  /** Registra un'azione cliccabile (salvata server-side) e ne restituisce il widget-action. */
  act(
    label: string,
    variant: ChatActionVariant,
    command: ChatCommand,
    args?: Record<string, unknown>,
    opts?: { yes?: boolean; no?: boolean; selected?: boolean },
  ): ChatAction;
  textAction(label: string, text: string, variant?: ChatActionVariant): ChatAction;
  navAction(label: string, target: string, variant?: ChatActionVariant): ChatAction;
  searchStarted?: string;
}

export function makeTurn(p: {
  user: AgentUser;
  channel: AgentChannel;
  conv: Conv;
  now?: Date;
  brand?: AgentBrand;
  meter?: TurnMeter;
}): TurnCtx {
  const brand = p.brand ?? runtimeBrand;
  const t: TurnCtx = {
    user: p.user,
    channel: p.channel,
    conv: p.conv,
    now: p.now ?? new Date(),
    brand,
    meter: p.meter ?? new TurnMeter(p.user, p.channel),
    authorized: new Set(),
    widgets: [],
    notes: [],
    c: copy(brand),
    act(label, variant, command, args = {}, opts = {}) {
      const id = newId();
      t.conv.scope.pending[id] = {
        command,
        args,
        createdAt: new Date().toISOString(),
        label,
        ...(opts.yes ? { yes: true } : {}),
        ...(opts.no ? { no: true } : {}),
      };
      return {
        id,
        label,
        variant,
        action: { type: "command", command },
        ...(opts.selected !== undefined ? { selected: opts.selected } : {}),
      };
    },
    textAction(label, text, variant = "secondary") {
      return { id: newId(), label, variant, action: { type: "text", text } };
    },
    navAction(label, target, variant = "secondary") {
      return { id: newId(), label, variant, action: { type: "navigate", target } };
    },
  };
  return t;
}
