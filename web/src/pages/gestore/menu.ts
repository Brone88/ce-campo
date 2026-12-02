import { SHELL_QUERY, useMediaQuery } from "../../lib/useMediaQuery";

/** Il browser conosce la Popover API. */
export const hasPopover = (): boolean => typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

/** Il menu delle notifiche c'è da 1024px e con la Popover API; altrimenti restano la pagina e i link. Lo leggono campanello, pagina e dialog. */
export function useNotificationsMenu(): boolean {
  const desktop = useMediaQuery(SHELL_QUERY);
  return desktop && hasPopover();
}
