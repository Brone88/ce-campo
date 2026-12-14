import { isoDate } from "./format";
import type { ReportSessionsParams } from "./api";

const PERIODS = ["today", "7", "30", "range"] as const;
type Period = (typeof PERIODS)[number];

/** Schede delle sessioni (docs/07, Trello #72): il parametro URL `vista` vale come il parametro `pertinenza` dell'API. */
export const TABS = ["pertinenti", "non-pertinenti"] as const;
/** `listino` si raggiunge dal collegamento secondario «Listino prezzi», non dalle schede. */
export const VIEWS = [...TABS, "strutture", "listino"] as const;
export type View = (typeof VIEWS)[number];

export const CHANNELS = ["pwa", "whatsapp", "telegram", "voice"] as const;
export const STATES = ["bloccata", "in-corso", "chiusa"] as const;
export type SessionState = (typeof STATES)[number];

/** Parametri del report letti dall'URL: i filtri vivono nella query string, così i link sono condivisibili. */
export interface ReportFilters {
  dataMode: "real";
  period: Period;
  from: string;
  to: string;
  channel: string;
  state: string;
  view: View;
}

export function readFilters(params: URLSearchParams): ReportFilters {
  const period = params.get("periodo") as Period | null;
  const view = params.get("vista") as View | null;
  const state = params.get("stato") ?? "";
  return {
    dataMode: "real",
    period: period && (PERIODS as readonly string[]).includes(period) ? period : "30",
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    channel: params.get("channel") ?? "",
    state: (STATES as readonly string[]).includes(state) ? state : "",
    view: view && (VIEWS as readonly string[]).includes(view) ? view : "pertinenti",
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

/** Query string dell'API delle sessioni (senza la scheda e il cursore) a partire dai filtri della schermata. */
export function toParams(f: ReportFilters, now = new Date()): ReportSessionsParams {
  return {
    ...periodRange(f, now),
    dataMode: f.dataMode,
    channel: f.channel || undefined,
    stato: f.state || undefined,
  };
}
