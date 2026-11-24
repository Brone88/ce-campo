import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agentForms } from "@cecampo/shared";
import dotenv from "dotenv";
import { computeBrand, computeFeatures, parseEnv } from "./parse";

/** Radice del package server (…/server), indipendente dalla cwd. */
export const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// In dev si legge server/.env; le variabili già presenti (Docker env_file) hanno la precedenza.
const envFile = resolve(SERVER_ROOT, ".env");
if (existsSync(envFile)) dotenv.config({ path: envFile, quiet: true });

export const env = parseEnv(process.env);
/** Marca a runtime: dati di GET /api/config + le forme del nome dell’agente con l’articolo (`alAgent`, `delAgent`, …). */
export const brand = { ...computeBrand(env), ...agentForms(env.AGENT_NAME, env.AGENT_GENDER) };
export const features = computeFeatures(env);
