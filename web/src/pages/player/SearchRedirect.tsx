import { useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { usePinnedOpen } from "../../core/chat/pinned";
import { liveSearchQuery } from "../../core/chat/useLiveSearchOption";

/**
 * Il vecchio indirizzo della ricerca (`/prenota/ricerca/:id`: i push del server e i link già salvati) non ha più una
 * pagina: una ricerca viva torna alla chat con la sua barra aperta (l'unica apertura automatica), una finita in una
 * prenotazione porta al suo dettaglio, il resto alla chat.
 */
export function SearchRedirect() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { setOpenGroup } = usePinnedOpen();
  const query = useQuery({ ...liveSearchQuery(id), staleTime: 0 });
  const done = useRef(false);
  const s = query.data;
  useEffect(() => {
    if (done.current || query.isFetching) return;
    done.current = true;
    if (!s) return void navigate("/prenota", { replace: true });
    if (s.status === "SEARCHING" || s.status === "OPTIONS_AVAILABLE") {
      setOpenGroup(`search:${s.id}`);
      return void navigate("/prenota", { replace: true });
    }
    navigate(s.bookingId ? `/storico/${s.bookingId}` : "/prenota", { replace: true });
  }, [query.isFetching, s, navigate, setOpenGroup]);
  return null;
}
