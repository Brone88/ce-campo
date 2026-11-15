# 01 · Flusso di ricerca, verifica e prenotazione

**Versione:** 2026-11-01 (deriva da «Specifica operativa» del 2026-10-25, in `archivio/`)
**Fonti:** il Figma `29:223` (UC01–UC17, UC23, UC28–UC36) prevale. Le decisioni in `00-decisioni.md` prevalgono su questo testo.
**Nomi:** «Orietta» e «C'è Campo» sono i valori attuali di `AGENT_NAME` e `BRAND_SERVICE_NAME`.

### Modifiche rispetto alla versione del 25/10

- **Raggio:** 0–48 km, da UC04 (D11).
- **Riepilogo prima dell'invio:** sempre presente; con `FEATURE_SEARCH_RECAP` è modificabile oppure in sola lettura (D3, UC03).
- **Ricerche attive:** una sola per giocatore (D6, UC11).
- **Canale telefonico del giocatore:** non è un canale d'accesso. Il giocatore usa PWA, WhatsApp, Telegram, Email e Web Push (D4, D14).
- **Verifica senza risposta:** dopo `GESTORE_CHECK_FALLBACK_MINUTES` parte una chiamata di fallback al gestore, nelle fasce consentite (D2, UC34).
- **Gestore:** dettagli in `03-gestore.md`.

### Componenti e stati nel Figma

| Stato logico | Card `Risultato / …` |
|---|---|
| verifica in corso | `pending` |
| disponibile, non riservato | `available` |
| prenotato | `booked` |
| non disponibile | `unavailable` |
| assegnato ad altri | `lost` |
| occupazione esterna | `external` |
| conflitto | `conflict` |

## 0. Decisioni vincolanti e regole NON più valide

1. **Due fonti di disponibilità:** (A) slot affidati esplicitamente a Orietta, già liberi e prenotabili senza verifica; (B) slot ordinari la cui disponibilità è certificata dal gestore con un SÌ anonimo.
2. La verifica di uno slot ordinario **non è una prenotazione**, non lo riserva al giocatore e non impegna lo slot verso la struttura. Il gestore conserva la facoltà di ricevere prenotazioni esterne, ma **deve comunicarle immediatamente** a Orietta.
3. La stessa risposta positiva viene condivisa con **tutte le ricerche attive** che includono il medesimo campo e intervallo. Non inviare richieste duplicate per lo stesso slot mentre una verifica identica è già in corso.
4. **Profilo giocatore:** elenco completo dei campi ordinato per preferenza; esclusioni categoriche; preferenza predefinita per prenotazione automatica oppure scelta manuale. La singola ricerca può sovrascrivere i valori del profilo senza modificarlo.
5. **Ricerca parallela:** verificare tutte le strutture/campi eleggibili nella ricerca, per i quali non esiste un'informazione sufficiente. Le risposte positive arrivano progressivamente. Non tornare alla sequenza rigida campo-per-campo.
6. **Prenotazione automatica ON:** il *primo slot positivamente disponibile e concretamente assegnabile* fra i campi ammessi viene prenotato automaticamente, anche se non è il preferito. È un vantaggio competitivo con lo svantaggio esplicitamente accettato dall'utente.
7. **Prenotazione automatica OFF / manuale:** se arriva una disponibilità sul **primo campo effettivamente presente nella lista filtrata** per quella ricerca, Orietta prenota automaticamente. Per gli altri propone **«Vuoi prenotare? Sì / No»**: il primo giocatore che conferma ottiene il campo.
8. Se diversi giocatori hanno lo stesso slot come prima preferenza, la priorità di assegnazione automatica è **FIFO per data/ordine di creazione della richiesta**, purché ciascuna sia ancora eleggibile. A parità di evento, processare i candidati automatici di prima scelta prima di esporre la disponibilità ai click manuali.
9. **Niente timer di scelta, hold o opzioni esclusive:** un SÌ è un'informazione condivisa; finché non viene perfezionata una prenotazione, lo slot può essere assegnato da un'altra ricerca o occupato esternamente. Non reintrodurre countdown di selezione, prenotazioni provvisorie o scadenze arbitrarie per costringere il giocatore a scegliere.
10. **Prenotazione atomica e unica:** dopo il commit uno slot/intervallo non può essere prenotato due volte e una ricerca non può generare due prenotazioni.
11. **Dopo il commit**, notificare il gestore attraverso **il solo canale preferito configurato** (WhatsApp, Telegram o telefonata). Notifica con dettagli della prenotazione e dati essenziali dell'intestatario. **Nessuna approvazione preventiva e nessuna presa visione obbligatoria.**
12. La notifica testuale ha **una sola azione**: «Segnala variazione/intervenuta occupazione esterna». Il silenzio del gestore non è un rifiuto; il booking resta valido. Per il canale telefonico, fare un primo tentativo e **riprovare a intervalli regolari solo se nessuno risponde**, con limite operativo ed escalation di errore (niente chiamate infinite).
13. Una segnalazione di conflitto dopo la prenotazione comporta apertura di incidente, blocco di nuove assegnazioni incompatibili, avviso tempestivo al giocatore e proposta di soluzione; **mai cancellazione silenziosa**.
14. **Slot delegati a Orietta:** dopo esplicito passaggio di consegne di disponibilità *effettivamente libera*, Orietta prenota senza chiedere il SÌ al gestore; la notifica di avvenuta prenotazione è informativa. Il gestore non deve assegnare dall'esterno slot delegati senza aggiornare prima il calendario.
15. Non sostituire queste regole con vecchie «modalità assistito/controllato/autonomo» di struttura, ACK via spunte blu WhatsApp, cascata obbligatoria di canali, o conferma del gestore per ogni prenotazione.

## 1. Attori, dati e canali

**Giocatore:** account verificato secondo `02-giocatore-identita-canali.md`; profilo, lista ordinata, esclusioni, scelta automatico/manuale; può scrivere o dettare all'agente o usare form e widget interattivi. Canali: PWA (con Web Push), WhatsApp, Telegram, Email. **Nessuna telefonia per il giocatore.** Identità unificata tra canali. Senza verifiche complete può chiedere informazioni ma non inviare una ricerca (UC01 «Completa il tuo accesso»).

**Gestore:** account autorizzato per una o più strutture; può usare calendario, chat/app, WhatsApp, Telegram, telefono. Configura il **canale preferito per le notifiche di booking** e i dati di recapito verificati/collegati. Può indicare contatti/orari di reperibilità per il canale; fuori orario mostrare eventuale rischio di non risposta. Le richieste di disponibilità sono **anonime**: niente dati del giocatore prima dell'effettiva assegnazione.

**Struttura/campo:** identificativi stabili, sport e capienza (es. 5/7/8/9/11), indoor/outdoor, ubicazione, prezzo per 90 minuti, eventuali chiusure, occupazioni, disponibilità verificate, deleghe AI. Orario esatto e durata **90 minuti fissi**, salvo esplicito cambiamento futuro dei requisiti.

**Calendario centrale:** fonte autorevole per gli stati *conosciuti dal sistema*, non promessa che conosca prenotazioni esterne non comunicate.

## 2. Profilo e costruzione della ricerca

### 2.1 Preferenze persistenti

- Mostrare nel profilo **tutti i campi censiti** e pertinenti al catalogo, con ordine stabile personalizzato (trascinamento, controlli accessibili, comandi in chat), e **esclusione assoluta** del singolo campo/struttura.
- Conservare l'ordine globale anche se alcuni campi non sono temporaneamente eleggibili; l'applicazione dei filtri **nasconde** ma non riordina il catalogo globale.
- Preferenza `automaticBookingDefault` (boolean): ON = primo SÌ utile tra le strutture filtrate; OFF = automatica soltanto la prima preferenza filtrata, le altre richiedono click SÌ.
- Preferenze ulteriori (raggio 0–48 km, indoor/outdoor, prezzo massimo, posizione) forniscono i default (UC29 «Filtri predefiniti»). **Non retroagiscono sulle ricerche già inviate.**
- Lista globale A, B, C, D con A fuori raggio e B escluso: la ricerca contiene C, D e C è `effectiveFirstChoice` (UC29 Stato 3).

### 2.2 Snapshot della richiesta

- Al momento dell'invio creare una **fotografia immutabile** di parametri, ordinamento filtrato, esclusioni, prezzo massimo/condizioni e modalità automatica/manuale.
- Filtrare **prima** per criteri correnti ed esclusioni; mantenere l'ordine relativo della lista globale. Il primo campo della **lista risultante** è `effectiveFirstChoice`.
- Se il giocatore cambia prezzo, ora, data, sport o lista dopo aver inviato la ricerca, creare una nuova ricerca (o nuova versione esplicita), non mutare silenziosamente una richiesta già inoltrata; non alterare prenotazioni concluse.
- Le richieste vaghe espresse in linguaggio naturale sono consentite; Orietta chiede solo i dettagli davvero mancanti **prima** di chiedere disponibilità/prenotare. Orari/prezzi alternativi richiedono autorizzazione specifica.
- La ricerca può essere avviata da form (UC04) oppure chat o dettatura (UC02), e l'agente può rispondere con **widget interattivi** equivalenti agli input strutturati.
- **Riepilogo e autorizzazione (UC03):** prima dell'invio il giocatore vede la modalità ereditata dal profilo, la lista filtrata con «Prima preferenza effettiva» e le alternative, e autorizza con «Autorizza e avvia la ricerca».
  - `FEATURE_SEARCH_RECAP=true`: la modalità può cambiare solo per questa ricerca («Solo per questa ricerca · il profilo non cambia»); «Salva come predefinito» è l'unico modo esplicito per aggiornare il profilo; «Modifica» riapre il modulo.
  - `FEATURE_SEARCH_RECAP=false`: lo stesso riepilogo, in sola lettura e costruito dalle preferenze, con il solo comando di autorizzazione.
- **Una sola ricerca attiva per giocatore.** Per cambiare orario o vincoli: «Interrompi e prepara nuova richiesta» oppure «Mantieni la ricerca attuale» (UC11). La ricerca interrotta non può più generare prenotazioni.

## 3. Stati e disponibilità

Separare almeno questi concetti (nomi indicativi):

| Entità | Stato logico | Significato |
|---|---|---|
| Slot | `UNKNOWN` | Nessuna informazione affidabile, chiedere al gestore |
| Verifica | `CHECKING` | Verifica anonima già in corso, condivisibile |
| Slot | `VERIFIED_FREE` | Gestore ha detto SÌ: libero al momento della verifica, **non riservato** |
| Slot | `EXTERNAL_BUSY` / `CLOSED` | Occupazione/chiusura comunicata dal gestore |
| Slot | `DELEGATED_FREE` | Gestore ha affidato a Orietta un intervallo verificato libero |
| Prenotazione | `BOOKED` | Unica assegnazione conclusa nel sistema |
| Prenotazione | `CONFLICT_REPORTED` | Gestore segnala occupazione esterna incompatibile: richiede gestione incidente |
| Ricerca | `SEARCHING`, `OPTIONS_AVAILABLE`, `COMPLETED`, `CANCELLED` | Stato del percorso del giocatore |

**Nessuna `HELD` o `TEMP_RESERVED`.** Il SÌ non crea una prenotazione. Registrare orario e origine della verifica per trasparenza/audit. Non impostare un countdown UI di validità del SÌ; la fonte può essere invalidata da booking/occupazione/chiusura/revoca. Se vengono introdotte in futuro politiche di freschezza del dato, devono essere una decisione di prodotto separata e non un timer di scelta del giocatore.

## 4. Verifiche parallele e condivisione delle risposte

1. Alla ricerca, per tutti i campi filtrati, controllare calendario centrale. Escludere occupati/chiusi e rispettare deleghe AI.
2. Per `DELEGATED_FREE`, produrre immediatamente disponibilità positiva senza interpellare il gestore.
3. Per uno slot con `VERIFIED_FREE` ancora non invalidato, riutilizzare l'informazione disponibile senza un'altra domanda per ogni giocatore.
4. Per `UNKNOWN`, inviare **una sola** verifica anonima per chiave canonica `(structureId, fieldId, startAt, endAt)` con canale di verifica configurato; se già `CHECKING`, far aderire la nuova ricerca alla richiesta in corso (`single-flight`).
5. Gestore risponde **SÌ** → segnare `VERIFIED_FREE`, aggiornare tutte le ricerche compatibili, lanciare la logica di assegnazione automatica e poi, se ancora libero, pubblicare la scheda SÌ/NO a quelli manuali.
6. Gestore risponde **NO** → non proporre lo slot. Se utile, chiedere il motivo e l'intervallo effettivamente occupato per aggiornare il calendario; nessuna divulgazione del giocatore.
7. Se arriva una prenotazione esterna comunicata tramite uno qualunque dei canali, invalidare immediatamente tutte le disponibilità incompatibili, aggiornare le ricerche e rimuovere pulsanti non più validi.
8. Risposte di verifiche obsolete, duplicate o arrivate dopo variazioni più recenti non devono riaprire campi già occupati: controllare versione/ordine eventi.

Il gestore è tenuto a notificare a Orietta le **prenotazioni esterne** anche dopo un SÌ, fino alla prenotazione conclusa. Può farlo via app/calendario, chat, WhatsApp, Telegram o voce.

## 5. Arbitraggio e assegnazione di un campo

### 5.1 Risposta positiva: chi può prenotare

Ogni SÌ riguarda un solo campo/intervallo, ma viene **condiviso con tutte le ricerche attive compatibili**. Il server applica questo ordine al momento della disponibilità:

1. **Priorità prima scelta:** ricerche ancora attive per le quali il campo è `effectiveFirstChoice`; prenotazione automatica in ordine FIFO di creazione della ricerca, se tutte le condizioni sono valide.
2. **Altre richieste con auto ON:** se non si è conclusa la prenotazione al punto 1, scegliere il candidato automaticamente eleggibile in base all'ordine deterministico degli eventi/ricerche. L'auto ON accetta il primo SÌ utile, anche se si tratta di una scelta inferiore.
3. **Altre richieste con auto OFF:** mostrare disponibilità con «Vuoi prenotare? SÌ / NO». Chi conferma per primo *e supera la transazione atomica* vince. Il NO rifiuta quella proposta per quella ricerca, senza bloccare lo slot per gli altri.

**Attenzione ai casi simultanei:** l'arbitraggio deve essere serializzato su campo/intervallo; il gestore può generare un SÌ mentre arrivano click manuali. Il commit di un booking è il solo evento che occupa il campo. Non promettere FIFO assoluto tra click manuali né permettere che una transazione eseguita dopo una prenotazione conclusa la sovrascriva.

### 5.2 Transazione atomica e propagazione

Prima di creare un `BOOKED` il backend rivalida **soltanto lo stato corrente nel suo calendario**, senza un secondo contatto col gestore: richiesta ancora aperta, campo ancora incluso, nessuna occupazione interna/esterna nota, nessuna prenotazione sovrapposta, nessun'altra prenotazione conclusa dalla stessa ricerca, prezzo/condizioni autorizzati.

- Commit atomico con protezione contro **sovrapposizione di intervalli**, non soltanto uguaglianza di orario; idempotenza delle richieste e dei callback.
- Inviare aggiornamento in tempo reale a tutte le altre ricerche interessate: slot ora occupato, eventuali schede/azioni non più valide.
- Fermare la ricerca conclusa e impedire altri booking dal medesimo intento.
- Nessun hold preventivo e nessun timer di scelta; l'utente può cliccare più tardi, ma il campo può nel frattempo non essere più disponibile.
- La possibilità che il gestore abbia accettato una prenotazione **esterna non comunicata** rimane un rischio operativo, non rilevabile da una transazione puramente interna.

### 5.3 Notifica al giocatore dopo disponibilità

- **Auto ON**: al primo SÌ che produce un commit, comunicare immediatamente «Prenotazione effettuata» con nome campo, data, orario, prezzo e riepilogo; non chiedere SÌ/NO.
- **Auto OFF, prima scelta filtrata**: stesso comportamento automatico, anche senza toggle globale ON.
- **Auto OFF, alternativa**: notifica «[Struttura] ha risposto SÌ per [campo/orario]. Vuoi prenotare? SÌ / NO». Specificare «Non è riservato: potrebbe essere assegnato prima della tua risposta». Dopo SÌ, applicare la transazione e comunicare l'esito; dopo NO, continuare la ricerca.
- **Un campo prenotato da un altro utente** sparisce/risulta non disponibile nelle altre ricerche senza lasciare CTA funzionanti.

## 6. Notifica di avvenuta prenotazione al gestore

### 6.1 Contenuto e invio

**Inviare soltanto dopo il commit `BOOKED`**, a struttura assegnataria, **solo sul canale preferito** scelto nel profilo gestore:

- titolo «Prenotazione effettuata»;
- riferimento univoco prenotazione;
- struttura e campo;
- data, inizio/fine esatti (90 minuti);
- nome, cognome, numero di telefono del giocatore, esclusivamente dopo l'assegnazione e con adeguata informativa/privacy;
- unico comando eventuale: **«Segnala variazione da canali esterni»** (o «Segnala conflitto»).

Se la prenotazione è valida, il gestore **non deve fare nulla**. Non serve pulsante di presa visione, conferma SÌ o spunte blu. Lo stato di consegna/lettura dei messaggi può essere registrato per monitoraggio ma **non sblocca, conferma o annulla** il booking.

### 6.2 Politica per canale

- **WhatsApp:** messaggio interattivo con un'unica azione di segnalazione; template approvato se richiesto dalle regole della piattaforma, payload collegato al booking ID; webhook autenticato e idempotente.
- **Telegram:** messaggio con un solo pulsante inline «Segnala variazione»; collegare callback al booking ID; verificare mittente/struttura autorizzati.
- **Telefono:** **un tentativo iniziale** al numero configurato; Orietta legge i dati della prenotazione e chiede solo di segnalare eventuali variazioni (non una conferma di default). **Solo se nessuno risponde**, pianificare altri tentativi distanziati, fino a una soglia operativa configurabile e poi segnalare l'irraggiungibilità. Se il gestore risponde, considerare eseguita la chiamata informativa; una contestazione vocale avvia l'incidente.
- Nessuna cascata automatica WhatsApp → Telegram → telefono solo perché non si è premuto il pulsante. Errori tecnici di invio vanno loggati e portati all'attenzione operativa senza duplicare booking. Unica eccezione: se il provider **rifiuta** definitivamente un invio (`check.request` o `booking.notice`, messaggio mai consegnato), l'invio viene ritentato sugli altri canali attivi e verificati dello stesso gestore (una volta ciascuno, nell'ordine WhatsApp → Telegram → Email); il telefono non è mai destinazione di questo ripiego. Evento di audit `notification.channel_fallback`.
- Per slot **delegati a Orietta**, la notifica è **puramente informativa**: non richiede approvazione né presa visione; il gestore può comunque segnalare un'anomalia tramite i normali canali di comunicazione.

## 7. Gestore: delega esplicita di slot a Orietta

### 7.1 Attivazione

Canali gestore: comando chat/voce oppure interazione diretta col calendario.

Esempio: «Orietta, domani affidati il campo 7 dalle 18 alle 22:30». L'agente risolve struttura/campo/data/fascia, **mostra/elenca gli slot realmente liberi**, segnala collisioni ed eventuali ambiguità e chiede conferma della **modifica di delega** quando necessario. Il gestore non sta approvando singole prenotazioni ma autorizzando una politica di gestione futura.

- Delegare solo intervalli non già occupati; **non sovrascrivere** prenotazioni, chiusure e blocchi.
- Registrare attore, istante, intervallo e perimetro della delega; per ricorrenze, gestire singole eccezioni e collisioni.
- Durante la delega, slot liberi sono `DELEGATED_FREE` e prenotabili immediatamente.
- Il gestore deve consultare/aggiornare Orietta **prima** di assegnare esternamente un intervallo delegato.
- Revoca: cambia la gestione soltanto degli **slot futuri e ancora liberi**; non annulla booking già conclusi. Eventuali prenotazioni esterne o chiusure segnalate prevalgono sulla disponibilità delegata.
- Dove una fascia è delegata, le nuove ricerche non richiedono verifica anonima al gestore.

### 7.2 Azioni sul calendario

- Vista giorno/settimana per struttura e campo; stati visibili e distinguibili: sconosciuto/da verificare, libero verificato, affidato a Orietta, occupato/prenotato, chiuso, conflitto.
- Comando «Affida a Orietta» su singolo slot, selezione multipla, intervallo e ricorrenza opzionale; «Riprendi controllo» per liberi ancora delegati.
- Log delle modifiche, origine della prenotazione (C'è Campo / esterna), ricerca e correzione, canale preferito del gestore.
- Gli stessi comandi devono essere eseguibili via linguaggio naturale, con conferma esplicita per cambiamenti ambigui o massivi.

## 8. Incidenti, ritardi, responsabilità

**Conflitto segnalato dopo il booking:**

1. Registrare segnalazione con booking ID, mittente autorizzato, motivo e orario/eventuale intervallo esterno.
2. Segnalare `CONFLICT_REPORTED`, impedire nuove assegnazioni incompatibili, non cancellare autonomamente la prenotazione già comunicata.
3. Avvisare **immediatamente** il giocatore con messaggio trasparente: il gestore segnala una variazione non registrata prima della conferma.
4. Proporre alternative disponibili con nuova autorizzazione del giocatore; l'eventuale sostituzione **non è automatica**.
5. Tracciare l'esito, le notifiche, l'origine dell'errore e gli obblighi operativi della struttura.

**Scenario di risposta ritardata del giocatore:** gestore dice SÌ alle 15:00; l'utente manuale accetta alle 15:30. Non c'è alcuna riserva nello scarto temporale; prima del commit rivalidare il calendario interno. Se la struttura ha informato di una prenotazione esterna, impedire il booking. Se non lo ha fatto, il conflitto potrebbe emergere successivamente: gestirlo e comunicare la rettifica, senza attribuire automaticamente colpa al giocatore.

**Condizioni d'uso:** esplicitare obbligo del gestore di comunicare subito le prenotazioni esterne e, per slot delegati, di non accettarne senza aggiornamento preventivo. Spiegare al giocatore che una disponibilità non prenotata non è riservata e che l'assegnazione avviene al commit. Non dichiarare che una clausola esonera completamente C'è Campo da ogni responsabilità: sottoporre i termini a verifica legale/privacy prima del rilascio.

## 9. Eventi, dati e audit suggeriti (non nomi API vincolanti)

**Eventi logici:** `search.created`, `availability.check.requested`, `availability.check.answered`, `availability.invalidated`, `delegation.created`, `delegation.revoked`, `external.booking.recorded`, `booking.committed`, `booking.notice.requested`, `booking.notice.sent`, `booking.notice.failed`, `booking.notice.call.no_answer`, `booking.conflict.reported`, `booking.replacement.offered`, `booking.replaced`.

**Informazioni minime:**

- Richiesta: ID, utente, snapshot parametri e prezzi autorizzati, ordine filtrato e prima scelta effettiva, scelta automatica/manuale, data creazione, stato.
- Slot/intervallo: struttura, campo, `[startAt,endAt)`, versione e stato noto, origine aggiornamento, istante della dichiarazione e identificativo verifica/delega.
- Verifica: ID, chiave canonica slot, canale gestore, stato, timestamp, SÌ/NO, eventuale intervallo di occupazione/causale.
- Prenotazione: ID, richiesta, campo/intervallo, prezzo, autore/contesto, timestamp commit, stato/incidente.
- Notifica: booking ID, canale preferito al momento dell'invio, destinatario autorizzato, provider message/call ID, numero tentativi telefonici, esito consegna e callback contestazione.
- Audit: comandi gestore via chat/voce/app, modifiche calendario, revoche delega, eventi concorrenti e timestamp; minimizzazione dei dati personali e politiche di retention.

Integrazione con provider esistenti: adattare ai webhook Telnyx per WhatsApp/voce e al bot Telegram; nessun richiamo a Wazzup24 come provider futuro.

Ogni evento con costo di provider è collegato a un'operazione (`07-reportistica-consumi.md`).

## 10. Matrice dei casi di prova obbligatori

- [ ] Auto ON: seconda preferenza risponde per prima, si conclude booking su quella; prima preferenza risponde dopo e non genera seconda prenotazione.
- [ ] Auto OFF: primo campo della lista **filtrata** risponde SÌ → booking automatico.
- [ ] Auto OFF: alternativa risponde SÌ → widget/notifica SÌ/NO; premere NO non occupa nulla.
- [ ] Due manuali premono SÌ quasi contemporaneamente → un solo commit, l'altro riceve «non più disponibile».
- [ ] Più prime scelte concorrenti → FIFO tra ricerche attive ed eleggibili.
- [ ] Uno slot positivo serve tre ricerche attive → una sola verifica al gestore; propagazione dello stato a tutte.
- [ ] Il gestore segnala occupazione esterna dopo SÌ ma **prima** del commit → lo slot non è più selezionabile.
- [ ] Il gestore segnala occupazione esterna **dopo** il commit → apertura conflitto, comunicazione tempestiva, niente annullamento silenzioso.
- [ ] Click SÌ tardivo dopo trenta minuti → nessun timer di scelta; verifica solo calendario aggiornato; possibile successo o messaggio non disponibile.
- [ ] Slot delegato realmente libero → booking senza contatto al gestore; notifica informativa.
- [ ] Delega parziale/ricorrente non sovrascrive booking preesistenti; revoca non annulla booking.
- [ ] Slot delegato poi occupato esternamente e comunicato → non prenotabile; registro modifica e conflitto se già assegnato.
- [ ] Notifica gestore su canale preferito WhatsApp/Telegram: unico pulsante «Segnala variazione», nessun ACK.
- [ ] Notifica telefonica: risposta al primo tentativo → nessun richiamo; mancata risposta → retry distanziati e limitati; un booking solo.
- [ ] Nessuna risposta alle notifiche testuali → booking invariato, nessuna chiamata di sollecito automatica.
- [ ] Notifica al gestore inviata solo a struttura aggiudicataria e solo dopo commit, con dati personali minimi.
- [ ] Verifica anonima non comunica nome/telefono del giocatore.
- [ ] Modifica profilo dopo invio ricerca non cambia snapshot già inviato.
- [ ] Due slot con intervalli sovrapposti non possono essere assegnati allo stesso campo.
- [ ] Webhook/callback duplicati, risposte tardive e riconnessioni non producono doppie prenotazioni o notifica incoerente.
- [ ] Transazioni riuscite con notifiche fallite rimangono `BOOKED`; il problema di consegna viene registrato separatamente.
- [ ] Una sola ricerca attiva per giocatore; una seconda richiesta richiede di interrompere la prima (UC11).
- [ ] `FEATURE_SEARCH_RECAP=false`: riepilogo non modificabile; lo snapshot coincide con le preferenze del profilo.
- [ ] Verifica senza risposta oltre `GESTORE_CHECK_FALLBACK_MINUTES` → chiamata solo dentro le fasce consentite; fuori fascia rimandata alla prossima fascia.
- [ ] Richiesta 21:30–23:00 su un campo con assegnazione 21:00–22:30 → non disponibile (UC23).

## 11. Diagramma logico sintetico

```mermaid
flowchart TD
    A[Giocatore invia ricerca e snapshot preferenze] --> B[Filtri ed esclusioni, lista ordinata]
    B --> C[Verifica parallela dei campi eleggibili]
    C --> D{Slot affidato a Orietta?}
    D -- Sì --> F[Disponibilità immediata]
    D -- No --> E{Disponibilità già nota?}
    E -- No --> V[Verifica anonima condivisa col gestore]
    E -- Sì libero --> F
    E -- Occupato --> X[Non proporre]
    V -- Sì --> F
    V -- No --> X
    F --> G{Prima scelta filtrata?}
    G -- Sì --> H[Booking automatico con priorità FIFO]
    G -- No --> I{Auto ON?}
    I -- Sì --> H
    I -- No --> J[Mostra SÌ / NO al giocatore]
    J -- SÌ --> K[Prova commit atomico]
    J -- NO --> R[Continua ricerca]
    H --> K
    K --> L{Commit riuscito?}
    L -- No --> N[Invalida scheda e informa]
    L -- Sì --> M[Notifica giocatore e struttura]
    M --> P{Conflitto esterno segnalato?}
    P -- No --> Q[Booking concluso]
    P -- Sì --> T[Incidente, avviso e ricerca alternativa autorizzata]
```

## 12. Confini del lavoro

1. Prima di implementare, mappare la specifica all'architettura già esistente e indicare quali moduli sono interessati: profilo utente, motore ricerca/matching, calendario e deleghe, gestore, webhook canali, notifiche e audit.
2. Preservare tutte le regole già esistenti non contraddette da questo documento (identità/verifiche, cancellazioni, vincoli di prenotazione, durata fissa ecc.).
3. Non introdurre nuove modalità di prodotto o meccanismi di timer per «semplificare» la concorrenza.
4. Esplicitare eventuali impossibilità tecniche dei provider e proporre il minimo fallback necessario, senza modificare unilateralmente le regole di business.
5. Consegnare con test di concorrenza, idempotenza e casi di comunicazioni esterne tardive.
