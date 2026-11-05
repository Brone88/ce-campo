# Telnyx AI Assistant: tool webhook e variabili dinamiche

Decisione D17 (`docs/00-decisioni.md`): la conversazione telefonica la conduce l'assistente Telnyx; il backend fornisce le variabili dinamiche all'avvio (`/init`) e tre tool webhook che chiamano gli stessi comandi di dominio delle API. Codice: `server/src/routes/webhooks/telnyx-voice.ts` (init e `record-structure-response`) e `server/src/routes/webhooks/telnyx-tools.ts` (`report-conflict`, `record-external-event`).

`<BASE_URL>` e il dominio pubblico del server (es. `https://api.example.it`).

## Perché tre tool

Il vecchio server aveva solo `/init` e il tool `record-structure-response`. La decisione D17 ne ha aggiunti due:

- `report-conflict`: nelle chiamate di avviso di prenotazione il gestore dice che lo slot non è più libero (UC17, UC21);
- `record-external-event`: in qualunque chiamata il gestore detta un'occupazione esterna, per esempio una prenotazione presa al telefono, un torneo o una manutenzione (UC16).

Sono tool separati perché è l'assistente Telnyx a scegliere quale chiamare in base alla conversazione, e ogni tool ha nel portale il proprio schema dei parametri e la propria descrizione. Il Bearer `TELNYX_TOOLS_SECRET` va impostato su tutti e 3. Nel prompt dell'assistente non deve più comparire `{{demo_mode}}`.

## Autenticazione (uguale per i tre tool)

| Header | Valore |
|---|---|
| `Authorization` | `Bearer <TELNYX_TOOLS_SECRET>` (confronto a tempo costante) |
| `x-call-token` | `{{call_token}}` (variabile dinamica restituita da `/init`; lega la richiesta alla chiamata) |
| `Content-Type` | `application/json` |

Nel portale Telnyx configurare `x-call-token` con il valore `{{call_token}}`.

Risposte comuni: `401` bearer errato; `400` header `x-call-token` mancante o JSON non valido; `404 {error:"CALL_NOT_FOUND"}` token sconosciuto o scaduto (6 ore); `422 {error:"INVALID_PARAMETERS"}` parametri non validi. Le risposte utili all'assistente hanno la forma `{ "ok": boolean, "message": "<frase italiana da dire>" }`.

Ogni tool gira nell'operazione della chiamata (docs/07) e scrive un evento di audit `voice.tool.*` oltre a quelli del comando di dominio.

## Tool 1: `record-structure-response`

Chiamata di verifica (`call_purpose = check`): la struttura risponde se il campo e libero.

- **URL**: `POST <BASE_URL>/webhooks/telnyx/assistant/tools/record-structure-response`
- **Schema parametri (body JSON)**:

```json
{
  "type": "object",
  "properties": {
    "availability": { "type": "string", "enum": ["available", "unavailable", "unknown"] },
    "price_eur": { "type": "number", "minimum": 0, "maximum": 1000 },
    "alternative": { "type": "string", "maxLength": 500 },
    "notes": { "type": "string", "maxLength": 1000 }
  },
  "required": ["availability"]
}
```

- **Descrizione per il portale**: "Registra la risposta della struttura alla verifica di disponibilita. Chiamalo una sola volta, appena il gestore ha detto chiaramente se il campo e libero (available), occupato (unavailable) o non lo sa (unknown). Se il gestore indica un prezzo o un orario alternativo, riportali in price_eur e alternative. Non confermare mai una prenotazione."
- **Risposta**: `{ "ok": true, "message": "Risposta registrata. Nessuna prenotazione confermata." }`; una seconda chiamata restituisce `duplicate: true`.

## Tool 2: `report-conflict`

Solo per le chiamate di avviso di prenotazione (`call_purpose = booking_notice`): il gestore dice che lo slot non e piu libero. Su una chiamata di altro tipo risponde `409 NOT_A_BOOKING_NOTICE_CALL`.

- **URL**: `POST <BASE_URL>/webhooks/telnyx/assistant/tools/report-conflict`
- **Schema parametri (body JSON)**:

```json
{
  "type": "object",
  "properties": {
    "reason": {
      "type": "string",
      "enum": ["already_busy", "closure", "other"],
      "description": "already_busy: il campo e gia occupato; closure: la struttura e chiusa; other: altro motivo"
    },
    "details": { "type": "string", "maxLength": 1000, "description": "Spiegazione a parole del gestore, facoltativa" }
  },
  "required": ["reason"]
}
```

- **Descrizione per il portale**: "Segnala che la prenotazione di cui stai dando notizia non e piu valida perche il campo non e libero. Usalo solo se il gestore dice esplicitamente che c'e un problema con la prenotazione: reason e already_busy se il campo e gia occupato, closure se la struttura e chiusa in quell'orario, other per ogni altro motivo. Se il gestore conferma che e tutto a posto non chiamare questo tool. Dopo la chiamata ripeti al gestore la frase restituita in message."
- **Effetto**: `domainCommands.reportConflict` con actor `{ userId: <gestore o null>, role: "gestore", channel: "voice" }` e `idempotencyKey = voice:<call_control_id>:conflict` (la ripetizione restituisce `duplicate: true`). La prenotazione passa a `CONFLICT_REPORTED` e il giocatore viene avvisato.
- **Risposta**: `{ "ok": true, "message": "Segnalazione ricevuta. {agent_name} avvisa il giocatore." }` (il nome agente viene dal brand a runtime).

## Tool 3: `record-external-event`

In qualsiasi chiamata con un gestore: il gestore detta un'occupazione esterna (UC16). Il campo si risolve solo tra quelli della struttura della chiamata.

- **URL**: `POST <BASE_URL>/webhooks/telnyx/assistant/tools/record-external-event`
- **Schema parametri (body JSON)**:

```json
{
  "type": "object",
  "properties": {
    "field_name": { "type": "string", "maxLength": 200, "description": "Nome del campo come detto dal gestore (anche parziale)" },
    "field_id": { "type": "string", "description": "Id del campo, se noto; ha la precedenza su field_name" },
    "date": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "Giorno, formato YYYY-MM-DD" },
    "from": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$", "description": "Inizio, HH:MM, ora italiana" },
    "to": { "type": "string", "pattern": "^\\d{1,2}:\\d{2}$", "description": "Fine, HH:MM, ora italiana (se precede l'inizio finisce il giorno dopo)" },
    "note": { "type": "string", "maxLength": 1000 }
  },
  "required": ["date", "from", "to"]
}
```

- **Descrizione per il portale**: "Registra un'occupazione del campo non gestita da {{service_name}} (una prenotazione presa per telefono, un torneo, una manutenzione). Chiamalo quando il gestore dice che un campo e occupato in una certa data e fascia oraria. Converti le date a parole in YYYY-MM-DD e gli orari in HH:MM (ora italiana). Elenco campi: {{fields_list}}. Se hai dubbi sul campo o sull'orario chiedi prima al gestore; se la risposta ha needs_clarification true leggi le opzioni e chiedi quale intende, poi richiama il tool. Dopo il successo ripeti la frase restituita in message."
- **Effetto**: `recordExternalEvent` con lo stesso actor del tool 2; orari interpretati nel fuso della struttura (Europe/Rome), corretti anche per l'ora legale; `idempotencyKey = voice:<call_control_id>:ext:<date>T<from>-<to>:<fieldId>`.
- **Risposte** (HTTP 200): successo `{ "ok": true, "message": "Perfetto, ho segnato <campo> occupato <slot>." }` (con avviso se sovrapposta a una prenotazione, che apre un conflitto). Campo ambiguo o non trovato: `{ "ok": false, "needs_clarification": true, "message": "Quale campo intende? Campo A, Campo B.", "options": [...] }` e non scrive nulla. Chiamata senza struttura riconosciuta: `403 STRUCTURE_NOT_RECOGNIZED`.

## Variabili dinamiche restituite da `/init`

`POST <BASE_URL>/webhooks/telnyx/assistant/init` (firma Telnyx, evento `assistant.initialization`) risponde `{ "dynamic_variables": { ... } }`. Nomi di agente e servizio vanno sempre usati come `{{agent_name}}` e `{{service_name}}` nel prompt, mai scritti per esteso.

| Variabile | Quando | Contenuto |
|---|---|---|
| `service_name` | sempre | nome del servizio (brand) |
| `agent_name` | sempre | nome dell'agente (brand) |
| `call_mode` | sempre | `inbound`, `availability_check`, `booking_notice` |
| `call_purpose` | sempre | `inbound` (il gestore ha chiamato), `check` (verifica disponibilita), `booking_notice` (avviso di prenotazione) |
| `opening_line` | sempre | frase di apertura |
| `call_token` | sempre | token da passare nell'header `x-call-token` dei tool |
| `fields_list` | se la struttura e nota | nomi dei campi attivi separati da virgola, per riconoscere i nomi dettati |
| `structure_name` | struttura nota | nome della struttura (se non gia presente) |
| `field_name` | check, booking_notice | campo interessato |
| `slot` | check, booking_notice | giorno e ora in italiano |
| `question` | check | domanda da porre |
| `booking_code` | booking_notice | codice `#CC-xxxx` |
| `player_name`, `player_phone` | booking_notice | dati del giocatore, solo dopo la conferma della prenotazione; mai nelle chiamate di verifica |

Nelle chiamate di verifica non viene passato nessun dato personale del giocatore (verifiche anonime).
