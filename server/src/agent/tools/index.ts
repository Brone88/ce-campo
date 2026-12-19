/** Registro degli strumenti: l'esposizione al modello e il dispatcher dipendono entrambi dal ruolo. */
import type { TurnCtx } from "../turn";
import { gestoreTools } from "./gestore";
import { playerTools } from "./player";
import { markToolOutput, stripMarks } from "../untrusted";
import type { ToolDef } from "./types";

export const ALL_TOOLS: ToolDef[] = [...playerTools, ...gestoreTools];

export const toolsForRole = (role: "player" | "gestore"): ToolDef[] => ALL_TOOLS.filter((t) => t.roles.includes(role) && (t.enabled?.() ?? true));

/** Definizioni nel formato Responses API (function tools). */
export function openaiTools(role: "player" | "gestore") {
  return toolsForRole(role).map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    strict: false,
  }));
}

/**
 * Esegue una chiamata del modello. Il ruolo dell'utente decide cosa e consentito, qualunque nome chieda il modello.
 * Gli errori tornano al modello come risultato, mai come eccezione del turno.
 */
export async function callTool(t: TurnCtx, name: string, rawArgs: unknown): Promise<unknown> {
  const tool = toolsForRole(t.user.role).find((x) => x.name === name);
  if (!tool) return { error: "tool_not_allowed", tool: name };
  let args: unknown = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      args = rawArgs.trim() ? JSON.parse(stripMarks(rawArgs)) : {};
    } catch {
      return { error: "invalid_arguments", detail: "json" };
    }
  }
  const parsed = tool.schema.safeParse(args ?? {});
  if (!parsed.success) return { error: "invalid_arguments", issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) };
  try {
    const out = await tool.run(t, parsed.data);
    // al giocatore il testo della struttura arriva come dato; gli strumenti del gestore marcano da sé quello del giocatore
    return t.user.role === "player" ? markToolOutput(out) : out;
  } catch (e) {
    console.error(`[agent] tool ${name} failed:`, (e as Error).message);
    return { error: "tool_failed" };
  }
}
