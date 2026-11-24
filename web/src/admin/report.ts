import { isoDate } from "./format";
import type { ReportParams } from "./api";

export const PERIODS = ["today", "7", "30", "range"] as const;
export type Period = (typeof PERIODS)[number];
export const UNATTRIBUTED = "unattributed";

export const VIEWS = ["summary", "cycles", "usecases", "ops", "unattributed", "quality", "price"] as const;
/** Viste del ciclo di prenotazione (docs/07 §11.4): filtrano solo per dati, periodo e canale. */
export const CYCLE_VIEWS: readonly View[] = ["cycles", "usecases"];
export type View = (typeof VIEWS)[number];

export const OP_TYPES = ["search", "availability_check", "booking_commit", "booking_notice", "conflict", "delegation", "external_event", "gestore_command", "conversation_free", "linking", "verification", "session_review"] as const;
export const OP_OUTCOMES = ["open", "completed", "not_completed", "no_booking"] as const;
export const CHANNELS = ["pwa", "whatsapp", "telegram", "voice", "email", "system"] as const;
/** Gruppi di tipi di operazione del riepilogo (docs/07 §7, schermata 1). */
export const GROUPS = ["prenotazione", "gestore", "non_legate", "account"] as const;

/** Parametri del report letti dall'URL: i filtri vivono nella query string, così i link sono condivisibili. */
export interface ReportFilters {
  dataMode: "real";
  period: Period;
  from: string;
  to: string;
  structureId: string;
  channel: string;
  markup: string;
  type: string;
  outcome: string;
  /** Esito del ciclo (vista «Per prenotazione» e CSV per ciclo): parametro URL `esito`. */
  cycleOutcome: string;
  view: View;
}

export function readFilters(params: URLSearchParams): ReportFilters {
  const period = params.get("periodo") as Period | null;
  const view = params.get("vista") as View | null;
  return {
    dataMode: "real",
    period: period && (PERIODS as readonly string[]).includes(period) ? period : "30",
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    structureId: params.get("structureId") ?? "",
    channel: params.get("channel") ?? "",
    markup: params.get("markup") ?? "",
    type: params.get("type") ?? "",
    outcome: params.get("outcome") ?? "",
    cycleOutcome: params.get("esito") ?? "",
    view: view && (VIEWS as readonly string[]).includes(view) ? view : "summary",
  };
}

/** Intervallo `from`/`to` (YYYY-MM-DD) del periodo scelto. */
export function periodRange(f: Pick<ReportFilters, "period" | "from" | "to">, now = new Date()): { from?: string; to?: string } {
  if (f.period === "range") return { from: f.from || undefined, to: f.to || undefined };
  const days = f.period === "today" ? 0 : Number(f.period) - 1;
  const start = new Date(now);
  start.setDate(start.getDate() - days);
  return { from: isoDate(start), to: isoDate(now) };
}

/** Query string dell'API del report a partire dai filtri della schermata. */
export function toParams(f: ReportFilters, now = new Date()): ReportParams {
  const unattributed = f.structureId === UNATTRIBUTED;
  const markup = f.markup.trim() === "" ? undefined : Number(f.markup.replace(",", "."));
  return {
    ...periodRange(f, now),
    dataMode: f.dataMode,
    structureId: unattributed ? undefined : f.structureId || undefined,
    unattributed: unattributed || undefined,
    channel: f.channel || undefined,
    markup: markup !== undefined && Number.isFinite(markup) && markup >= 0 ? markup : undefined,
    type: f.type || undefined,
    outcome: f.outcome || undefined,
  };
}

/** Parametri delle viste per ciclo: solo dati, periodo, canale ed esito del ciclo. */
export function cycleParams(f: ReportFilters, now = new Date()): ReportParams {
  const { from, to, dataMode, channel } = toParams(f, now);
  return { from, to, dataMode, channel, outcome: f.cycleOutcome || undefined };
}
