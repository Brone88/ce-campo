# Documentazione C'è Campo

> «C'è Campo» e «Orietta» sono i valori attuali di `BRAND_SERVICE_NAME` e `AGENT_NAME`: possono cambiare.

## Gerarchia delle fonti

1. **Figma** `7K9SRPcHIBd1wB2kBSV2gw`, canvas `29:223` «Flusso 2026 · Tutti gli use case» (più la pagina admin). È il source of truth per schermate e testi.
2. **`00-decisioni.md`**: decisioni prese e incongruenze risolte.
3. **Documenti `01`–`07`**: regole consolidate.
4. **`archivio/`**: piani originali, solo per consultazione storica.

## Indice

| Doc | Contenuto |
|---|---|
| [00-decisioni](00-decisioni.md) | Registro delle decisioni e delle incongruenze |
| [01-flusso-prenotazione](01-flusso-prenotazione.md) | Ricerca, verifica anonima, arbitraggio, prenotazione, conflitti, test obbligatori |
| [02-giocatore-identita-canali](02-giocatore-identita-canali.md) | Accesso, registrazione, verifiche (OTP, SPID/CIE), account, canali, push |
| [03-gestore](03-gestore.md) | Registrazione, verifica Sì/No, calendario, deleghe, canali e fallback, abbonamento |
| [04-architettura-ambienti](04-architettura-ambienti.md) | Ambienti (dev, staging, production), Docker, env, webhook, convenzioni, invarianti tecniche |
| [05-figma-map](05-figma-map.md) | Mappa puntuale: nodo Figma → route → regola → API (generata) |
| [06-admin](06-admin.md) | Area amministrativa, wizard delle strutture |
| [07-reportistica-consumi](07-reportistica-consumi.md) | Costi per operazione e per struttura, base della monetizzazione |
| [futuro/](futuro/README.md) | Temi fuori dal perimetro attuale (wallet del giocatore, disdette) |

## Materiale di design offline

La quota MCP Figma del piano Starter è limitata, quindi questi file sostituiscono le chiamate.

| File | Contenuto |
|---|---|
| `figma/metadata-29-223.xml` | Dump `get_metadata` del canvas: nodi, nomi, posizioni e dimensioni |
| `figma/outline-29-223.txt` | Outline leggibile |
| `figma/copy.json` | Testo per nodo, con i testi troncati completati dal mockup e le voci aperte `figma-truncated`. Si rigenera con `python -I tools/figma/build_copy.py` |
| `riferimenti/mockup-site/` | Prototipo HTML (testi completi, admin, token visivi). Vale **solo** come riferimento per testi e aspetto, non per le regole |
