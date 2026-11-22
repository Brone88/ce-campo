import type { z } from "zod";
import type { TurnCtx } from "../turn";

export type JsonSchema = Record<string, unknown>;

export interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  /** Ruoli a cui lo strumento e esposto E che il dispatcher accetta (non ci si fida del modello). */
  roles: Array<"player" | "gestore">;
  description: string;
  parameters: JsonSchema;
  schema: S;
  run(t: TurnCtx, args: z.infer<S>): Promise<unknown>;
  /** Funzione nascosta dietro un flag: se ritorna false lo strumento non e' esposto al modello e il dispatcher lo rifiuta. */
  enabled?: () => boolean;
}

/** Schema JSON di un oggetto, a mano: strict:false per non litigare con i vincoli. */
export function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

export const str = (description: string): JsonSchema => ({ type: "string", description });
export const num = (description: string): JsonSchema => ({ type: "number", description });
export const bool = (description: string): JsonSchema => ({ type: "boolean", description });
export const oneOf = (values: string[], description: string): JsonSchema => ({ type: "string", enum: values, description });

export function defineTool<S extends z.ZodTypeAny>(def: ToolDef<S>): ToolDef {
  return def as unknown as ToolDef;
}
