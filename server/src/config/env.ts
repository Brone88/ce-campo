import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { computeBrand, computeFeatures, parseEnv } from "./parse";

/** Radice del package server (…/server), indipendente dalla cwd. */
export const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// In dev si legge server/.env; le variabili già presenti (Docker env_file) hanno la precedenza.
const envFile = resolve(SERVER_ROOT, ".env");
if (existsSync(envFile)) dotenv.config({ path: envFile, quiet: true });

export const env = parseEnv(process.env);
export const brand = computeBrand(env);
export const features = computeFeatures(env);
