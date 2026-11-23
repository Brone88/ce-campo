import { Bell } from "../../components/Bell/Bell";
import { useCopy } from "../../lib/useCopy";
import { usePlayerNotices } from "./usePlayerNotices";

/** Campanella del giocatore: il pallino è acceso finché c'è una decisione che aspetta lui. */
export function PlayerBell() {
  const t = useCopy();
  return <Bell to="/notifiche" label={t("player.notifiche.title")} on={usePlayerNotices().hasPending} />;
}
