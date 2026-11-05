import { eq, inArray, sql } from "drizzle-orm";
import { db, pool, schema } from "../db/client";
import { handleTurn } from "./orchestrator";

const userId = process.argv[2]!;
const text = process.argv[3]!;
const t0 = new Date();
const r = await handleTurn({ userId, role: "player", channel: "pwa", externalKey: userId, input: { text } });
const a = r.messages.find((m) => m.role === "assistant")!;
console.log("ASSISTANT TEXT:", JSON.stringify(a.text));
console.log("WIDGET TYPES:", a.widgets.map((w) => w.type).join(", "));
for (const w of a.widgets) {
  if (w.type === "recap") {
    console.log("RECAP:", JSON.stringify({ title: w.title, subtitle: w.subtitle, mode: w.mode.value, question: w.mode.question, rows: w.rows, info: w.infoNote, actions: w.actions.map((x) => x.label), modeOptions: w.mode.options.map((x) => x.label) }, null, 1));
  } else console.log("WIDGET:", JSON.stringify(w).slice(0, 600));
}
console.log("PLAIN TEXT (telegram/whatsapp):\n" + r.plainText);
const ev = await db
  .select({ op: schema.usageEvents.operationId, metric: schema.usageEvents.metric, q: schema.usageEvents.quantity, model: schema.usageEvents.model, ref: schema.usageEvents.providerRef })
  .from(schema.usageEvents)
  .where(sql`${schema.usageEvents.occurredAt} >= ${t0} and ${schema.usageEvents.provider} = 'openai'`);
console.log("USAGE EVENTS:", ev.map((e) => `${e.metric}=${e.q} (${e.model ?? "-"}) op=${e.op.slice(0, 8)} ref=${(e.ref ?? "").slice(0, 14)}`).join("\n  "));
const ops = await db.select().from(schema.operations).where(inArray(schema.operations.id, [...new Set(ev.map((e) => e.op))]));
console.log("OPERATIONS:", ops.map((o) => `${o.id.slice(0, 8)} ${o.type} ${o.outcome} role=${o.actorRole} ch=${o.channel}`).join(" | "));
const active = await db.select({ id: schema.searches.id }).from(schema.searches).where(eq(schema.searches.userId, userId));
console.log("SEARCHES FOR USER:", active.length);
await pool.end();
