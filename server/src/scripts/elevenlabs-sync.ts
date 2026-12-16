/**
 * Sincronizza su ElevenLabs l'agente vocale e tutto quello che gli serve (Trello #98, docs/elevenlabs-agent.md):
 * `corepack pnpm --filter @cecampo/server elevenlabs:sync [--dry-run]`, con le variabili di `.env.tools` e `server/.env.<ambiente>`
 * già nell'ambiente. Idempotente: ogni giro cerca per nome e crea o aggiorna; l'agente, i tool, il segreto e il numero non si
 * modificano a mano nel portale (questo script li sovrascrive). `--dry-run` legge ma non scrive nulla e stampa cosa farebbe
 * (`--print` aggiunge i corpi delle richieste).
 *
 * Una sola fonte per ciascun dato: prompt e impostazioni dell'agente da `docs/elevenlabs-agent.md`, schema e descrizione dei
 * undici tool e nomi delle variabili dinamiche da `docs/telnyx-assistant-tools.md`. Legge `process.env` (non `config/env`):
 * non serve il server configurato per intero.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dryRun = process.argv.includes("--dry-run");
const API = "https://api.elevenlabs.io/v1";
const DOCS = fileURLToPath(new URL("../../../docs/", import.meta.url));

type Obj = Record<string, any>;

/* ───────────────────────── Ambiente ───────────────────────── */

const e = (name: string): string | undefined => process.env[name]?.trim() || undefined;
// le credenziali del trunk in ingresso sono obbligatorie: senza, chiunque conosca l'URI SIP potrebbe far partire l'agente
const missing = ["ELEVENLABS_API_KEY", "TELNYX_TOOLS_SECRET", "TELNYX_INBOUND_NUMBER", "ELEVENLABS_INIT_SECRET", "PUBLIC_BASE_URL", "ELEVENLABS_SIP_USERNAME", "ELEVENLABS_SIP_PASSWORD"].filter((n) => !e(n));
if (missing.length) {
  console.error(`[elevenlabs-sync] variabili mancanti: ${missing.join(", ")}`);
  process.exit(1);
}
const API_KEY = e("ELEVENLABS_API_KEY")!;
const BASE_URL = e("PUBLIC_BASE_URL")!.replace(/\/$/, "");
const ENV_NAME = e("APP_MODE") ?? "staging";
const AGENT_NAME = `ce-campo-${ENV_NAME}`;
const SECRET_NAME = "ce-campo-tools-bearer";
const INIT_SECRET_NAME = "ce-campo-init-bearer";

/** Valori che non devono mai finire nei log (ne' in --print, ne' nel testo di un errore dell'API). */
const SECRET_VALUES = [process.env.ELEVENLABS_API_KEY, process.env.TELNYX_TOOLS_SECRET, process.env.ELEVENLABS_INIT_SECRET, process.env.ELEVENLABS_SIP_PASSWORD].map((v) => v?.trim()).filter((v): v is string => !!v);
const redact = (text: string): string => SECRET_VALUES.reduce((t, s) => t.split(s).join("***"), text);
const WEBHOOK_NAME = "ce-campo-post-call";
const TOOL_NAMES = ["record_structure_response", "report_conflict", "record_external_event", "get_calendar", "find_booking", "answer_move_request", "open_slots", "release_events", "structure_notice", "request_move", "answer_pending_check"] as const;

/* ───────────────────────── Documenti ───────────────────────── */

const readDoc = (file: string) => readFileSync(`${DOCS}${file}`, "utf8").replace(/\r\n/g, "\n");
const elevenDoc = readDoc("elevenlabs-agent.md");
const toolsDoc = readDoc("telnyx-assistant-tools.md");

const block = (doc: string, lang: string, docName: string): string => {
  const m = new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```").exec(doc);
  if (!m) throw new Error(`${docName}: blocco \`\`\`${lang} non trovato`);
  return m[1]!;
};
const PROMPT = block(elevenDoc, "text", "docs/elevenlabs-agent.md");
const SETTINGS = JSON.parse(block(elevenDoc, "json", "docs/elevenlabs-agent.md")) as { llm: string; tts_model: string; voice_id: string; language: string; first_message: string; turn_timeout: number; silence_end_call_timeout: number; max_duration_seconds: number };

/** Variabili dinamiche: i nomi tra apici della prima colonna della tabella «Variabili dinamiche restituite da `/init`». */
function dynamicVariableNames(): string[] {
  const start = toolsDoc.indexOf("## Variabili dinamiche restituite da");
  const end = toolsDoc.indexOf("\n## ", start + 1);
  const names = new Set<string>();
  for (const line of toolsDoc.slice(start, end).split("\n")) {
    if (!line.startsWith("| `")) continue;
    const firstCell = line.split("|")[1] ?? "";
    for (const m of firstCell.matchAll(/`([a-z_]+)`/g)) names.add(m[1]!);
  }
  if (names.size === 0) throw new Error("docs/telnyx-assistant-tools.md: nessuna variabile dinamica trovata nella tabella (formato cambiato?)");
  return [...names];
}

/** Dove `{{variabile}}` nelle descrizioni dei tool non e' confermato: si toglie (l'elenco campi e il nome del servizio sono nel prompt). */
function plain(text: string): string {
  return text
    .replace(/\s*Elenco campi: \{\{fields_list\}\}\./g, "")
    .replace(/da \{\{service_name\}\}/g, "dal servizio")
    .replace(/in \{\{(?:format_)?fields_list\}\}/g, "dell'elenco campi")
    .replace(/\{\{service_name\}\}/g, "il servizio")
    .replace(/\{\{[a-z_]+\}\}/g, "");
}

/** Descrizione dei parametri che nel documento non ne hanno (ElevenLabs la richiede per ogni parametro che decide l'agente). */
const PARAM_FALLBACK: Record<string, string> = {
  availability: "Disponibilità comunicata dal gestore: available, unavailable oppure unknown",
  alternative: "Alternativa proposta dal gestore (altro orario o altro formato)",
  notes: "Note del gestore",
};

/** Schema JSON del documento -> schema dei parametri di ElevenLabs (solo tipo, descrizione ed enum: i limiti vanno nel testo). */
function convertSchema(schema: Obj): Obj {
  const properties: Obj = {};
  /** Un parametro (o l'elemento di un array): ElevenLabs vuole `items` con tipo e descrizione per gli array. */
  const param = (p: Obj, fallbackDescription: string): Obj => {
    let description = plain(String(p.description ?? fallbackDescription));
    if (typeof p.maxLength === "number") description += ` (massimo ${p.maxLength} caratteri)`;
    const items = p.type === "array" && p.items && typeof p.items === "object" ? param(p.items as Obj, description) : undefined;
    return { type: p.type, description, ...(p.enum ? { enum: p.enum } : {}), ...(items ? { items } : {}) };
  };
  for (const [name, p] of Object.entries<Obj>(schema.properties ?? {})) {
    properties[name] = param(p, PARAM_FALLBACK[name] ?? name.replace(/_/g, " "));
  }
  return { type: "object", required: schema.required ?? [], properties };
}

interface ToolDefinition {
  name: string;
  description: string;
  path: string;
  body: Obj;
}

function toolDefinitions(): ToolDefinition[] {
  return TOOL_NAMES.map((name) => {
    const kebab = name.replace(/_/g, "-");
    const heading = new RegExp(`^## Tool \\d+: \`${kebab}\``, "m").exec(toolsDoc);
    if (!heading) throw new Error(`docs/telnyx-assistant-tools.md: sezione del tool ${kebab} non trovata`);
    const rest = toolsDoc.slice(heading.index + 1);
    const section = rest.slice(0, rest.indexOf("\n## ") === -1 ? undefined : rest.indexOf("\n## "));
    const description = /\*\*Descrizione per il portale\*\*.*?: "([^"]+)"/.exec(section)?.[1];
    if (!description) throw new Error(`docs/telnyx-assistant-tools.md: descrizione del tool ${kebab} non trovata`);
    return { name, description: plain(description), path: kebab, body: convertSchema(JSON.parse(block(section, "json", "docs/telnyx-assistant-tools.md"))) };
  });
}

/* ───────────────────────── API ───────────────────────── */

async function api(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "xi-api-key": API_KEY, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(redact(`ElevenLabs ${method} ${path} ${res.status}: ${text.slice(0, 600)}`));
  return text ? JSON.parse(text) : {};
}

/** Scrittura: con `--dry-run` non parte e ritorna `{}` (con `--print` stampa il corpo che avrebbe mandato, con i segreti mascherati). */
async function write(method: "POST" | "PATCH", path: string, body: unknown): Promise<any> {
  if (dryRun) {
    if (process.argv.includes("--print")) console.log(redact(`  ${method} ${path}
${JSON.stringify(body, null, 2)}`));
    return {};
  }
  return api(method, path, body);
}

const log = (action: "create" | "update" | "keep", what: string, extra = "") => console.log(`[elevenlabs-sync] ${dryRun ? "(dry-run) " : ""}${action.padEnd(6)} ${what}${extra ? ` ${extra}` : ""}`);
const NEW = "<nuovo: lo crea l'esecuzione vera>";

/* ───────────────────────── Risorse ───────────────────────── */

const ids: Record<string, string> = {};

/** Segreto del workspace con valore «Bearer <token>»: un header usa un segreto solo per intero, il prefisso sta nel valore. */
async function syncSecret(name: string, token: string): Promise<string> {
  const { secrets = [] } = await api("GET", "/convai/secrets");
  const found = secrets.find((s: Obj) => s.name === name);
  const value = `Bearer ${token}`;
  if (found) {
    log("update", `segreto ${name}`);
    await write("PATCH", `/convai/secrets/${found.secret_id}`, { type: "update", name, value });
    return found.secret_id;
  }
  log("create", `segreto ${name}`);
  const created = await write("POST", "/convai/secrets", { type: "new", name, value });
  return created.secret_id ?? NEW;
}

async function syncTools(secretId: string): Promise<string[]> {
  const out: string[] = [];
  const existing: Obj[] = [];
  let cursor: string | undefined;
  do {
    const page = await api("GET", `/convai/tools?page_size=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    existing.push(...(page.tools ?? []));
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  for (const t of toolDefinitions()) {
    const url = `${BASE_URL}/webhooks/telnyx/assistant/tools/${t.path}`;
    const tool_config = {
      type: "webhook",
      name: t.name,
      description: t.description,
      response_timeout_secs: 20,
      dynamic_variables: { dynamic_variable_placeholders: { call_token: "" } },
      api_schema: {
        url,
        method: "POST",
        request_headers: { Authorization: { secret_id: secretId }, "x-call-token": { variable_name: "call_token" } },
        request_body_schema: t.body,
      },
    };
    const found = existing.find((x) => x.tool_config?.name === t.name);
    if (found) {
      const oldUrl = found.tool_config?.api_schema?.url;
      if (oldUrl && oldUrl !== url) console.warn(`[elevenlabs-sync] ATTENZIONE: il tool ${t.name} puntava a ${oldUrl}: i tool sono del workspace, un solo ambiente per workspace`);
      log("update", `tool ${t.name}`);
      await write("PATCH", `/convai/tools/${found.id}`, { tool_config });
      ids[`tool ${t.name}`] = found.id;
      out.push(found.id);
    } else {
      log("create", `tool ${t.name}`);
      const created = await write("POST", "/convai/tools", { tool_config });
      ids[`tool ${t.name}`] = created.id ?? NEW;
      out.push(created.id ?? NEW);
    }
  }
  return out;
}

/** Webhook del workspace per il post-chiamata. Ritorna l'id; il segreto di firma si stampa solo se lo crea ora. */
async function syncPostCallWebhook(): Promise<string> {
  const url = `${BASE_URL}/webhooks/elevenlabs/post-call`;
  const { webhooks = [] } = await api("GET", "/workspace/webhooks");
  const found = webhooks.find((w: Obj) => w.name === WEBHOOK_NAME);
  if (found) {
    if (found.webhook_url !== url) console.warn(`[elevenlabs-sync] ATTENZIONE: il webhook ${WEBHOOK_NAME} punta a ${found.webhook_url}, non a ${url}: l'URL non si cambia via API, va cancellato nel portale e ricreato rieseguendo lo script`);
    log("keep", `webhook ${WEBHOOK_NAME}`, `(${found.webhook_id}; il segreto di firma non si legge più: è quello stampato alla creazione)`);
    return found.webhook_id;
  }
  log("create", `webhook ${WEBHOOK_NAME}`, url);
  const created = await write("POST", "/workspace/webhooks", { settings: { auth_type: "hmac", name: WEBHOOK_NAME, webhook_url: url } });
  if (created.webhook_secret) console.log(`\n[elevenlabs-sync] SEGRETO DI FIRMA del webhook post-chiamata (mettilo in ELEVENLABS_WEBHOOK_SECRET, non si legge più): ${created.webhook_secret}\n`);
  return created.webhook_id ?? NEW;
}

async function syncAgent(toolIds: string[], webhookId: string, initSecretId: string): Promise<string> {
  const placeholders = Object.fromEntries(dynamicVariableNames().map((n) => [n, ""]));
  const body = {
    name: AGENT_NAME,
    conversation_config: {
      agent: {
        first_message: SETTINGS.first_message,
        language: SETTINGS.language,
        dynamic_variables: { dynamic_variable_placeholders: placeholders },
        prompt: {
          prompt: PROMPT,
          llm: SETTINGS.llm,
          tool_ids: toolIds,
          built_in_tools: { end_call: { name: "end_call", params: { system_tool_type: "end_call" } } },
        },
      },
      tts: { model_id: SETTINGS.tts_model, voice_id: SETTINGS.voice_id },
      turn: { turn_timeout: SETTINGS.turn_timeout, silence_end_call_timeout: SETTINGS.silence_end_call_timeout },
      conversation: { max_duration_seconds: SETTINGS.max_duration_seconds },
    },
    platform_settings: {
      overrides: { enable_conversation_initiation_client_data_from_webhook: true },
      workspace_overrides: {
        conversation_initiation_client_data_webhook: {
          url: `${BASE_URL}/webhooks/elevenlabs/init`,
          request_headers: { Authorization: { secret_id: initSecretId } },
        },
        webhooks: { post_call_webhook_id: webhookId, events: ["transcript", "call_initiation_failure"] },
      },
    },
  };
  const { agents = [] } = await api("GET", `/convai/agents?page_size=100&search=${encodeURIComponent(AGENT_NAME)}`);
  const found = agents.find((a: Obj) => a.name === AGENT_NAME);
  if (found) {
    log("update", `agente ${AGENT_NAME}`);
    await write("PATCH", `/convai/agents/${found.agent_id}`, body);
    return found.agent_id;
  }
  log("create", `agente ${AGENT_NAME}`);
  const created = await write("POST", "/convai/agents/create", body);
  return created.agent_id ?? NEW;
}

/** Numero importato come trunk SIP e assegnato all'agente. L'uscita non serve (le chiamate in uscita restano su Telnyx). */
async function syncPhoneNumber(agentId: string): Promise<string> {
  const number = e("TELNYX_INBOUND_NUMBER")!;
  const digits = (v: string) => v.replace(/\D/g, "");
  const inbound = { inbound_trunk_config: { credentials: { username: e("ELEVENLABS_SIP_USERNAME")!, password: e("ELEVENLABS_SIP_PASSWORD")! } } };
  const list = await api("GET", "/convai/phone-numbers");
  const found = (Array.isArray(list) ? list : []).find((p: Obj) => digits(String(p.phone_number)) === digits(number));
  if (found) {
    log("update", `numero ${number}`, `-> agente ${agentId}`);
    await write("PATCH", `/convai/phone-numbers/${found.phone_number_id}`, { agent_id: agentId, ...inbound });
    return found.phone_number_id;
  }
  log("create", `numero ${number}`, `(trunk SIP, agente ${agentId})`);
  const created = await write("POST", "/convai/phone-numbers", { provider: "sip_trunk", phone_number: number, label: AGENT_NAME, agent_id: agentId, supports_outbound: false, ...inbound });
  return created.phone_number_id ?? NEW;
}

/* ───────────────────────── Esecuzione ───────────────────────── */

const secretId = await syncSecret(SECRET_NAME, e("TELNYX_TOOLS_SECRET")!);
const initSecretId = await syncSecret(INIT_SECRET_NAME, e("ELEVENLABS_INIT_SECRET")!);
const toolIds = await syncTools(secretId);
const webhookId = await syncPostCallWebhook();
const agentId = await syncAgent(toolIds, webhookId, initSecretId);
const phoneNumberId = await syncPhoneNumber(agentId);

const number = e("TELNYX_INBOUND_NUMBER")!;
console.log(`\n[elevenlabs-sync] ${dryRun ? "(dry-run, niente scritto) " : ""}id da riportare in server/.env.${ENV_NAME}:`);
console.log(`ELEVENLABS_AGENT_ID=${agentId}`);
console.log(`ELEVENLABS_SIP_URI=sip:${number}@sip.rtc.elevenlabs.io:5060;transport=tcp`);
console.log(`# segreto workspace ${secretId}, webhook post-chiamata ${webhookId}, numero ${phoneNumberId}`);
for (const [k, v] of Object.entries(ids)) console.log(`# ${k}: ${v}`);
