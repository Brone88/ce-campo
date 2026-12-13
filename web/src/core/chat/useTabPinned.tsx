import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { chatApi } from "../api";
import { useMe } from "../session";
import { PinnedBars } from "./pinned";
import { useBookingGroups } from "./useBookingGroups";
import { CHAT_KEY } from "./useChatController";
import { usePinnedPractices } from "./usePinnedPractices";

/**
 * Le barre fissate per le pagine del giocatore che non sono la chat (il Calendario): stessa cronologia della chat
 * (stessa chiave, quindi una sola cache), stesse pratiche, stesso stato aperto/chiuso. `undefined` senza pratiche.
 */
export function useTabPinned(): ReactNode {
  const canBook = useMe().data?.canBook === true;
  const history = useQuery({ queryKey: CHAT_KEY, queryFn: () => chatApi.history({ limit: 100 }), enabled: canBook });
  const booking = useBookingGroups(history.data?.messages ?? [], canBook, history.isSuccess);
  const { practices } = usePinnedPractices(booking, canBook, history.isSuccess || history.isError);
  return practices.length > 0 ? <PinnedBars practices={practices} /> : undefined;
}
