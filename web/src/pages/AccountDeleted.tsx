import { useSearchParams } from "react-router-dom";
import { AccountDeletionSent } from "../components/AccountDeletion/AccountDeletion";
import { PlainFrame } from "./frames";

/** Esito della richiesta di eliminazione: pubblica, senza sessione. */
export function AccountDeleted() {
  const [params] = useSearchParams();
  return (
    <PlainFrame>
      <AccountDeletionSent role={params.get("ruolo") === "gestore" ? "gestore" : "giocatore"} />
    </PlainFrame>
  );
}
