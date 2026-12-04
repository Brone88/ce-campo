# Documentazione C'è Campo

> «C'è Campo» e «Il Joker» sono i valori attuali di `BRAND_SERVICE_NAME` e `AGENT_NAME`: possono cambiare.

## Gerarchia delle fonti

1. **`00-decisioni.md`**: decisioni prese e incongruenze risolte.
2. **Documenti `01`–`07`**: regole consolidate.
3. **`archivio/`**: piani originali, solo per consultazione storica.

## Indice

| Doc | Contenuto |
|---|---|
| [00-decisioni](00-decisioni.md) | Registro delle decisioni e delle incongruenze |
| [01-flusso-prenotazione](01-flusso-prenotazione.md) | Ricerca, verifica anonima, arbitraggio, prenotazione, conflitti, test obbligatori |
| [02-giocatore-identita-canali](02-giocatore-identita-canali.md) | Accesso, registrazione, verifiche (OTP, SPID/CIE), account, canali, push |
| [03-gestore](03-gestore.md) | Registrazione, verifica Sì/No, calendario e «Segna disponibile», canali e fallback, abbonamento |
| [04-architettura-ambienti](04-architettura-ambienti.md) | Ambienti (dev, staging, production), Docker, env, webhook, convenzioni, invarianti tecniche |
| [05-mappa-schermate](05-mappa-schermate.md) | Mappa puntuale: caso d'uso → route → regola → API |
| [06-admin](06-admin.md) | Area amministrativa, wizard delle strutture |
| [07-reportistica-consumi](07-reportistica-consumi.md) | Costi per operazione e per struttura, base della monetizzazione |
| [09-bottoni](09-bottoni.md) | `ActionButton`: varianti primary / secondary / tertiary, taglie, stati e mappa di migrazione (Trello #17) |
| [futuro/](futuro/README.md) | Temi fuori dal perimetro attuale (wallet del giocatore, disdette) |

## Materiale di riferimento

| File | Contenuto |
|---|---|
| `riferimenti/mockup-site/` | Prototipo HTML (testi completi, admin, token visivi). Vale **solo** come riferimento per testi e aspetto, non per le regole |
