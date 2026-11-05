import { core, corePending } from "./core";
import { generated, generatedPending } from "./generated";
import { app, appPending } from "./app";
import { adminCopy, adminPending } from "./admin";

/** Catalogo italiano completo: `core` (componenti condivisi) + `generated` (docs/figma/copy.json). */
export const it = { ...generated, ...core, ...app, ...adminCopy } as const;
export type CopyKey = keyof typeof it;

/** Chiavi il cui testo è completato a mano e va riletto sul Figma (TODO(copy:<id>)). */
export const pendingCopy: readonly CopyKey[] = [...generatedPending, ...corePending, ...appPending, ...adminPending];

export type CopyVars = Record<string, string | number>;

export function interpolate(template: string, vars: CopyVars = {}): string {
  return template.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = vars[name];
    return v === undefined ? m : String(v);
  });
}

/** Traduce una chiave; `vars` sostituisce i segnaposto `{agentName}`, `{serviceName}`, … */
export function t(key: CopyKey, vars?: CopyVars): string {
  return interpolate(it[key], vars);
}
