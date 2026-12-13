/** /admin/api/settings — impostazioni globali (docs/06 «Impostazioni»). Nessun audit. */
import { Router } from "express";
import { AdminSettingsUpdateSchema } from "@cecampo/shared";
import { getSettings, saveSettings } from "../../domain/settings";
import { parse } from "../../http/util";

export function adminSettingsRouter(): Router {
  const r = Router();
  r.get("/settings", async (_req, res) => void res.json(await getSettings()));
  r.put("/settings", async (req, res) => {
    const { version, maintenance, ...values } = parse(AdminSettingsUpdateSchema, req.body);
    res.json(await saveSettings(values, version, maintenance));
  });
  return r;
}
