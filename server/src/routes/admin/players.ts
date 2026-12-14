/** /admin/api/players — elenco dei giocatori e piano (Trello #115). */
import { Router } from "express";
import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { AdminPlayerPlanUpdateSchema, type AdminPlayerRow } from "@cecampo/shared";
import { db, schema } from "../../db/client";
import { playerTrialEnd, setPlayerPlan } from "../../domain/plans";
import { parse, uuidParam } from "../../http/util";
import { adminError } from "./auth";

const { users } = schema;
const PAGE_SIZE = 50;

type PlayerRow = typeof users.$inferSelect;
const rowJson = (u: PlayerRow): AdminPlayerRow => ({
  id: u.id,
  name: u.name || null,
  email: u.email || null,
  phoneE164: u.phoneE164,
  createdAt: u.createdAt.toISOString(),
  plan: u.playerPlan,
  trialEndsAt: u.playerTrialStartedAt ? (u.playerTrialEndsAt ?? playerTrialEnd(u.playerTrialStartedAt)).toISOString() : null,
  planChangedAt: u.playerPlanChangedAt?.toISOString() ?? null,
});

export function adminPlayersRouter(): Router {
  const r = Router();

  r.get("/players", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const offset = Math.max(0, Math.trunc(Number(req.query.offset ?? 0)) || 0);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const where: SQL | undefined = and(eq(users.role, "player"), q ? or(ilike(users.name, like), ilike(users.email, like), ilike(users.phoneE164, like)) : undefined);
    const [rows, [total]] = await Promise.all([
      db.select().from(users).where(where).orderBy(desc(users.createdAt), desc(users.id)).limit(PAGE_SIZE).offset(offset),
      db.select({ n: count() }).from(users).where(where),
    ]);
    res.json({ players: rows.map(rowJson), total: total?.n ?? 0 });
  });

  r.put("/players/:id/plan", async (req, res) => {
    const id = uuidParam(req, "id");
    const { plan } = parse(AdminPlayerPlanUpdateSchema, req.body);
    const [before] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, id), eq(users.role, "player")));
    if (!before) throw adminError(404, "not_found", "Giocatore non trovato.");
    await setPlayerPlan(id, plan, "admin");
    const [u] = await db.select().from(users).where(eq(users.id, id));
    res.json(rowJson(u!));
  });

  return r;
}
