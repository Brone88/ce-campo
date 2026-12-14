# 07 - Reportistica consumi e monetizzazione (demo)

Stato: specifica per la demo. Sostituisce `archivio/grocco-piano-reportistica-agenti-consumi.md` (REP), di cui
conserva i principi e scarta il modello a attesa/blocco/richiamo. Il wallet del giocatore (WAL, BUD) **non** è in
ambito: resta in `futuro/`. Il nome dell'agente è sempre `{agentName}` (env `AGENT_NAME`); il nome del servizio è
`BRAND_SERVICE_NAME`. Nessuna occorrenza letterale nel codice.

## 1. Scopo e principi

> **Decisione 2026-11-02 (D18).** Il report serve **al titolare del servizio** per capire quanto costa ogni
> operazione, non a fatturare. La fatturazione vera avverrà con l'abbonamento della struttura a fine prova.
> - **Unità di analisi principale:** il **ciclo di prenotazione** (sez. 11), cioè tutto quello che nasce da una
>   ricerca. I costi sono legati alla prenotazione qualunque struttura la concluda, quindi anche dopo una sostituzione.
> - **Vista per caso d'uso:** il dettaglio segue la granularità del design.
> - **Vista per struttura** (sez. 7) e **crediti** (sez. 6): restano solo nel report admin, a scopo informativo.
>   Il gestore **non** vede alcun contatore (D19).

Scopo: quantificare **quanto costa ogni operazione** e **a quale struttura (gestore) è attribuibile**, per
dimensionare il prezzo da addebitare al gestore. Ogni token, minuto e messaggio è legato a **una operazione**, che è:
una prenotazione conclusa, un'operazione non conclusa, oppure una comunicazione con l'agente non legata a una
prenotazione.

Principi (ereditati da REP):

1. **Privacy by design.** Nessun audio. Nessun testo in ingresso grezzo (messaggi del giocatore o del gestore) nei
   report. Si salvano solo quantità, metriche, identificativi tecnici e riferimenti ai provider.
2. **Dato mancante non è zero.** Un costo non disponibile è `missing = true`, resta fuori dai totali e compare come
   «n.d.» con la percentuale di copertura. Mai sommato come 0.
3. **Prezzi versionati.** Ogni evento punta alla versione di listino con cui è stato valorizzato. Cambiare listino non
   riscrive lo storico.
4. **Nessun doppio conteggio.** Un consumo ha un solo proprietario (una operazione); le altre lo referenziano
   senza ricontarlo (sez. 5).
5. **Uso sempre reale.** Nessun provider è simulato (D20), quindi ogni riga di uso è reale: non c'è più il tag
   `demo | real` e i report non hanno il selettore.
6. **Simulato.** Nessun addebito reale: il prezzo al gestore è un calcolo (costo x moltiplicatore) e i crediti
   sono un contatore.

Fuori ambito: wallet giocatore, fatturazione, penali, qualità dell'agente su testo, stress test di carico.
Eventi `internal_hold.*`, `wait.*`, `callback.*` di REP non esistono più (nessun hold/timer, FO §0).

> **Decisione 2026-11-24 (D35, Trello #72).** Il report admin ha come unità la **sessione dell'utente con l'agente**
> (sez. 12), non più il ciclo di prenotazione né l'operazione: la sezione 7 descrive le sole viste rimaste, e le
> viste per operazione e per ciclo (sez. 7 originale e 11.4) sono **superate** (D8 e D18 restano valide per il modello
> dati: operazioni, cicli e attribuzione non cambiano). I costi Telnyx sono quelli reali dai detail records (sez. 3).

## 2. Entità

### 2.1 `operations`

Unità di lavoro a cui si attribuisce il costo.

| Campo | Note |
|---|---|
| `id` | uuid |
| `type` | vedi tabella tipi |
| `outcome` | `completed` \| `not_completed` \| `no_booking` (più `open` finché non chiusa) |
| `structureId` | struttura a cui attribuire il costo; `null` = pool non attribuito |
| `userId`, `actorRole` | `player` \| `gestore` \| `system` \| `admin` |
| `channel` | `pwa` \| `whatsapp` \| `telegram` \| `voice` \| `email` \| `system` |
| `searchId`, `bookingId`, `checkId`, `delegationId` | collegamenti quando esistono (tutti nullable) |
| `parentOperationId` | es. un `booking_notice` figlio di `booking_commit` |
| `dataMode` | `demo` \| `real` |
| `startedAt`, `endedAt` | |

Tipi di operazione:

| Tipo | Gruppo | Cosa raccoglie | Esito tipico |
|---|---|---|---|
| `search` | prenotazione | turni agente del giocatore per costruire e seguire una ricerca (snapshot, risultati, scelta) | `completed` se arriva a un booking, `not_completed` se interrotta/senza esito |
| `availability_check` | prenotazione | una verifica single-flight verso il gestore: invio WA/TG/voce, risposta, fallback, retry | `completed` se risposta; `not_completed` se scaduta/senza risposta |
| `booking_commit` | prenotazione | arbitraggio e conferma atomica | `completed` |
| `booking_notice` | prenotazione | notifica di avvenuta prenotazione al gestore (canale preferito; nessuna cascata per mancata risposta, solo ripiego su rifiuto definitivo del provider) | `completed` / `not_completed` se `failed` |
| `conflict` | prenotazione | segnalazione di variazione/conflitto, alternative, sostituzione | `completed` / `not_completed` |
| `delegation` | gestore | «Segna disponibile» (singola, multipla, ricorrente; il nome del tipo resta `delegation`, D44; al telefono `voice.tool.open_slots`) | `completed` |
| `external_event` | gestore | occupazione esterna registrata o liberata | `completed` |
| `gestore_command` | gestore | comando del gestore all'agente (chat/voce/app) non riconducibile ai precedenti | `completed` / `no_booking` |
| `conversation_free` | non legata a prenotazione | chiacchierata o domanda informativa, di giocatore o di gestore | `no_booking` |
| `linking` | account | collegamento canali Telegram/WhatsApp | `completed` / `not_completed` |
| `verification` | account | OTP email, Telnyx Verify, SPID/CIE | `completed` / `not_completed` |

### 2.2 `usage_events`

Una riga per ogni misura prelevata da un provider. Append-only.

| Campo | Note |
|---|---|
| `id`, `operationId` | obbligatorio: nessun evento orfano |
| `provider` | `openai` \| `telnyx_voice` \| `elevenlabs_voice` \| `telnyx_whatsapp` \| `telnyx_verify` \| `telegram` \| `resend` |
| `metric` | es. `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_tokens`, `audio_seconds`, `call_seconds`, `message_out`, `message_in`, `email_sent`, `verification` |
| `quantity`, `unit` | `token` \| `second` \| `message` \| `email` \| `verification` |
| `model` | quando applicabile (OpenAI) |
| `priceVersionId` | versione di listino usata; `null` se `missing` |
| `costMicros` | **stima** in micro-EUR (intero) = `quantity x prezzo unitario` (convertito da USD con `usdEurRate`, sez. 2.3); `null` se `missing` |
| `missing` | boolean: la quantità o il prezzo non erano disponibili |
| `missingReason` | es. `provider_not_exposed`, `no_price_entry`, `webhook_not_received` |
| `providerRef` | id risposta/messaggio/chiamata del provider (serve per riconciliare e deduplicare) |
| `providerSessionRef` | `telnyx_session_id` della chiamata (salvato all'hangup), per abbinare le gambe call-control |
| `sessionId` | sessione dell'utente (sez. 12) a cui il consumo appartiene; sopravvive allo spostamento di operazione al `booking.committed`. `null` per i consumi fuori sessione (classificatore, notifiche asincrone) |
| `actualCostMicros`, `actualNativeMicros`, `actualCurrency`, `actualSource`, `reconciledAt` | costo **reale** del fornitore, riempito dalla riconciliazione (sez. 3.1); la stima (`costMicros`, `priceVersionId`) non si sovrascrive mai |
| `occurredAt`, `dataMode` | |

**Costo effettivo** = `coalesce(actualCostMicros, costMicros)`. Ogni somma dei report passa dall'helper unico in
`server/src/metering/cost.ts` (`effectiveCostSql`, `sumEffectiveCostSql`, `effectiveCost`), mai da `costMicros`
direttamente. Un evento `missing` ma riconciliato conta (ha un costo reale); uno solo `missing` resta fuori dai totali.

Chiave di idempotenza: `(provider, providerRef, metric)`. Una callback ripetuta non crea un secondo evento.

Sottoinsiemi di token: `cached_input_tokens` e `reasoning_tokens` sono **sottoinsiemi** di input/output nel
payload OpenAI. L'adapter li salva come metriche a tariffa propria ma ricalcola `input_tokens` come
`input - cached`, in modo che la somma dei costi non conti due volte lo stesso token.

### 2.3 `price_list`

- Seed da file JSON indicato da `PRICE_LIST_FILE`; all'avvio ogni voce nuova o modificata crea una **nuova
  versione** (`priceVersionId`, `validFrom`, hash del contenuto). Le versioni non si modificano.
- Una voce: `provider`, `metric`, `model?`, `unit`, `unitPriceMicros` (per unità di listino, es. per 1M token
  o per minuto), `currency`, `source` (nota/link al listino ufficiale).
- `markup`: moltiplicatore (globale con override per tipo operazione) che simula il prezzo al gestore:
  `prezzoGestoreMicros = costMicros x markup`. Parametro di report, non scritto negli eventi.
- Valorizzazione al momento dell'evento con la versione vigente. Un cambio listino vale per gli eventi
  successivi. Una ricalcolazione esplicita («what if» con altro listino/markup) è una vista di report, non modifica
  `costMicros`.

Esempio (`PRICE_LIST_FILE`):

```json
{ "version": "2026-11-demo",
  "entries": [
    { "provider": "openai", "metric": "input_tokens", "model": "OPENAI_DELEGATION_MODEL", "unit": "1M token", "unitPriceMicros": 0 },
    { "provider": "telnyx_voice", "metric": "call_seconds", "unit": "minute", "unitPriceMicros": 0 },
    { "provider": "telegram", "metric": "message_out", "unit": "message", "unitPriceMicros": 0 } ],
  "markup": { "default": 1.0 } }
```

Il listino in `server/config/price-list.json` (versione `2026-11-openai-real`) ha le voci **OpenAI reali** (USD, sez. 3.2); le altre
voci (Telegram, Resend, push, SPID e i Telnyx di partenza) sono ancora segnaposto (`source = PLACEHOLDER`, EUR): **vanno
rivisti prima della production**. Il seed è `onConflictDoNothing` sulla `version`, quindi modificare i numeri senza cambiare `version` non ha effetto su un database già popolato: per cambiare i prezzi si crea una nuova versione.
Una metrica senza voce produce `missing` con `missingReason = no_price_entry`.

**Fonti e versioni.** Il listino ha due origini, entrambe in `price_list`:

| Origine | `source` | Versione | Valuta |
|---|---|---|---|
| File JSON (seed all'avvio) | per voce: `openai-pricing-2026-11-24`, `PLACEHOLDER`, `no-charge` | `version` del file | per voce, `EUR` se omessa (OpenAI: `USD`) |
| Tariffe osservate nei detail records Telnyx (sez. 3.1) | `telnyx-api` | `telnyx-api-AAAA-MM-GG` (suffisso `-2`, `-3`... nello stesso giorno) | `USD` |

- **Precedenza.** Alla lettura vince la voce con `validFrom` più recente. Per non farsi oscurare da una versione nuova del JSON, il
  seed **salta** ogni voce (provider, metrica, modello) per cui esiste già una riga `telnyx-api`: i valori osservati battono i segnaposto del file.
- **Valuta e cambio.** Le voci restano nella valuta nativa. Al calcolo (`recordUsage`) e alla riconciliazione gli importi in USD
  diventano micro-EUR moltiplicando per `usdEurRate`: impostazione admin «Cambio USD → EUR» (`06-admin.md` sez. 16), default `REPORT_USD_EUR_RATE`
  (0,92). Il cambio è **fisso**, non un tasso di mercato; un nuovo valore vale per i calcoli successivi (gli importi già salvati non si riscrivono, salvo `reprice`).
- **Ricalcolo.** `npx tsx src/scripts/reprice.ts [--dry-run]` (dalla cartella `server`, anche nell'immagine Docker) chiama
  `repriceUsage({ provider: "openai" })`: ricalcola costo e versione degli eventi prezzati da una voce `PLACEHOLDER` o rimasti `no_price`, con il
  listino e il cambio **di adesso**. Non tocca mai le colonne `actual_*`; è idempotente; `--dry-run` conta senza scrivere.
  Va lanciato dopo ogni nuovo listino OpenAI.
- **Avviso all'avvio.** Un modello OpenAI configurato in env (`OPENAI_DELEGATION_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_CLASSIFIER_MODEL`)
  senza voce di listino stampa un warning (`warnMissingOpenAIPrices`): i suoi eventi sarebbero `no_price`.

## 3. Punti di misura

Ogni chiamata a un provider passa da un **wrapper** (nato nel task di porting integrazioni, non aggiunto dopo)
che legge l'`OperationContext`, esegue la chiamata ed emette gli `usage_events`.

| Provider | Punto nel codice | Cosa si misura | Note / mancanti |
|---|---|---|---|
| OpenAI Responses | `createResponse` in `server/src/metering/providers/openai.ts` (`openai.responses.create`, richiamato a ogni round di tool del turno) | `response.usage`: `input_tokens`, `input_tokens_details.cached_tokens`, `output_tokens`, `output_tokens_details.reasoning_tokens`; `model`; `providerRef = response.id` | Un turno con N round di tool produce N eventi, tutti sulla stessa operazione. Il contesto della conversazione (Conversations API) è reinviato e fatturato come input: va misurato, non stimato |
| OpenAI Conversations | creazione conversazione in `server/src/metering/providers/openai.ts` (`conversations.create`) | nessun uso token; si registra solo il conteggio chiamata | costo 0 se il listino non ha voce, ma non `missing` |
| Trascrizione (dettatura UC02) | trascrizione in `server/src/metering/providers/openai.ts` (`OPENAI_TRANSCRIBE_MODEL`) | secondi di audio (durata del file) oppure token da `usage` se il modello li espone | l'audio non si conserva; si salva solo la durata. Se il modello dà solo token, `unit = token` |
| Telnyx voce | `server/src/routes/webhooks/telnyx-voice.ts`, `server/src/channels/voice-hangup.ts` (webhook `call.initiated`, `call.answered`, `call.hangup`) | `call_seconds` = durata connessa da `call.hangup` (`start_time`/`end_time`); direzione (inbound/outbound fallback UC34/35); tentativi non risposti contano come evento con 0 secondi, non come assenza | costo reale da `detail_records` (sez. 3.1): `call-control` per `call_seconds`, `ai-voice-assistant` per `ai_assistant_cost`. Finché non è riconciliato, `call_seconds` è stimato dal listino e il costo **AI assistant** è stimato dalla voce osservata (`telnyx-api`), oppure `missing` con `provider_not_exposed` se nessuna tariffa è ancora nota, mai 0 |
| Telnyx WhatsApp, uscita | `server/src/metering/providers/telnyx.ts` (`POST /v2/messages/whatsapp`) | `message_out` x 1, con `kind = template \| session` (messaggio di sessione vs template a pagamento) e categoria del template; `check.request` e `booking.notice` al gestore (avviati da noi, di norma fuori dalle 24h) partono come template Utility approvati quando `TELNYX_WA_TEMPLATE_CHECK` / `TELNYX_WA_TEMPLATE_NOTICE` sono impostate (`kind = template`), altrimenti come messaggio di sessione; le risposte inviate subito dopo un messaggio del gestore restano di sessione; `providerRef = id messaggio` | il costo reale arriva dalla riconciliazione dei `detail_records` `messaging` (sez. 3.1, abbinamento per `providerRef = id`); finché manca vale la tariffa di listino. Il webhook di delivery non è usato per i costi |
| Telnyx WhatsApp, ingresso | `server/src/routes/webhooks/telnyx-whatsapp.ts` (webhook `message.received`) | `message_in` x 1 per messaggio ricevuto (anche tap sui bottoni Sì/No), `kind` | contano ma di solito costo 0 o di sessione; non si salva il testo |
| Telegram | `server/src/metering/providers/telegram.ts` (`sendMessage`) e `server/src/routes/webhooks/telegram.ts` (webhook update) | `message_out` / `message_in` | costo 0 ma **conteggiato**, così il confronto tra canali è completo |
| Email (Resend) | `server/src/metering/providers/resend.ts` (`emails.send`, anche per gli OTP) | `email_sent` x 1; `providerRef = data.id` | email OTP appartiene a `verification`; avvisi al gestore alla sua operazione |
| Telnyx Verify | `server/src/metering/providers/telnyx-verify.ts` (`POST /v2/verifications`) | `verification` x 1 per invio; ripetizioni = eventi distinti | sempre su operazione `verification` |
| Push web (VAPID) | canale push | `push_sent` x 1, costo 0 | solo conteggio |
| SPID/CIE | proxy SPID | `verification` (metodo `spid`/`cie`), costo 0 | solo conteggio |

### 3.1 Costi reali Telnyx (riconciliazione)

Nessun CSV da caricare: l'API `GET /v2/detail_records` restituisce il costo reale (in USD) per `messaging` (WhatsApp, con
`billing_type` `whatsapp_service` / `whatsapp_utility`), `call-control` (per `telnyx_session_id`), `ai-voice-assistant`
(per `call_control_id`) e `verify`. Codice: `server/src/metering/reconcile-telnyx.ts`, lettura in `metering/providers/telnyx.ts` (`listDetailRecords`, paginata).

- **Quando.** Job pg-boss `telnyx-cost-reconcile`, cron `17 * * * *` (ogni ora), finestra di **48 ore**, idempotente (rieseguire non cambia nulla). Un giro alla volta (lock advisory): un secondo avvio contemporaneo risponde occupato.
  A mano: `POST /admin/api/report/reconcile` (`503 telnyx_not_configured` senza `TELNYX_API_KEY`, `409 reconcile_running` se un giro è in corso; scrive l'audit `report.reconcile` e risponde con `fetched`, `updated`, `matched`, `unmatched`, `priceVersion`, `errors`). L'ultimo giro è la data «Costi aggiornati il…» del report.
- **Dove.** I record si salvano in `provider_cost_records`, **solo campi in whitelist**: tipo, id del record, `telnyx_session_id`, `call_control_id`, direzione, `billing_type`, valuta, costo e tariffa nativi in micro-unità, secondi fatturati, data, `usageEventId`. **Nessun numero di telefono.** Unicità `(recordType, recordId)`. Sull'evento si riempiono `actual_*`; la stima resta accanto.
- **Abbinamento** (record → evento di consumo):

| Record | Evento | Note |
|---|---|---|
| `messaging` in uscita | `telnyx_whatsapp` `message_out`, `providerRef = id` | |
| `messaging` in ingresso | `telnyx_whatsapp` `message_in`, `providerRef = "in:" + id` | |
| `ai-voice-assistant` | `telnyx_voice` `ai_assistant_cost`, per `call_control_id` | imposta la quantità ai secondi fatturati e toglie `missing`; più record con lo stesso id si sommano |
| `call-control` | `telnyx_voice` `call_seconds` | le gambe si **sommano per `telnyx_session_id`** (si rileggono tutte, anche fuori finestra); l'evento si trova per `providerSessionRef` o, in subordine, per il `call_control_id` dell'AI assistant della stessa sessione. Gambe in valute diverse: non abbinate |
| `verify` | `telnyx_verify` `verification`, `providerRef = id` | |

- **Motore ElevenLabs** (`VOICE_ENGINE=elevenlabs`, Trello #98, `docs/elevenlabs-agent.md`). Telnyx resta com'è per la gamba A (e non registra `ai_assistant_cost`: non c'è l'assistente). La gamba B del trasferimento SIP si registra a `call.hangup` come `telnyx_voice` `sip_leg_seconds` (modello `sip_bridge`, `providerRef` = id della gamba B, senza `providerSessionRef`, costo 0): non è `call_seconds`, perché il record `call-control` somma già le gambe della sessione sull'evento della A. I costi dell'agente arrivano dal webhook post-chiamata come `elevenlabs_voice`: `call_seconds` (modello `agent`, `metadata.call_duration_secs`, costo `metadata.cost_fiat`) e `llm_cost` (`metadata.charging.llm_price`), `providerRef` = id conversazione, costo reale in USD scritto subito in `actual_*` (`actual_source` `elevenlabs-webhook`, stima 0, nessuna voce di listino). Nessuna riconciliazione successiva.

- **Non abbinati.** Un record senza evento resta con `usageEventId` nullo ed è contato: `unmatchedCostRecords` in `GET /report/quality` (per tipo di record) e come totale in `GET /report/price-list`, mostrato in una riga della pagina Listino.
- **Valuta.** Costo nativo `USD` → micro-EUR con `usdEurRate` (EUR invariato; altre valute non si convertono: `actual_cost_micros` resta nullo). Il cambio si fissa al momento della riconciliazione.
- **Listino osservato.** A ogni giro, dai record della finestra si ricavano le tariffe correnti e, solo se il contenuto cambia, si scrive la versione `telnyx-api-AAAA-MM-GG` (sez. 2.3): `whatsapp_service` → `message_in` e `message_out/session`; `whatsapp_utility` → `message_out/template`; call-control → `call_seconds` per direzione (costo di tutte le gambe / minuti fatturati); ai-voice-assistant → `ai_assistant_cost` (così diventa una stima, non più `missing`); `verify` → `verification`. Si usa la tariffa più frequente tra quelle diverse da zero; le tariffe zero sono ignorate.
- **Minuti di voce.** Dopo la riconciliazione i minuti di una sessione vocale usano i secondi fatturati (`billed_sec`) al posto dei secondi connessi (sez. 12).

### 3.2 Prezzi OpenAI reali

Voci in USD in `server/config/price-list.json`, lette il 2026-11-24 dalla pagina prezzi ufficiale OpenAI
(`developers.openai.com/api/docs/pricing`, e le schede dei modelli); la fonte è scritta in ogni voce (`openai-pricing-2026-11-24`):

| Modello | Metrica | Prezzo |
|---|---|---|
| `gpt-6-luna` (`OPENAI_DELEGATION_MODEL`, e per default `OPENAI_CLASSIFIER_MODEL`) | input / cached input / output | 0,10 / 0,01 / 0,50 USD per 1M token; i reasoning token a tariffa output |
| `gpt-4o-mini-transcribe` | token input / output; `audio_seconds` | 1,25 / 5,00 USD per 1M token; 0,003 USD al minuto (stima OpenAI) |

Non sono usati: contesto lungo (> 272K), Batch, Flex. Lo snapshot datato di un modello (`gpt-6-luna-2026-05-01`) usa la voce del modello base.
Gli eventi già registrati con un segnaposto si ricalcolano con `reprice` (sez. 2.3). Un modello cambiato in env richiede la sua voce di listino prima del rilascio.

Eventi di dominio che aprono/chiudono operazioni (catalogo FO §9): `search.created`,
`availability.check.requested`, `availability.check.answered`, `availability.invalidated`, `slots.opened`,
`external.booking.recorded`, `booking.committed`, `booking.notice.requested`,
`booking.notice.sent`, `booking.notice.failed`, `booking.notice.call.no_answer`, `booking.conflict.reported`,
`booking.replacement.offered`, `booking.replaced`.

## 4. Correlazione: `OperationContext`

`OperationContext` = `{ operationId, type, structureId?, userId, actorRole, channel, dataMode }`, propagato con
`AsyncLocalStorage`. Ogni job, webhook e richiesta HTTP entra in un contesto; il wrapper dei provider lo legge.

Regole di creazione e chiusura:

| Evento (FO §9) | Azione |
|---|---|
| `search.created` | apre `search` (collega `searchId`); i turni successivi del giocatore su quella ricerca vi si accodano |
| `availability.check.requested` | apre `availability_check` con `structureId` della struttura verificata, `checkId`. Il job di invio e il fallback telefonico (UC34) girano nel suo contesto |
| `availability.check.answered` | chiude `availability_check` `completed`. Scadenza senza risposta, dopo il fallback: `not_completed` |
| `booking.committed` | apre e chiude `booking_commit` `completed` con `structureId` e `bookingId`; chiude la `search` come `completed` e **riattribuisce** i suoi eventi (sez. 5) |
| `booking.notice.requested` | apre `booking_notice` (figlia di `booking_commit`); `booking.notice.sent` -> `completed`; `.failed` -> `not_completed`; `.call.no_answer` aggiunge un evento voce con 0 s |
| `booking.conflict.reported` | apre `conflict`; si chiude a `booking.replaced` (`completed`) o a chiusura senza sostituzione (`not_completed`) |
| `slots.opened` (al posto di `delegation.created` / `.revoked`, che non si scrivono più) | `delegation`, struttura del gestore |
| `external.booking.recorded` / liberazione | `external_event`, struttura del gestore |
| Messaggio del gestore che non è risposta a una verifica | `gestore_command` (o `conversation_free` se non produce azione) |
| Ricerca annullata (UC11), scaduta o conclusa senza booking | chiude `search` `not_completed` |
| Scambio chat senza ricerca/azione | `conversation_free`, esito `no_booking` |

Regola di chiusura per inattività: una `conversation_free` si chiude dopo `REPORT_CONVERSATION_IDLE_MIN` (default
30) senza messaggi; se nel frattempo parte una ricerca, la conversazione prosegue come nuova `search` e la
precedente si chiude `no_booking`.

**Chiamata senza contesto.** Il wrapper non fallisce e non scarta il consumo: crea al volo una
`conversation_free` (attore dedotto dal chiamante, struttura `null`), registra l'evento e logga
`warn: usage without OperationContext {provider, metric, caller}`. In test, la presenza di questo warning è un
errore (sez. 9). Il report mostra un contatore «eventi senza contesto» per scovare i punti da correggere.

## 5. Attribuzione senza doppio conteggio

Un evento appartiene a **una sola** operazione (`usage_events.operationId`). Le relazioni «condiviso da» sono solo
riferimenti (`search_check_refs`: `searchId`, `checkId`) e non portano costo.

1. **Verifica condivisa.** Se 3 ricerche attendono la stessa verifica single-flight, il costo (messaggio WA,
   eventuale chiamata, token dell'agente che la compone) sta **solo** sull'`availability_check`, attribuito alla
   struttura verificata. Le 3 ricerche la referenziano, non la ricontano. Vale anche per la risposta riusata da
   ricerche nate dopo.
2. **Turni del giocatore che portano a un booking.** I turni (token LLM, trascrizioni, messaggi) restano
   inizialmente non attribuiti. Al `booking.committed` la `search` è attribuita alla **struttura vincitrice**.
   L'attribuzione è un campo dell'operazione, non una copia degli eventi.
3. **Ricerche senza esito** (annullate, scadute, nessuna disponibilità, perse in arbitraggio): `structureId = null`.
   Formano il **pool non attribuito**, riportato a parte e mai distribuito in automatico sulle strutture.
   Eventuale ripartizione è una politica commerciale futura (vista «what if»).
4. **Conversazioni libere.** Del gestore: attribuite alla sua struttura. Del giocatore: non attribuite.
5. **Notifica e conflitto.** `booking_notice` e `conflict` ereditano la struttura del booking. Il fallback
   telefonico della verifica resta nell'`availability_check`; la notifica di prenotazione non genera cascata per mancata risposta, quindi
   non produce chiamate di fallback. Se il provider rifiuta l'invio, il ripiego sugli altri canali (WhatsApp → Telegram → Email)
   registra il consumo nella stessa operazione e l'evento di audit `notification.channel_fallback`.
6. **Gestori con più strutture.** Si attribuisce alla struttura dell'oggetto (campo, slot, booking), non all'utente.
7. **Account.** `linking` e `verification`: struttura del gestore se l'utente è gestore, altrimenti non attribuite.

Controllo di coerenza (job notturno e test): `somma(costMicros per operazione) = somma(costMicros per evento)`,
e nessun `providerRef` compare in due operazioni.

## 6. Conversione in crediti del gestore

> **D19 (2026-11-02):** il contatore nell'header del gestore e `GET /api/gestore/consumption` sono **rimossi**.
> I crediti calcolati come sotto compaiono solo nel report admin. Le parti di questa sezione sul contatore del
> gestore sono superate.

Parametri: `CREDITS_PER_EUR` (crediti per euro di prezzo al gestore), `GESTORE_TRIAL_CREDITS` (plafond di prova,
es. 160), listino e `markup`.

```
crediti operazione = ceil( costMicros x markup / 1e6 x CREDITS_PER_EUR )   (calcolato sull'aggregato, non per evento)
consumati(gestore, periodo) = somma crediti delle operazioni con structureId in strutture del gestore
disponibili                 = plafond - consumati        (plafond = GESTORE_TRIAL_CREDITS in prova)
```

Uso dei crediti, **solo nel report admin**:

- sommano solo le operazioni con `dataMode` coerente col modo corrente;
- escludono i costi `missing`, che non diventano crediti;
- gli stati di abbonamento (UC22) non cambiano il calcolo, e raggiunto il plafond la demo non blocca il servizio.

Nessuna API per il gestore (D19). I crediti compaiono solo nel report admin.

## 7. Report admin

Route `/admin/report` (sessione admin con TOTP, stile Tavole). Dal #72 (D35) la pagina mostra **solo le sessioni** (sez. 12):

- intestazione con filtri **periodo** (oggi, 7 gg, 30 gg, intervallo), **canale** e **stato** (bloccata, in corso, chiusa);
- due tab: **Sessioni pertinenti** e **Sessioni non pertinenti**, ciascuno con il conteggio;
- sotto i tab, il numero di sessioni, il **prezzo presunto totale** e «Costi aggiornati il…» (ultimo giro di riconciliazione);
- una riga comprimibile per sessione (`aria-expanded`): data, ruolo e canale, stato, prezzo presunto (badge «Parziale» se manca qualche costo, «In valutazione» se la pertinenza non è ancora decisa); aperta mostra messaggi ricevuti, messaggi inviati e minuti di conversazione, e il pulsante **«Dettagli»**;
- «Dettagli» apre un dialog con il motivo dello stato e il **sommario** generato dall'assistente. Il testo dei messaggi non è mai mostrato (sez. 8);
- tab **«Per struttura»** (D61, Trello #115; `vista=strutture`, solo filtro periodo; `GET /admin/api/report/structures`): una riga per struttura con **Struttura, Prenotazioni** (BOOKED create nel periodo), **Costo AI giocatori** (OpenAI delle operazioni dei giocatori), **WhatsApp · messaggi**, **WhatsApp · template** (inviati fuori dalla finestra di 24 ore) e **Totale**, in euro; ultima riga **«Non attribuito»** (costi di operazioni senza struttura, per esempio ricerche non finite in una prenotazione); totali a piè di tabella; vuoto «Nessun costo nel periodo.». I costi **mancanti** (evento `missing` senza costo reale) **non sono sommati**: contano solo gli eventi con costo reale o presenti. Il costo AI del gestore non è in questa vista;
- **Listino prezzi**: collegamento secondario (stessa pagina, vista `listino`) con le versioni di listino, fonte e valuta, e una riga con il numero di record Telnyx non abbinati (sez. 3.1).

Le viste precedenti (Riepilogo per struttura, Per prenotazione, Casi d'uso, Operazioni e dettaglio, Non attribuiti, Qualità del dato), le pagine
dettaglio operazione e ciclo, i filtri struttura e moltiplicatore e il link «Report consumi» dalla scheda struttura sono **rimossi dal web**.

API admin (tutte autenticate, paginate dove serve):

| Endpoint | Uso |
|---|---|
| `GET /admin/api/report/sessions?pertinenza=pertinenti\|non-pertinenti&stato=bloccata\|in-corso\|chiusa&channel&from&to&dataMode&cursor&limit` | elenco delle sessioni di un tab (più recenti prima, cursore `ISO\|id`, 50 per pagina, massimo 100). Risponde `items`, `nextCursor`, `idleMinutes` e, solo sulla prima pagina, `counts` (`relevant` include le `pending`, `notRelevant`), `totalCostMicros`, `totalPartial`, `costsUpdatedAt` |
| `GET /admin/api/report/sessions/:id/explanation` | «Dettagli»: stato, motivo di blocco o di chiusura, sommario e sua origine (`llm` o `fallback`). **Ogni apertura è registrata in `events_audit`** (`report.session_explanation`, con operatore e origine) |
| `POST /admin/api/report/reconcile` | giro manuale di riconciliazione Telnyx (sez. 3.1), audit `report.reconcile` |
| `GET /admin/api/report/price-list` | versioni di listino, markup e crediti, più `unmatchedCostRecords` |
| `GET /admin/api/report/quality` | eventi `missing`, eventi senza contesto, `unmatchedCostRecords` per tipo, riconciliazione operazioni/eventi |

**Ancora nel server, ma senza schermata** (restano un altro rilascio, poi si tolgono): `/report/summary`, `/report/operations`, `/report/operations/:id`,
`/report/unattributed`, `/report/cycles`, `/report/cycles/:searchId`, `/report/use-cases` e l'**export CSV** `/report/export.csv` (livelli operation, event, cycle; separatore `;`, UTF-8 con BOM,
importi in euro con 6 decimali). Il CSV non ha dati personali e ogni esportazione è nell'audit (`report.export`). La sez. 11 descrive il contratto di questi endpoint, non più le schermate.

Gli aggregati sono calcolati da query su `agent_sessions`, `operations` e `usage_events` a ogni richiesta (nessuna materializzazione). Nessun endpoint di scrittura sui consumi.

## 8. Privacy e conservazione

Contratto aggiornato con il #72 (D35, che rispetta D28).

- **Non si salva**: audio, contenuto dei prompt/risposte del modello, numeri di telefono nei report (negli eventi solo
  `userId`/`structureId`), il testo dei messaggi **nelle tabelle di consumo e di sessione**. Il testo delle chat esiste già
  in `chat_messages` (serve alla conversazione) e D28 lo cancella all'orario della partita o con `/nuova`; il report non lo legge né lo copia.
- **Il classificatore legge il testo dell'utente.** Per decidere la pertinenza e scrivere il sommario (sez. 12), il servizio legge i **soli messaggi scritti dall'utente**
  (non le risposte dell'assistente) e li manda a OpenAI (`store: false`: la risposta non viene salvata come oggetto recuperabile; resta la conservazione standard di OpenAI per il controllo degli abusi, salvo accordo di zero data retention). Prima dell'invio email e telefoni sono mascherati
  e il testo è troncato (500 caratteri a messaggio, 6000 in tutto, ultimi 40 messaggi). Per le **chiamate vocali** la trascrizione è letta da Telnyx
  (`/v2/ai/conversations/{id}/messages`) **in memoria** a fine telefonata e mai salvata. La valutazione gira **prima** della pulizia D28, che altrimenti cancellerebbe il testo.
- **Cosa resta**: la **pertinenza** (`pending | relevant | not_relevant`) e un **sommario** di al massimo 400 caratteri, in terza persona, **senza citazioni né parafrasi
  letterali e senza dati personali** (il prompt lo vieta; in uscita un filtro maschera email e telefoni e tronca). Il sommario descrive a grandi linee che cosa voleva l'utente e come è andata.
- L'admin **non vede mai** le trascrizioni né il testo dei messaggi: solo il sommario, nel dialog «Dettagli». **Ogni apertura è tracciata** in `events_audit` (`report.session_explanation`).
- **Eliminazione dell'account**: le sessioni dell'utente si chiudono e si scollegano (`userId` nullo), il sommario si azzera; contatori e quantità restano. Una chat senza utente non si classifica più.
- Si salvano: identificativi tecnici, quantità, modello, versione di listino, `providerRef`, esito, contatori di messaggi, tempi. `providerRef`
  non contiene dati personali; i log non riportano `userId` in chiaro oltre l'id interno.
- Le operazioni hanno un'etichetta di sintesi generata dal sistema (es. «Verifica disponibilità - Campo 2 - 20:00»),
  mai derivata dal testo dell'utente.
- Accesso ai report: solo admin autenticato con secondo fattore. Il gestore non vede alcun contatore (D19).
- Esportazioni CSV: senza dati personali; l'accesso è tracciato nell'audit (`events_audit`).
- Conservazione: `REPORT_RETENTION_DAYS` ha default **90** in `server/src/config/parse.ts`, ma **oggi nessun codice la usa**: eventi,
  operazioni e sessioni non vengono eliminati né aggregati. (Questo documento diceva 395 giorni con aggregati mensili: non è mai stato implementato.)
  In staging i dati si azzerano con `db:reset` (vedi `04-architettura-ambienti.md`). L'eliminazione di un utente anonimizza `userId` in operazioni e sessioni ma conserva le quantità.
- `price_list`, `provider_cost_records` e le versioni non contengono dati personali e non scadono.
- L'informativa privacy (`web/src/copy/app.ts`, chiavi `legal.privacy.*`) dichiara l'analisi automatica delle conversazioni (#21).

## 9. Test di accettazione

| # | Scenario | Atteso |
|---|---|---|
| 1 | 3 ricerche di giocatori diversi attendono la stessa verifica single-flight | Un solo `availability_check`, un solo messaggio WA contato; costo sulla struttura verificata; le 3 ricerche lo referenziano; somma operazioni = somma eventi |
| 2 | Chiacchierata di un giocatore senza ricerca | Operazione `conversation_free`, esito `no_booking`, `structureId = null`, token OpenAI registrati; compare nel pool non attribuito |
| 3 | Chiacchierata del gestore | `conversation_free` attribuita alla sua struttura |
| 4 | Ricerca con verifica WA, booking, notifica | Operazioni `search`, `availability_check`, `booking_commit`, `booking_notice` collegate; `search` attribuita alla struttura vincitrice; token OpenAI reali da `response.usage` |
| 5 | Ricerca annullata (UC11) senza booking | `search` `not_completed`, nel pool non attribuito, non nei totali della struttura |
| 6 | Chiamata voce di fallback senza costo AI assistant esposto | Evento `call_seconds` valorizzato, evento costo assistant `missing` con `provider_not_exposed`; il totale mostra copertura < 100%; il dato non vale 0 |
| 7 | Cambio di `PRICE_LIST_FILE` | Nuova versione di listino; gli eventi precedenti mantengono `priceVersionId` e `costMicros`; i nuovi usano la nuova versione; il report «what if» ricalcola senza modificare lo storico |
| 8 | Chiamata a un provider senza `OperationContext` | Nasce `conversation_free`, warning loggato, evento registrato; il test fallisce se il warning compare in un flusso che doveva avere il contesto |
| 9 | Webhook duplicato (stesso `providerRef`) | Nessun secondo evento |
| 10 | Token cached/reasoning | `cached` conteggiato una sola volta (input - cached + cached a tariffa propria) |
| 11 | Messaggio di notifica fallito (`booking.notice.failed`) | `booking_notice` `not_completed`, costo comunque registrato e attribuito |
| 12 | Nessun contatore per il gestore (D19) | `GET /api/gestore/usage` e `/consumption` rispondono 404; nessuna schermata del gestore mostra consumi o crediti |
| 14 | Privacy | Nessuna colonna di `operations`/`usage_events` contiene testo di messaggi o audio; l'export CSV non ha dati personali |
| 15 | CSV | Torna con gli stessi totali della schermata di riepilogo, include `missing` e `priceVersionId` |

## 10. Env e configurazione

| Variabile | Uso |
|---|---|
| `PRICE_LIST_FILE` | JSON del listino (sez. 2.3) |
| `CREDITS_PER_EUR` | conversione prezzo gestore -> crediti |
| `GESTORE_TRIAL_CREDITS` | plafond di prova (es. 160) |
| `REPORT_MARKUP` | moltiplicatore predefinito (opzionale, altrimenti dal listino) |
| `REPORT_CONVERSATION_IDLE_MIN` | inattività per chiudere una `conversation_free` e una sessione chat (default 30) |
| `REPORT_RETENTION_DAYS` | default 90 nel codice; **non usata** (sez. 8) |
| `REPORT_USD_EUR_RATE` | cambio USD → EUR di partenza (default 0,92), sovrascritto dall'impostazione admin `usdEurRate` |
| `OPENAI_CLASSIFIER_MODEL` | modello del classificatore di pertinenza; senza valore usa `OPENAI_DELEGATION_MODEL` |
| `TELNYX_API_KEY` | anche per la riconciliazione dei costi (sez. 3.1) |
| `AGENT_NAME` | nome dell'agente (variabile di brand) |

## 11. Ciclo di prenotazione e casi d'uso (D18)

### 11.1 Il ciclo

Un ciclo è identificato dalla **ricerca** (`searchId`): una ricerca è un ciclo. Ne fanno parte, senza copiare né
spostare eventi:

| Membro | Come si lega | Modifica necessaria |
|---|---|---|
| operazione `search` | `operations.searchId = S` | già presente |
| conversazione che ha preparato la ricerca (UC02–04) | `conversation_free` chiusa a `no_booking` in `attachToSearch` (`server/src/agent/turn.ts`) | in quel punto impostare `parentOperationId` = operazione `search`. Si lega solo la conversazione aperta di quell'utente |
| verifiche **aperte** da S | `availability_check` con `operations.searchId = S` | `ensureCheck` (`server/src/domain/availability.ts`) riceve l'id della ricerca che la apre (`s.id` del chiamante) e lo passa a `openOp` |
| commit, avviso, conflitto | `booking_commit` / `booking_notice` / `conflict` delle prenotazioni con `bookings.searchId = S` | già presente |
| sostituzione dopo conflitto | `booking_commit` della nuova prenotazione con `operations.searchId = S`, figlio del `conflict` | già presente. La nuova prenotazione ha `bookings.searchId = null`: si lega tramite l'operazione, non la prenotazione |
| discendenti | qualunque operazione con `parentOperationId` dentro il ciclo, ricorsivamente | — |

Regola delle verifiche condivise (decisione dell'utente): il costo di una verifica single-flight va **per intero
alla ricerca che l'ha aperta**. Le ricerche che la riusano la mostrano come «verifica riusata» con costo 0 e la
contano nel numero di verifiche, ma non nel costo. La somma dei cicli resta uguale al costo reale.

Fuori dal ciclo, e mostrati a parte: conversazioni libere non sfociate in una ricerca (giocatore e gestore);
lavoro del gestore (`external_event`, `delegation`, `gestore_command`); account (`linking`, `verification`).
Restano visibili come righe «fuori ciclo» nella vista per caso d'uso.

### 11.2 Esito del ciclo

| Esito | Regola | Caso d'uso |
|---|---|---|
| Prenotata · prima scelta automatica | booking con trigger `auto_first_choice` | UC 06 · Caso A |
| Prenotata · automatica | trigger `auto_mode` | UC 30 · Automatica e disponibilità immediata |
| Prenotata · alternativa in scelta manuale | trigger `manual` | UC 08 · Caso C |
| Sostituita dopo conflitto | esiste un `conflict` con sostituzione | UC 17 · Conflitto |
| Nessuna disponibilità | ricerca senza booking chiusa con stato `NO_AVAILABILITY`: tutte le opzioni sono esaurite (nessuna in attesa o disponibile) e la ricerca non si riapre | UC 10 |
| Annullata dal giocatore | la prenotazione finale del ciclo è `CANCELLED` con `cancelled_by = player` e `cancel_reason = player` (il giocatore l'ha annullata dall'app o {conAgent} prima della partita) | UC 12 |
| Cambiata o interrotta | ricerca `CANCELLED`, oppure prenotazione annullata dopo un conflitto (conflitto `declined`) | UC 11 · UC 17 |
| In corso | `SEARCHING` / `OPTIONS_AVAILABLE` (ricerca attiva: almeno un'opzione pendente o disponibile, o ancora senza opzioni) | UC 05 |

Indicatore aggiuntivo, non un esito: **«persa in arbitraggio»** (UC 07 · Caso B FIFO, UC 09 · Caso D conferme
simultanee). Vale quando almeno un'opzione del ciclo è finita `lost`.

### 11.3 Voci di costo per caso d'uso

Ogni `usage_event` di un ciclo cade in **una sola** voce:

| Voce | Regola sull'evento | UC |
|---|---|---|
| Richiesta e riepilogo | eventi della conversazione legata, più gli eventi della `search` con `occurredAt <= searches.createdAt` (turni spostati all'avvio, trascrizioni) | UC 02, 03, 04 |
| Ricerca in corso | altri eventi della `search` (turni durante la ricerca, risposte Sì/No del giocatore alle alternative, notifiche di opzione disponibile o persa, ricerca esaurita) | UC 05, 08, 10, 11 |
| Verifica anonima · senza risposta | eventi non voce delle verifiche aperte dal ciclo, con verifica scaduta o annullata | UC 13 |
| Verifica · Sì | come sopra, con risposta `yes` | UC 14 |
| Verifica · No e intervallo occupato | come sopra, con risposta `no` | UC 15 |
| Telefonata di fallback | eventi del provider voce nelle verifiche del ciclo | UC 35 |
| Conferma al giocatore | eventi del `booking_commit` (non sostitutivo) | UC 06 / 08 / 30 |
| Avviso al gestore | eventi del `booking_notice` (non sostitutivo), inclusa la chiamata di avviso | UC 20, 21 |
| Conflitto e alternative | eventi del `conflict` e di tutti i suoi discendenti (commit e avviso sostitutivi) | UC 17 |

Le voci della verifica riportano anche la ripartizione per **canale** della verifica: WhatsApp, Telegram, PWA, voce.

### 11.4 Viste admin (superate dal #72)

> Dal #72 (D35) queste viste non esistono più nel web; restano gli endpoint e il CSV `level=cycle` (sez. 7). Il testo che segue è il contratto di quegli endpoint.

Le viste stanno in `/admin/report`, accanto a quelle esistenti, con gli stessi filtri: periodo, dati demo o reali,
canale.

1. **Per prenotazione.** Una riga per ciclo con:
   - data della ricerca, esito (11.2) e flag «persa in arbitraggio»;
   - struttura finale (solo come etichetta);
   - costo totale;
   - una colonna per voce (11.3);
   - numero di verifiche aperte e riusate;
   - copertura del costo (un `missing` non vale 0).
   Ordinata per data.
2. **Dettaglio ciclo.** L'albero delle operazioni del ciclo con gli eventi raggruppati per voce, in ordine di tempo,
   più le verifiche riusate come riferimento.
3. **Per caso d'uso.** Due tabelle:
   - **per voce:** cicli in cui compare, costo totale, medio per ciclo, mediano, minimo e massimo, copertura;
   - **per esito:** numero di cicli, costo medio e mediano del ciclo intero, costo medio per voce.
   In fondo, le righe «fuori ciclo» (11.1), con numero di operazioni e costo. Sotto, separata, la riga `other_cycles` (operazioni di cicli non in questa vista): non fa parte del «fuori ciclo» di 11.1 e non rientra nel suo totale. Segue la riga di riconciliazione con il conteggio degli eventi `missing` del periodo.
4. **Export CSV** con `level=cycle`: una riga per ciclo e le stesse colonne della vista 1. Il formato è quello della
   sez. 7, punto 8.

API admin (sola lettura, paginate, stessi parametri di filtro di sez. 7):

| Endpoint | Uso |
|---|---|
| `GET /admin/api/report/cycles?from&to&dataMode&outcome&cursor` | vista 1 |
| `GET /admin/api/report/cycles/:searchId` | vista 2 |
| `GET /admin/api/report/use-cases?from&to&dataMode` | vista 3 |
| `GET /admin/api/report/export.csv?level=cycle&...` | vista 4 |

Il periodo filtra sulla data di creazione della ricerca, così il ciclo resta intero anche se finisce dopo.

Gli endpoint ricalcolano l'intero periodo a ogni richiesta (nessuna materializzazione): va bene per la demo.

Due riconciliazioni, distinte:

1. **Cicli in vista.** Somma delle voci = totale del ciclo. Un ciclo contiene tutte le sue operazioni, ovunque cadano nel tempo (la ricerca decide il periodo).
2. **Operazioni iniziate nel periodo.** «fuori ciclo» + operazioni dei cicli in vista iniziate nel periodo + `other_cycles` = costo degli eventi delle operazioni iniziate nel periodo. `other_cycles` raccoglie le operazioni di cicli non in questa vista: ricerca creata prima o dopo il periodo (per esempio la conversazione delle 23:50 con la ricerca delle 00:05) o ciclo scartato dal filtro canale. `/report/use-cases` espone i tre addendi, il totale del periodo (query indipendente) e la differenza in `reconciliation`.

Non vale «somma dei cicli + fuori ciclo = totale del periodo»: un ciclo include operazioni fuori periodo.

### 11.5 Test di accettazione

| # | Scenario | Atteso |
|---|---|---|
| C1 | Bozza in chat in 3 turni, autorizzazione, verifica WA con Sì, prenotazione automatica della prima scelta | Un ciclo con esito UC 06, voci valorizzate: richiesta e riepilogo, verifica Sì, conferma al giocatore, avviso al gestore. Somma delle voci = totale del ciclo |
| C2 | 3 ricerche sulla stessa verifica | Il costo della verifica sta solo sul ciclo che l'ha aperta. Gli altri 2 la mostrano come riusata a costo 0. Somma dei 3 cicli = costo reale |
| C3 | Conflitto e sostituzione su un'altra struttura | Un solo ciclo con esito «Sostituita». La voce conflitto comprende commit e avviso sostitutivi. Il ciclo non si spezza tra le due strutture |
| C4 | Verifica senza risposta, poi chiamata di fallback | La parte voce va su «Telefonata di fallback», il messaggio iniziale su «Verifica anonima · senza risposta» |
| C5 | Ricerca annullata | Esito UC 11, i costi della richiesta compresi |
| C6 | Chiacchierata del giocatore senza ricerca | Non compare tra i cicli, ma nelle righe «fuori ciclo» |
| C7 | CSV `level=cycle` | Stessi totali della vista per prenotazione |

## 12. Sessioni (D35, Trello #72)

Unità del report admin: **una sessione dell'utente con l'agente**. Tabella `agent_sessions` (codice: `server/src/agent/sessions.ts`, classificazione in `agent/classify.ts`).
Una sessione **non è un'operazione**: raccoglie i consumi con `usage_events.sessionId`, anche quando una `conversation_free` si chiude perché parte una ricerca e i consumi passano alla `search`.

### 12.1 Definizioni

| Tipo | Che cos'è |
|---|---|
| Chat | i messaggi di una conversazione senza un vuoto oltre `REPORT_CONVERSATION_IDLE_MIN` (30 min). Chiude per inattività (`idle`, fine = ultima attività), con `/nuova` (`reset`), con la pulizia D28 (`cleanup`) o se la conversazione passa a un altro utente o ruolo. Un messaggio dopo la scadenza apre una sessione nuova |
| Voce | una chiamata, da `call.initiated` (o dalla composizione, per le chiamate che facciamo noi) a `call.hangup`. Una chiamata senza hangup da oltre 3 ore è considerata finita |

Campi: tipo, conversazione, utente e ruolo, canale, struttura, `dataMode`; per la voce `callControlId`, `telnyxSessionId`, direzione, `talkSeconds`;
tempi (`startedAt`, `lastActivityAt`, `endedAt`, `endReason`); contatori `messagesIn`/`messagesOut`; blocco (`blockedAt`, `blockReason`); pertinenza e sommario. **Mai il testo dei messaggi.**
I contatori della voce vengono dalla trascrizione Telnyx, letta a fine chiamata.

### 12.2 Stato

In ordine di priorità:

1. **Bloccata**: l'agente ha smesso di rispondere. Motivi (`blockReason`): `rate_limit_hour` e `rate_limit_day` (tetti `AGENT_TURNS_PER_HOUR`/`DAY`), `agent_error` (il turno del modello è fallito), `voice_start_failed` (l'assistente vocale non è partito), `voice_max_duration` (chiamata chiusa da noi alla durata massima). Un turno successivo ammesso **cancella** il blocco.
2. **In corso**: `endedAt` nullo.
3. **Chiusa**: altrimenti.

### 12.3 Prezzo presunto

Somma in EUR del **costo effettivo** (sez. 2.2) degli `usage_events` della sessione, **senza markup**. Esclude il classificatore (operazione `session_review`, senza `sessionId`) e le notifiche asincrone
dell'outbox. Se un evento è `missing` e non riconciliato, la somma è **parziale** e la riga mostra «Parziale». Il totale sopra l'elenco segue le stesse regole.

### 12.4 Minuti

Chat: dalla prima all'ultima attività, arrotondati per eccesso, minimo 1. Voce: secondi di conversazione (`talkSeconds`), sostituiti dai secondi fatturati dopo la riconciliazione (sez. 3.1).

### 12.5 Pertinenza

Giudicata **solo sui messaggi scritti dall'utente**, mai sull'esito né sulle risposte dell'assistente. Valori: `pending` (si vede nei Pertinenti con «In valutazione»), `relevant`, `not_relevant`.

- **Pertinente** se almeno una richiesta riguarda prenotare, cercare o gestire una partita, un campo o una prenotazione; l'account o la registrazione; per il gestore, la sua struttura e le sue prenotazioni. Nel dubbio, pertinente.
- **Senza chiamare il modello**: sessioni con soli tocchi di pulsante, risposte secche a una proposta («1», «sì», «ok», «no», «annulla»…) o nessun messaggio → pertinenti. Una sessione mista è pertinente se contiene un tocco, una risposta secca o un'operazione avviata (ricerca, prenotazione, comando): il modello scrive allora solo il sommario.
- Le **chiamate in uscita** che facciamo noi sono pertinenti per definizione.
- **Quando gira.** Messaggio scritto: job `session-classify`, con debounce di 60 s per sessione, incrementale (rivaluta solo se c'è testo nuovo). Alla chiusura, `finalizeSession` gira **prima** di `/nuova` e della pulizia D28, quindi prima che il testo sparisca (con `cleanup` si aspetta il modello; con `/nuova` l'utente non aspetta). Voce: a fine chiamata, con la trascrizione in memoria.
- **Ripiego.** Se il modello non risponde a sessione chiusa, la sessione è pertinente senza sommario (`explanationSource = fallback`). Lo sweep (`session-cleanup-sweep`) rende pertinenti per regola le sessioni chiuse da oltre **35 minuti** ancora `pending`.
- **Sommario** (`explanation`, `explanationSource` = `llm` | `fallback`): sez. 8. Chiamata `session_review` con modello `OPENAI_CLASSIFIER_MODEL`, uscita strutturata `{pertinent, summary}`, misurata ma mai attribuita alla sessione.
- Il dialog «Dettagli» mostra il sommario; senza sommario, un testo deterministico costruito dallo stato e dal motivo (blocco o chiusura).

### 12.6 Test di accettazione

| # | Scenario | Atteso |
|---|---|---|
| S1 | Chat con un vuoto di oltre 30 minuti | Due sessioni; la prima chiusa `idle` con fine all'ultima attività |
| S2 | Superamento del tetto orario di messaggi | Sessione «Bloccata» (`rate_limit_hour`); un turno ammesso poi la sblocca |
| S3 | Sessione con soli tocchi di pulsante | Pertinente, nessuna chiamata al modello |
| S4 | Chiacchiere senza attinenza | Non pertinente; il sommario non cita i messaggi né contiene email o telefoni |
| S5 | `/nuova` o pulizia D28 con testo non ancora valutato | La valutazione avviene prima che il testo sparisca |
| S6 | Chiamata in ingresso | Sessione vocale con minuti e conteggi dalla trascrizione, stima poi sostituita dal costo reale |
| S7 | Apertura di «Dettagli» | Una riga `report.session_explanation` nell'audit; nessun testo dei messaggi nella risposta |
| S8 | Eliminazione dell'account | Sessioni senza utente, sommario azzerato |
| S9 | Giro di riconciliazione ripetuto | Nessuna differenza; record non abbinati contati in `/report/quality` |
