# 01 · Flusso di ricerca, verifica e prenotazione

**Versione:** 2026-11-16 (verifiche e ricerca per struttura, Trello #45/#47; deriva da «Specifica operativa» del 2026-10-25, in `archivio/`)
**Fonti:** casi d'uso UC01–UC17, UC23, UC28–UC36 (`05-mappa-schermate.md`). Le decisioni in `00-decisioni.md` prevalgono su questo testo.
**Nomi:** «Il Joker» e «C'è Campo» sono i valori attuali di `AGENT_NAME` e `BRAND_SERVICE_NAME`.

### Modifiche rispetto alla versione del 25/10

- **Raggio:** 0–48 km, da UC04 (D11).
- **Riepilogo prima dell'invio:** sempre presente in chat (D3, UC03); ordine e selezione delle strutture si possono cambiare per questa sola ricerca. La ricerca su più strutture si fa solo in chat (D58).
- **Tab «Calendario» (D58):** prenotazione **one to one** su una struttura scelta dal giocatore, dal calendario per formato di quella struttura (D67: solo disponibile o non disponibile; si tocca solo un orario Disponibile). La ricerca ha `structureId`: solo i campi di quella struttura per il formato, senza raggio, ambiente, prezzo o preferenze; è la prima scelta e uno slot Disponibile si prenota subito; su un orario non Disponibile è rifiutata (`not_available`). Il gestore può spegnere il calendario (`calendar_hidden`).
- **Ricerche attive:** una sola per giocatore (D6, UC11).
- **Canale telefonico del giocatore:** non è un canale d'accesso (unica chiamata: il ripiego dello spostamento chiesto dal gestore, §8, D14). Il giocatore usa PWA, WhatsApp, Telegram, Email e Web Push (D4, D14).
- **Verifica senza risposta:** dopo `GESTORE_CHECK_FALLBACK_MINUTES` parte una chiamata di fallback al gestore, nelle fasce consentite (D2, UC34).
- **Gestore:** dettagli in `03-gestore.md`.
- **Struttura e formato (Trello #45/#47):** il giocatore vede una riga per struttura per il formato richiesto; il gestore riceve **una sola** domanda per (struttura, formato, orario) e, dopo il «Sì», dice quale campo è libero (D22).

### Componenti e stati

| Stato logico | Card `Risultato / …` |
|---|---|
| verifica in corso | `pending` |
| disponibile, non riservato | `available` |
| prenotato | `booked` |
| non disponibile (struttura chiusa: «Chiuso» o «Chiuso · motivo», derivato, D39) | `unavailable` |
| assegnato ad altri | `lost` |
| occupazione esterna | `external` |
| conflitto | `conflict` |

## 0. Decisioni vincolanti e regole NON più valide

1. **Due fonti di disponibilità:** (A) slot **Disponibili** (D44), già liberi e prenotabili senza verifica; (B) slot ordinari la cui disponibilità è certificata dal gestore con un SÌ anonimo.
2. La verifica di uno slot ordinario **non è una prenotazione**, non lo riserva al giocatore e non impegna lo slot verso la struttura. Il gestore conserva la facoltà di ricevere prenotazioni esterne, ma **deve comunicarle immediatamente** {alAgent}.
3. La stessa risposta positiva viene condivisa con **tutte le ricerche attive** che includono lo stesso campo e intervallo. Una verifica riguarda una **struttura e un formato** («hai un campo da calcio a 5 libero?»): non inviare richieste duplicate per la stessa chiave mentre una verifica identica è già in corso.
4. **Profilo giocatore:** elenco completo delle **strutture** ordinato per preferenza; esclusioni categoriche per struttura; preferenza predefinita per prenotazione automatica oppure scelta manuale. La singola ricerca può sovrascrivere i valori del profilo senza modificarlo.
5. **Ricerca parallela:** verificare tutte le strutture eleggibili nella ricerca, per le quali non esiste un'informazione sufficiente. Le risposte positive arrivano progressivamente. Non tornare alla sequenza rigida struttura-per-struttura.
6. **Prenotazione automatica ON:** il *primo slot positivamente disponibile e concretamente assegnabile* fra le strutture ammesse viene prenotato automaticamente, anche se non è la preferita. È un vantaggio competitivo con lo svantaggio esplicitamente accettato dall'utente.
7. **Prenotazione automatica OFF / manuale:** se arriva una disponibilità sulla **prima struttura effettivamente presente nella lista filtrata** per quella ricerca, {agentNameMid} prenota automaticamente: va bene **uno qualunque dei campi di quel formato** di quella struttura. Per le altre propone **«Vuoi prenotare? Sì / No»**, **una sola proposta per struttura**: il primo giocatore che conferma ottiene il campo.
8. Se diversi giocatori hanno lo stesso slot come prima preferenza, la priorità di assegnazione automatica è **FIFO per data/ordine di creazione della richiesta**, purché ciascuna sia ancora eleggibile. A parità di evento, processare i candidati automatici di prima scelta prima di esporre la disponibilità ai click manuali.
9. **Niente timer di scelta, hold o opzioni esclusive:** un SÌ è un'informazione condivisa; finché non viene perfezionata una prenotazione, lo slot può essere assegnato da un'altra ricerca o occupato esternamente. Non reintrodurre countdown di selezione, prenotazioni provvisorie o scadenze arbitrarie per costringere il giocatore a scegliere.
10. **Prenotazione atomica e unica:** dopo il commit uno slot/intervallo non può essere prenotato due volte e una ricerca non può generare due prenotazioni.
11. **Dopo il commit**, notificare il gestore attraverso **il solo canale preferito configurato** (WhatsApp, Telegram o telefonata). Notifica con dettagli della prenotazione e dati essenziali dell'intestatario. **Nessuna approvazione preventiva e nessuna presa visione obbligatoria.**
12. La notifica testuale non ha bottoni su WhatsApp e Telegram: «Se devi segnalare una variazione scrivimelo.» (in app resta l'azione «Segnala variazione/intervenuta occupazione esterna»). Il silenzio del gestore non è un rifiuto; il booking resta valido. Per il canale telefonico, fare un primo tentativo e **riprovare a intervalli regolari solo se nessuno risponde**, con limite operativo ed escalation di errore (niente chiamate infinite).
13. Una segnalazione di conflitto dopo la prenotazione (chiusura, prenotazione esterna, «altro» che impedisce di giocare) **annulla subito** la prenotazione (D27), blocca l'orario in calendario e avvisa tempestivamente il giocatore con il motivo; **mai cancellazione silenziosa**. Se la ricerca d'origine aveva altre strutture gli si offre di cercare un altro campo alla stessa ora (nuova ricerca). Un problema che non impedisce di giocare è un avviso (D25). Per le sole righe `CONFLICT_REPORTED` esistenti vale ancora il flusso con alternative autorizzate dal giocatore e, senza risposta, la chiusura all'orario della partita.
14. **Slot Disponibili (D44):** uno slot è «Disponibile» quando il gestore ha detto che è libero (un «Sì» a una verifica, «Segna disponibile», un orario liberato con `open`) o quando una disdetta o uno spostamento lo ha lasciato libero: {agentNameMid} lo prenota subito, senza chiedere il SÌ al gestore. La notifica di avvenuta prenotazione è quella normale (sezione 6). Il gestore non deve accettare dall'esterno un orario disponibile senza averlo prima registrato come occupazione o chiusura nel calendario.
15. Non sostituire queste regole con vecchie «modalità assistito/controllato/autonomo» di struttura, ACK via spunte blu WhatsApp, cascata obbligatoria di canali, o conferma del gestore per ogni prenotazione.
16. **Il formato è obbligatorio** in ogni ricerca (`football_type_required`): il giocatore vede le strutture con almeno un campo di quel formato e il gestore viene interpellato su quel formato (D22).

## 1. Attori, dati e canali

**Giocatore:** account verificato secondo `02-giocatore-identita-canali.md`; profilo, lista ordinata, esclusioni, scelta automatico/manuale; può scrivere o dettare all'agente o usare form e widget interattivi. Canali: PWA (con Web Push), WhatsApp, Telegram, Email. **Nessuna telefonia per il giocatore.** Identità unificata tra canali. Senza verifiche complete può chiedere informazioni ma non inviare una ricerca (UC01 «Completa il tuo accesso»).

**Gestore:** account autorizzato per una o più strutture (gestore e struttura sono 1:1: la verifica va al gestore della struttura); può usare calendario, chat/app, WhatsApp, Telegram, telefono. Configura il **canale preferito per le notifiche di booking** e i dati di recapito verificati/collegati. Può indicare contatti/orari di reperibilità per il canale; fuori orario mostrare eventuale rischio di non risposta. Le richieste di disponibilità sono **anonime**: niente dati del giocatore prima dell'effettiva assegnazione.

**Struttura/campo:** identificativi stabili, sport e capienza (es. 5/7/8/9/11), indoor/outdoor, ubicazione, prezzo per 90 minuti, eventuali chiusure, occupazioni, slot disponibili. Orario esatto e durata **90 minuti fissi**, salvo esplicito cambiamento futuro dei requisiti.

**Calendario centrale:** fonte autorevole per gli stati *conosciuti dal sistema*, non promessa che conosca prenotazioni esterne non comunicate.

## 2. Profilo e costruzione della ricerca

### 2.1 Preferenze persistenti

- Mostrare nel profilo **tutte le strutture censite** e pertinenti al catalogo, con ordine stabile personalizzato (trascinamento, controlli accessibili, comandi in chat), e **esclusione assoluta** della singola struttura. Le preferenze sono per **struttura** (`orderedStructureIds`, `excludedStructureIds`): un campo non si ordina né si esclude da solo. Le strutture mai ordinate dal giocatore seguono quelle ordinate, per nome.
- Conservare l'ordine globale anche se alcune strutture non sono temporaneamente eleggibili; l'applicazione dei filtri **nasconde** ma non riordina il catalogo globale.
- **Migrazione dalle preferenze per campo** (`0010_structure_search.sql`): una struttura prende la posizione del suo **primo campo** nell'ordine precedente; è esclusa **solo se erano esclusi tutti i suoi campi attivi**. Le ricerche in corso al momento della migrazione sono annullate (su staging).
- Preferenza `automaticBookingDefault` (boolean): ON = primo SÌ utile tra le strutture filtrate; OFF = automatica soltanto la prima preferenza filtrata, le altre richiedono click SÌ.
- Preferenze ulteriori (raggio 0–48 km, indoor/outdoor, prezzo massimo, posizione) forniscono i default (UC29 «Filtri predefiniti»). **Non retroagiscono sulle ricerche già inviate.**
- Lista globale A, B, C, D di strutture con A fuori raggio e B esclusa: la ricerca contiene C, D e C è `effectiveFirstChoice` (UC29 Stato 3).

### 2.2 Snapshot della richiesta

- Al momento dell'invio creare una **fotografia immutabile** di parametri, ordinamento filtrato, esclusioni, prezzo massimo/condizioni e modalità automatica/manuale.
- Lo snapshot è alla **versione 2**: `orderedStructures[]` (per ogni struttura: id, nome, posizione, campi ammessi, prezzo minimo e massimo, distanza), `globalOrder` e `excludedStructureIds` per struttura, `effectiveFirstChoiceStructureId`, più `orderedFields[]` con un elemento per campo delle strutture elencate (le alternative dei conflitti restano per campo).
- Filtrare **prima** per criteri correnti ed esclusioni; mantenere l'ordine relativo della lista globale. Una struttura entra nella lista se **almeno uno dei suoi campi** supera i filtri (formato, ambiente, prezzo per campo, raggio); il suo prezzo è l'intervallo di quei campi. La prima struttura della **lista risultante** è `effectiveFirstChoice`.
- Internamente la ricerca conserva **una opzione («gamba») per campo**, tutte con la posizione della loro struttura; giocatore, verifiche e arbitraggio ragionano sul gruppo (ricerca, struttura).
- Se il giocatore cambia prezzo, ora, data, sport o lista dopo aver inviato la ricerca, creare una nuova ricerca (o nuova versione esplicita), non mutare silenziosamente una richiesta già inoltrata; non alterare prenotazioni concluse.
- Le richieste vaghe espresse in linguaggio naturale sono consentite; {agentNameMid} chiede solo i dettagli davvero mancanti **prima** di chiedere disponibilità/prenotare. Orari/prezzi alternativi richiedono autorizzazione specifica.
- La ricerca può essere avviata da form (UC04) oppure chat o dettatura (UC02), e l'agente può rispondere con **widget interattivi** equivalenti agli input strutturati.
- **Riepilogo e autorizzazione (UC03):** dal modulo non c'è riepilogo (D57): la lista delle strutture con la prima preferenza, le alternative e quelle non disponibili sta nel modulo stesso, dove il giocatore cambia ordine e selezione per questa sola ricerca senza toccare il profilo, e «Avvia ricerca disponibilità» crea subito la ricerca. Il riepilogo con autorizzazione resta in chat. Le strutture chiuse o non disponibili nello slot cercato stanno in fondo alla lista, non selezionabili, con «Chiuso», «Chiuso · {motivo}» o «Non disponibile» (03 §3.1); non entrano nella ricerca, e se nessuna ha posto non si avvia (nell'app) o si chiede un altro giorno o un'altra ora (testo).
  - La modalità si sceglie sul modulo con la casella «Prenotazione automatica» (valore iniziale: il predefinito delle preferenze) e vale solo per questa ricerca; il predefinito si cambia solo da Account → Preferenze campi.
  - In chat, con una sola struttura con posto, la modalità non si propone: è la prima scelta e si prenota da sola. Nell'app, con una sola struttura spuntata, al posto della casella c'è la nota «Se c'è posto prenoto subito.»; la casella torna se se ne spunta un'altra (D71).
- **Una sola ricerca attiva per giocatore.** Per cambiare orario o vincoli: «Interrompi e prepara nuova richiesta» oppure «Mantieni la ricerca attuale» (UC11). La ricerca interrotta non può più generare prenotazioni.

## 3. Stati e disponibilità

Separare almeno questi concetti (nomi indicativi):

| Entità | Stato logico | Significato |
|---|---|---|
| Slot | `UNKNOWN` | Nessuna informazione affidabile, chiedere al gestore |
| Verifica | `CHECKING` | Verifica anonima già in corso, condivisibile |
| Slot | `VERIFIED_FREE` | **Disponibile**: prenotabile subito, **non riservato** (dal SÌ del gestore, da «Segna disponibile», da una disdetta o da un orario liberato con `open`) |
| Slot | `EXTERNAL_BUSY` / `CLOSED` | Occupazione/chiusura comunicata dal gestore |
| Slot | `DELEGATED_FREE` | Valore di prima di #103: si legge come disponibile e non si scrive più |
| Prenotazione | `BOOKED` | Unica assegnazione conclusa nel sistema |
| Prenotazione | `CONFLICT_REPORTED` | Solo righe esistenti (prima di D27): gestore ha segnalato un'occupazione incompatibile, il giocatore deve autorizzare un'alternativa o annullare. Le nuove segnalazioni annullano subito |
| Prenotazione | `CANCELLED` | Chiusa: annullata dalla struttura (`cancel_reason = structure`, D27), annullata dal giocatore (D26), sostituita da un'alternativa autorizzata, oppure annullata dopo un conflitto delle righe esistenti (conflitto `declined`) |
| Ricerca | `SEARCHING`, `OPTIONS_AVAILABLE`, `NO_AVAILABILITY`, `COMPLETED`, `CANCELLED` | Stato del percorso del giocatore. `NO_AVAILABILITY` («Nessuna disponibilità») è terminale: la ricerca si chiude quando nessuna opzione è in attesa o disponibile, il giocatore riceve un solo avviso e può avviarne una nuova; le liberazioni successive non la riaprono |

**Stato aggregato per struttura.** Il giocatore vede una riga per struttura. Lo stato della riga è il primo che compare tra le sue gambe, in questo ordine: `booked` > `available` > `pending` > `lost` > `external` > `unavailable`. Finché nessun campo è assegnato la riga mostra il formato e il **prezzo come intervallo** «€ X–€ Y» (un solo prezzo se tutti i campi costano uguale); con un campo assegnato (`available` o `booked`) mostra quel campo e il suo prezzo esatto. Le azioni «Sì» / «No» sono sulla gamba `available`; il «No» chiude **tutte** le gambe della struttura per quella ricerca.

**Nessuna `HELD` o `TEMP_RESERVED`.** Il SÌ non crea una prenotazione. Registrare orario e origine della verifica per trasparenza/audit. Non impostare un countdown UI di validità del SÌ; la fonte può essere invalidata da booking/occupazione/chiusura. Se vengono introdotte in futuro politiche di freschezza del dato, devono essere una decisione di prodotto separata e non un timer di scelta del giocatore.

## 4. Verifiche parallele e condivisione delle risposte

1. Alla ricerca, per ogni struttura e per tutti i suoi campi filtrati, controllare calendario centrale. Escludere occupati/chiusi; uno slot Disponibile è subito prenotabile. La valutazione lavora sul gruppo (ricerca, struttura): se una gamba è già `available` o `booked` il giocatore ha già un'offerta su quella struttura e non si chiede altro.
2. Per uno slot Disponibile (`VERIFIED_FREE`, e la vecchia `DELEGATED_FREE`), produrre immediatamente disponibilità positiva senza interpellare il gestore. Uno slot (o un intervallo) è Disponibile se l'unione delle righe Disponibile lo **copre** per intero (D49, D50); coperto solo in parte è «Da verificare» e segue il percorso della verifica (punto 4). La partita inizia solo alle :00 o alle :30 (`start_not_aligned` altrimenti). Una prenotazione **non consuma mai** gli orari Disponibili, di qualsiasi origine (a mano o «Sì» a una verifica; D50): se la prenotazione si annulla o si sposta, restano disponibili (es. «Sì» 17:30–19:00 e prenotazione 17:00–18:30: 18:30–19:00 resta Disponibile). Chi libera (disdetta, spostamento con esito «disponibile», occupazione o chiusura tolta con `open`) rende Disponibile l'intervallo esatto liberato.
3. Per uno slot con `VERIFIED_FREE` ancora non invalidato, riutilizzare l'informazione disponibile senza un'altra domanda per ogni giocatore.
4. Per `UNKNOWN`, inviare **una sola** verifica anonima per chiave canonica `(structureId, footballType, startAt, endAt)` con canale di verifica configurato («hai un campo di questo formato libero?»); se già `CHECKING`, far aderire la nuova ricerca alla richiesta in corso (`single-flight`, garantito da un indice univoco parziale sulle verifiche `CHECKING`).
   - **Candidati:** tutti i campi **attivi** di quel formato della struttura il cui slot è `UNKNOWN`. Ognuno passa a `CHECKING` e ha un numero d'ordine stabile (`ord`) nella verifica. La richiesta non porta alcun campo né dato del giocatore.
   - **Candidati tardivi:** un campo che diventa `UNKNOWN` dopo l'apertura (per esempio una ricerca con un sottoinsieme di campi, o uno slot liberato) si aggiunge alla verifica in corso con un `ord` nuovo; se il gestore aveva già detto sì, la scelta gli viene riproposta con le opzioni aggiornate.
   - Un campo che esce dalla verifica (prenotato o occupato per altra via, ricerca chiusa) viene **scartato** (`dropped_at`); la verifica si annulla solo quando non resta alcun candidato. Le scritture sugli slot degli altri candidati sono aggiornamenti condizionati (`state = CHECKING` e verifica proprietaria), mai nuovi lock.
   - Dopo ogni commit che cambia lo stato di un campo (prenotazione, occupazione, risposta, annullo) i gruppi interessati sono **rivalutati** (`reevaluate`), così «sì al campo A, poi A prenotato da altri» porta a una nuova verifica sul campo B. Una sweep periodica rivaluta le gambe `pending` rimaste senza verifica viva (commit perso o crash).
5. Gestore risponde **SÌ**:
   - se il campo è **univoco** (un solo candidato voluto da qualche ricerca attiva) la verifica si chiude subito: quel campo diventa `VERIFIED_FREE`, gli altri candidati tornano `UNKNOWN`;
   - se i campi voluti sono **più di uno** la verifica resta `CHECKING` con `yes_at` valorizzato («sì ricevuto, campo da scegliere») e al gestore si chiede **quale campo è libero**, su tutti i canali (§2 di `03-gestore.md`). La scelta (per `fieldId` o per `ord`) chiude la verifica: il campo scelto diventa `VERIFIED_FREE`, gli altri tornano `UNKNOWN` e le gambe sugli altri campi si rivalutano (nuova domanda se il campo scelto è già preso);
   - se i campi voluti scendono a uno dopo il sì, quello è la risposta (non si indovina mai fra più campi);
   - poi: aggiornare tutte le ricerche compatibili, lanciare la logica di assegnazione automatica sul campo scelto e poi, se ancora libero, pubblicare la scheda SÌ/NO a quelli manuali;
   - **ritiro del sì:** finché il campo non è stato scelto il gestore può ritirare il sì; un NO dopo `yes_at` è un NO vero (punto 6). Una scelta già registrata non si cambia: la risposta è `stale`;
   - un sì ripetuto mentre il campo è da scegliere è un `duplicate` che ripropone le scelte; una scelta su un campo non più voluto è `stale` e ripropone le scelte rimaste.
6. Gestore risponde **NO** → ogni candidato ancora vivo (versione dello slot coerente) diventa occupato **solo per l'orario richiesto**. L'intervallo più largo indicato dal gestore si applica soltanto quando il candidato vivo è **uno solo** (la domanda è di fatto su quel campo). Non proporre lo slot. Se utile, chiedere il motivo e l'intervallo effettivamente occupato per aggiornare il calendario; nessuna divulgazione del giocatore.
   - **Altro orario libero (#99, D52):** se il gestore dice anche che è libero un altro orario lo stesso giorno (a voce `free_from`/`free_to` e il campo o «tutti»; D52), quell'intervallo diventa Disponibile (senza toccare prenotazioni, occupazioni e chiusure) e a ogni ricerca in attesa dello stesso formato si propone una sola opzione Sì/No alla finestra da 90' più vicina all'orario chiesto; la ricerca non si chiude per «nessuna disponibilità» prima di quella proposta.
7. Se arriva una prenotazione esterna comunicata tramite uno qualunque dei canali, invalidare immediatamente tutte le disponibilità incompatibili, aggiornare le ricerche e rimuovere pulsanti non più validi.
8. Risposte di verifiche obsolete, duplicate o arrivate dopo variazioni più recenti non devono riaprire campi già occupati: controllare versione/ordine eventi. **Orario iniziato (#104):** una verifica ancora `CHECKING` il cui orario è già iniziato non accetta più risposte su nessun canale (`stale`, `slot_started`): l'ora si controlla dopo i lock e prima di usare la chiave, anche nelle ripetizioni e quando il «Sì» si risolve da solo; una verifica conclusa prima dell'inizio mantiene le risposte attuali alle ripetizioni. Le verifiche iniziate escono anche dall'elenco in attesa del portale, della chat, di WhatsApp e Telegram. **«No» da una schermata vecchia:** il portale invia `ifUnanswered`, quindi un «No» non ritira un «Sì» già dato (`stale`, `yes_given`); WhatsApp, Telegram e voce mantengono il ritiro, e il ritiro scritto in chat resta possibile.
9. **Telefonata di riserva** (D2): dopo `GESTORE_CHECK_FALLBACK_MINUTES` senza risposta parte una chiamata nelle fasce consentite, con `phase = ask` (la domanda sul formato). Dopo un sì senza scelta del campo la chiamata riparte dopo `GESTORE_FIELD_CHOICE_MINUTES` (default 10) con `phase = choose_field` e l'elenco dei campi voluti: chiede **solo quale campo**. Se la chiamata non ha esito (retry esauriti o nessuna fascia) la verifica **scade** (`EXPIRED`, `no_answer`): ogni candidato torna `UNKNOWN`, le gambe in attesa diventano `unavailable`. Una sweep fa scadere i sì rimasti senza scelta da più di un'ora e senza chiamate in coda.

Il gestore è tenuto a notificare {alAgent} le **prenotazioni esterne** anche dopo un SÌ, fino alla prenotazione conclusa. Può farlo via app/calendario, chat, WhatsApp, Telegram o voce.

## 5. Arbitraggio e assegnazione di un campo

### 5.1 Risposta positiva: chi può prenotare

Ogni SÌ, una volta risolto il campo, riguarda un solo campo/intervallo, ma viene **condiviso con tutte le ricerche attive compatibili**. Il server applica questo ordine al momento della disponibilità; i livelli si decidono **per struttura**:

1. **Priorità prima scelta:** ricerche ancora attive per le quali la **struttura del campo** è `effectiveFirstChoiceStructureId`; prenotazione automatica in ordine FIFO di creazione della ricerca, se tutte le condizioni sono valide. Qualunque campo del formato vale: prenota quello che il gestore indica.
2. **Altre richieste con auto ON:** se non si è conclusa la prenotazione al punto 1, scegliere il candidato automaticamente eleggibile in base all'ordine deterministico degli eventi/ricerche. L'auto ON accetta il primo SÌ utile, anche se si tratta di una scelta inferiore.
3. **Altre richieste con auto OFF:** mostrare disponibilità con «Vuoi prenotare? SÌ / NO». **Una sola offerta per struttura:** se la ricerca ha già una gamba `available` su quella struttura non se ne aggiunge un'altra. Chi conferma per primo *e supera la transazione atomica* vince. Il NO rifiuta **la struttura** per quella ricerca (tutte le sue gambe si chiudono), senza bloccare lo slot per gli altri.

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
- **Altro orario dopo un «no» (#99, D52)**: la proposta è sempre un Sì/No, anche con Auto ON e alla prima scelta; non è mai prenotata da sola. Il testo dice «Alle {ora chiesta} non c'è posto, ma la struttura propone un altro orario.» (titolo «La struttura propone un altro orario», scheda «Orario proposto dalla struttura: avevi chiesto le HH:MM»; #126). Il «Sì» passa dal normale accettare un'opzione.
- **Auto OFF, alternativa**: notifica «[Struttura] ha risposto SÌ per [campo/orario]. Vuoi prenotare? SÌ / NO». Specificare «Non è riservato: potrebbe essere assegnato prima della tua risposta». Dopo SÌ, applicare la transazione e comunicare l'esito; dopo NO, continuare la ricerca.
- **Un campo prenotato da un altro utente** sparisce/risulta non disponibile nelle altre ricerche senza lasciare CTA funzionanti.

## 6. Notifica di avvenuta prenotazione al gestore

### 6.1 Contenuto e invio

**Inviare soltanto dopo il commit `BOOKED`**, a struttura assegnataria, **solo sul canale preferito** scelto nel profilo gestore. **Eccezione:** se la prenotazione nasce dal «Sì» che il gestore ha appena dato in conversazione (primo campo preferito del giocatore, oppure ricerca in modalità automatica), l'avviso dopo il commit si salta (nessun `booking.notice`, nessuna chiamata, nessuna push; la prenotazione accende comunque il numero della campanella del gestore finché non la apre, Trello #119): la **risposta al «Sì» è l'avviso stesso**, sullo stesso canale, con lo stesso testo e il pulsante «Segnala variazione» (in app, dal dialog o dalla card di una verifica, un «Sì» che prenota finisce solo con il toast «Prenotazione effettuata»; «Segnala variazione» resta nella pagina della prenotazione; a voce: «Prenotazione effettuata: campo, quando, a nome di giocatore»). Un «Sì» dato da un admin al posto del gestore, le prenotazioni manuali (il giocatore conferma dopo), gli slot già disponibili in precedenza e i «sì» risolti più tardi dal sistema mantengono l'avviso. Un «Sì» ripetuto riceve di nuovo la conferma. Il contenuto dell'avviso:

- titolo «Prenotazione effettuata»;
- riferimento univoco prenotazione;
- struttura e campo;
- data, inizio/fine esatti (90 minuti, con inizio alle :00 o alle :30, anche fuori dalla griglia ancorata delle proposte: la prenotazione diventa un'ancora, D49, D50);
- nome, cognome, numero di telefono del giocatore, esclusivamente dopo l'assegnazione e con adeguata informativa/privacy;
- nessun bottone su WhatsApp e Telegram: «Se devi segnalare una variazione scrivimelo.»; in app l'unico comando è **«Segnala variazione da canali esterni»** (o «Segnala conflitto»).

Se la prenotazione è valida, il gestore **non deve fare nulla**. Non serve pulsante di presa visione, conferma SÌ o spunte blu. Lo stato di consegna/lettura dei messaggi può essere registrato per monitoraggio ma **non sblocca, conferma o annulla** il booking.

### 6.2 Politica per canale

- **WhatsApp:** messaggio senza bottoni (D30); messaggio libero dentro la finestra di 24 ore, template approvato fuori (D36); la variazione si scrive {alAgent}; webhook autenticato e idempotente. I template storici con il bottone `cfl:` restano gestiti.
- **Telegram:** messaggio senza pulsanti inline (D30); la variazione si scrive {alAgent}; il callback `cfl:` dei messaggi già consegnati resta gestito; verificare mittente/struttura autorizzati.
- **Telefono:** **un tentativo iniziale** al numero configurato; {agentNameMid} legge i dati della prenotazione e chiede solo di segnalare eventuali variazioni (non una conferma di default). **Solo se nessuno risponde**, pianificare altri tentativi distanziati, fino a una soglia operativa configurabile e poi segnalare l'irraggiungibilità. Se il gestore risponde, considerare eseguita la chiamata informativa; una contestazione vocale avvia l'incidente.
- Nessuna cascata automatica WhatsApp → Telegram → telefono solo perché non si è premuto il pulsante. Errori tecnici di invio vanno loggati e portati all'attenzione operativa senza duplicare booking. Unica eccezione: se il provider **rifiuta** definitivamente un invio (`check.request` o `booking.notice`, messaggio mai consegnato), l'invio viene ritentato sugli altri canali attivi e verificati dello stesso gestore (una volta ciascuno, nell'ordine WhatsApp → Telegram → Email); il telefono non è mai destinazione di questo ripiego. Evento di audit `notification.channel_fallback`.
- Per uno slot **Disponibile** la notifica è quella normale (`booking.notice`; `informational` è sempre falso): si salta solo quando la prenotazione nasce dal «Sì» che il gestore ha appena dato. Il gestore può segnalare un'anomalia con «Segnala variazione».

## 7. Gestore: «Segna disponibile»

### 7.1 Attivazione

Canali gestore: calendario web (pulsante «Segna disponibile» sulle mezz'ore scelte, «Nuova ricorrenza» per una ricorrenza), chat dell'app, WhatsApp, Telegram (`preview_open_slots` e `open_slots`) e telefono (`open-slots`). Nessuna delega: uno stato solo, «Disponibile» (D44).

Esempio: «{agentName}, domani apri il campo 7 dalle 18 alle 22:30». L'agente risolve struttura/campo/data/fascia, **mostra la fascia e la durata da segnare, per esempio «4 h 30 min da segnare disponibili»** (per una ricorrenza anche «Esclusi: {durata} · …», solo i conteggi), **elenca le prenotazioni che verrebbero annullate** (codice, campo, giorno, orario; al telefono campo, giorno, orario) e chiede conferma; scrive solo dopo il «sì» riconosciuto (D43). Dopo la proposta il gestore può rispondere «sì», «sì, ma lascia le prenotazioni» (si segnano disponibili gli altri orari e quelle restano valide) o «no» (nulla cambia).

- **Sovrascrive** (`overwrite`, un solo giorno): chiusure, occupazioni, slot da verificare e prenotazioni. Le prenotazioni si annullano solo con il codice dell'anteprima (`previewToken`): se cambiano tra l'anteprima e la conferma, 409 `preview_changed` e nuova anteprima, senza consumare la chiave. Il giocatore riceve l'annullamento con «Motivo: Decisione della struttura».
- **Una ricorrenza di apertura non sovrascrive mai** (massimo 400 giorni): salta gli orari occupati, chiusi o prenotati. Le ricorrenze di occupazione e di chiusura (D48) si fanno solo dal portale e annullano le prenotazioni solo con una scelta esplicita.
- Gli orari tenuti da uno spostamento in attesa e quelli già iniziati si saltano in silenzio. Si segna disponibile qualsiasi intervallo alla mezz'ora (anche 30 minuti, D50); un estremo non allineato non si scrive (`not_half_hour`; al telefono: «Posso segnare solo orari che iniziano e finiscono all'ora esatta o alla mezza, per esempio dalle 18 alle 19 e 30. Da che ora a che ora è disponibile?»).
- Sul web, senza prenotazioni negli orari scelti, li segna subito disponibili con il toast «Orari segnati disponibili»; con prenotazioni chiede «Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.» e annulla solo quelle dell'anteprima.
- Per fermare le prenotazioni su un orario disponibile si registra un'occupazione o una chiusura. Non c'è più revoca, né «Riprendi controllo», né un modo di rimettere uno slot «Da verificare».
- Dove uno slot è Disponibile, le nuove ricerche non richiedono verifica anonima al gestore.
- Audit `slots.opened` (attore, intervallo, canale, `perField`); le azioni recenti lo raccontano al gestore su ogni canale.

### 7.2 Azioni sul calendario

- Vista settimana per campo; sette stati distinguibili: da verificare, «✓ Disponibile», occupato, prenotato, chiuso, conflitto, spostamento in attesa.
- Il calendario del gestore è a celle da mezz'ora (D50). La griglia ancorata alle prenotazioni e alle occupazioni esterne (D49) vale solo per gli orari che l'agente propone, che iniziano alle :00 o alle :30.
- Comandi «Segna disponibile» (una mezz'ora, selezione multipla, intervallo) e «Nuova ricorrenza»; togliere una chiusura o un'occupazione, o accorciarla dal dettaglio, rende Disponibile l'intervallo esatto liberato (con avviso prima della conferma: «L'orario liberato diventa disponibile: {agentNameMid} può prenotarlo subito.»).
- Log delle modifiche, origine della prenotazione (C'è Campo / esterna), ricerca e correzione, canale preferito del gestore.
- Gli stessi comandi sono eseguibili via linguaggio naturale, con conferma esplicita.

## 8. Incidenti, ritardi, responsabilità

**Conflitto segnalato dopo il booking:**

1. Registrare segnalazione con booking ID, mittente autorizzato, motivo (codice `closure|already_busy|other` più testo libero; con `other` il testo è obbligatorio, il dominio risponde `details_required`) e orario/eventuale intervallo esterno. Il giocatore vede sempre il motivo, anche a prenotazione annullata: l'audit sta in `bookings.cancelled_at/cancelled_by/cancel_reason` e `conflicts.reason_code/details`.
2. **Annullare subito** la prenotazione (D27): `CANCELLED`, `cancelled_by = gestore` (o `system`), `cancel_reason = structure`; il conflitto resta come record, `declined`. L'orario **resta bloccato**: evento esterno `closed` (chiusura e «altro», nota = motivo) o `busy` (prenotazione esterna), e nessuna opzione persa si riapre. Un evento esterno inserito in calendario sopra la prenotazione fa lo stesso. «Altro» che non impedisce di giocare non è una segnalazione ma un avviso (D25).
3. Avvisare **immediatamente** il giocatore: «Prenotazione annullata» con il motivo (`player.conflict`, stage `cancelled`, template `prenotazione_annullata`, mai l'enum).
4. **Offerta «Cerca un altro campo» (D27):** se la ricerca d'origine aveva altre strutture, l'avviso aggiunge «Vuoi che cerchi un altro campo alla stessa ora?» (testo libero: «Dimmi sì e parto.», un «sì» secco lo avvia; D37; in WhatsApp a finestra aperta è un solo messaggio libero che la contiene già; a finestra chiusa la porta solo il template con l'offerta nel corpo (variante `_v2`), mentre il template a corpo fisso parte senza offerta, che resta in pagina e non entra nella cronologia della chat (D36). Il messaggio di sessione con l'offerta dopo il template segue solo se il messaggio libero è stato rifiutato). Il sì avvia una **nuova ricerca**: stesso orario, strutture d'origine meno quella che ha annullato, modalità d'origine, regole di creazione di sempre (verifiche complete, una sola ricerca attiva). Una volta sola (`bookings.snapshot.retrySearchId`), solo il proprietario, solo prima dell'inizio. Pagina: «Cerca un altro campo» (`POST /api/bookings/:id/retry-search`); chat: scheda con «Cerca un altro campo» / «No, grazie», o un «sì» scritto (tool `retry_search`).
4 (righe esistenti). Per le righe `CONFLICT_REPORTED` create prima di D27: proporre alternative disponibili con nuova autorizzazione del giocatore; l'eventuale sostituzione **non è automatica**. Il giocatore autorizza un'alternativa oppure «Annulla la prenotazione»: la prenotazione diventa `CANCELLED`, il conflitto `declined`, nessun addebito e nessun avviso al gestore. Senza alternative con gli stessi vincoli la prenotazione si annulla subito e l'avviso lo dice. Se il giocatore non risponde, alla scadenza dell'orario di inizio (job al minuto) la prenotazione ancora `CONFLICT_REPORTED` si chiude come un rifiuto, senza avvisi né al giocatore né al gestore.
5. Tracciare l'esito, le notifiche, l'origine dell'errore e gli obblighi operativi della struttura.

**Avviso senza annullamento (Trello #79, D25):** se il problema non impedisce di giocare, il gestore manda un avviso sulla prenotazione invece di segnalare un conflitto. La prenotazione resta `BOOKED` e valida; il giocatore riceve il testo (`player.booking_note`), che compare anche nel dettaglio. Solo su prenotazioni `BOOKED` con fine nel futuro, testo di 3-300 caratteri. L'avviso si può rimuovere senza avvisare il giocatore. Audit `booking.note.added` / `booking.note.removed`.

**Annullamento da parte del giocatore (Trello #79, D26):** il giocatore annulla una sua prenotazione in qualsiasi momento prima dell'inizio, senza finestra (`cancellationFreeWindowMinutes` è solo un dato della struttura). Ammesso da `BOOKED` e da `CONFLICT_REPORTED` (stato che resta solo per le righe esistenti), solo se `now < startAt` e solo al proprietario. Nella stessa transazione: `CANCELLED` con `cancelled_by = player` e `cancel_reason = player`. Da `CONFLICT_REPORTED` è un rifiuto: il conflitto aperto si chiude `declined`, **nessun avviso al gestore e lo slot non si riapre** (restano `calendar.updated` e `booking.updated`). Da `BOOKED`: lo slot si libera (`freeBookedSlotInTx`: le opzioni `lost` di ricerche attive che lo coprono tornano `pending` e si rivalutano dopo il commit; lo slot resta Disponibile); notifica `gestore.booking_cancelled`; eventi `calendar.updated` e `booking.updated`. Esiti: `cancelled`, `duplicate`, `not_found`, `forbidden`, `not_active`, `already_started` (la chiave di idempotenza si consuma solo dopo i controlli di stato). Dalla pagina `POST /api/bookings/:id/cancel`, in chat lo strumento `cancel_booking`, che annulla solo dopo la conferma esplicita. Se al gestore non è mai stato consegnato l'avviso di prenotazione (righe `booking.notice` esistenti ma nessuna `sent`, ritirate alla cancellazione), nemmeno `gestore.booking_cancelled` parte. In chat, per una prenotazione `CONFLICT_REPORTED` lo strumento `cancel_booking` passa dal rifiuto delle alternative (`declineAlt`, `cancel_reason = conflict`) e non dice che la struttura è stata avvisata. Per il report dei consumi l'esito del ciclo è «Annullata dal giocatore». Audit `booking.cancelled.by_player`. Le richieste di spostamento pendenti (S6) si chiuderanno qui.

**Scenario di risposta ritardata del giocatore:** gestore dice SÌ alle 15:00; l'utente manuale accetta alle 15:30. Non c'è alcuna riserva nello scarto temporale; prima del commit rivalidare il calendario interno. Se la struttura ha informato di una prenotazione esterna, impedire il booking. Se non lo ha fatto, il conflitto potrebbe emergere successivamente: gestirlo e comunicare la rettifica, senza attribuire automaticamente colpa al giocatore.

**Condizioni d'uso:** esplicitare obbligo del gestore di comunicare subito le prenotazioni esterne e, per gli slot disponibili, di non accettarne senza aver prima registrato l'occupazione o la chiusura nel calendario (`legal.terms.s2.p2`, aggiornata in #103). Spiegare al giocatore che una disponibilità non prenotata non è riservata e che l'assegnazione avviene al commit. Non dichiarare che una clausola esonera completamente C'è Campo da ogni responsabilità: sottoporre i termini a verifica legale/privacy prima del rilascio.

**Spostamento della partita chiesto dal giocatore (Trello #79/#80, S6a, D29):** con il flag `MOVE_REQUESTS` acceso il giocatore di una prenotazione `BOOKED` non ancora iniziata può chiedere un altro giorno e un'altra ora **sullo stesso campo**. Il dominio (`requestMove`) blocca il campo, rilegge la prenotazione, controlla che il nuovo intervallo sia libero con `otherActiveBooking` (la prenotazione stessa non conta: uno spostamento di 30 minuti si sovrappone a se stesso) e con gli eventi esterni (`slot_not_free`), poi:
1. crea il **blocco** (`markBusy` con `source = 'move_hold'`, `skipBookingId` = la prenotazione): le verifiche aperte sul nuovo orario cadono e le aperture lo saltano, ma le gambe delle altre ricerche **restano in attesa** (lo slot risulta `held`: non prenotabile, mai «esaurito»: un rilascio non riaprirebbe una ricerca chiusa); le gambe in attesa sotto il blocco **aspettano senza verifica** finché la richiesta non si risolve (`sweepOrphanLegs` salta quei gruppi); il blocco **non tocca** le righe di slot (`VERIFIED_FREE` resta), e `requestMove` risponde `slot_not_free` se sul nuovo orario un altro giocatore ha un'opzione `available` o una gamba con verifica viva; un evento esterno o una chiusura registrati sul nuovo orario **declinano** subito la richiesta (`slot_not_free`, esito al richiedente); rilasciato il blocco le gambe in attesa si rivalutano, accettato diventano `lost`; sul calendario del gestore il blocco ha la nota «Spostamento in attesa · #CODICE» e non è rilasciabile;
2. inserisce la richiesta (`change_requests`: `status = pending`, `to_price_cents` = prezzo della prenotazione, invariato (il prezzo di un altro campo vale solo per la richiesta del gestore, S7), `expires_at = min(inizio attuale, inizio proposto)`, `fallback_at` = adesso se il canale principale del gestore è il telefono, altrimenti `GESTORE_CHECK_FALLBACK_MINUTES` più tardi; `phone_attempts = 0`: se a `fallback_at` la richiesta è ancora `pending` parte la chiamata di ripiego al gestore, vedi sotto);
3. avvisa il gestore (`gestore.move_request`: testo «Richiesta di spostamento {code} / Da / Campo / Orario attuale / Nuovo orario proposto / (messaggio) / Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.», template `richiesta_spostamento` (o `richiesta_spostamento_gestore_nota`, con 6 variabili (la sesta è il messaggio, «nessuna» se manca) e i bottoni «Sì, accetto» / «No, rifiuto» `gmv:<requestId>:y|n` quando la chiave `moveRequest` è in `TELNYX_WA_TEMPLATE_BUTTON_KEYS`; il tocco accetta o rifiuta come un «sì»/«no» scritto, con lo stesso permesso sulla struttura), cascata WA → TG → email, ripiego sul messaggio di sessione) e manda l'evento `move.requested` (push al gestore come per una verifica, D53: con canale principale WhatsApp o Telegram la push viene prima e il messaggio parte solo se nessun dispositivo la conferma entro `gestorePushAckSeconds`). Le prenotazioni, le chat e le pagine dei due lati si aggiornano con `booking.updated` e `calendar.updated`.

La richiesta ha un solo esito:
- **Accetta** (`answerMoveRequest`, solo il gestore della struttura): il blocco si rilascia, lo slot si ricontrolla, la prenotazione si aggiorna in place (campo, orario, prezzo; EXCLUDE come ultima difesa in un savepoint) e poi `settleAfterBooking` occupa il nuovo slot (le opzioni che coprono anche il nuovo intervallo restano `lost` e non si rivalutano); gli avvisi «nuova prenotazione» ancora in coda prendono il nuovo orario; il vecchio slot si libera **prima** (`freeBookedSlotInTx`, le opzioni `lost` di altre ricerche, non quelle del giocatore, si riaprono e si rivalutano dopo il commit). Se nel frattempo lo slot non è più libero: `not_available`, richiesta declinata con motivo `slot_not_free`, prenotazione intatta. Il giocatore riceve `player.move_result` «Spostamento accettato {code}. La prenotazione ora è {slot}, {luogo}.»;
- **Rifiuta**: il blocco si rilascia (le opzioni bloccate si riaprono e si rivalutano), esito «La struttura non ha accettato lo spostamento {code}. La prenotazione resta {slot}.»;
- **Spostamento proposto dal gestore (#103):** la proposta può portare l'**esito del vecchio orario**, a scelta tra «occupato da terzi», «chiuso» (con una nota obbligatoria: senza 422 `old_slot_note_required`) e «torna disponibile» (`oldSlot`, facoltativo). Senza esito (colonna NULL) il vecchio intervallo, tolto il nuovo, torna «Da verificare» (`UNKNOWN`, nessuna prenotazione automatica; eccezione voluta dall'utente a D44 («mai più Da verificare»), 2026-12-06). L'esito si applica se il giocatore accetta (con scadenza e ritiro nulla cambia; con rifiuto solo se la proposta ha `onDecline = cancel`, vedi sotto) e il giocatore non lo vede mai. Il canale del gestore dell'audit dell'esito è quello da cui ha proposto.
- **Rifiuta e annulla** (Trello #111, D46): la proposta del gestore porta `onDecline` (`keep` | `cancel`, colonna `change_requests.on_decline`, default `keep`, migrazione 0030; solo il gestore può sceglierlo, la richiesta del giocatore è sempre `keep`). Con `cancel` il **«no» esplicito** del giocatore (non scadenza, silenzio, ritiro, `not_available`) esegue `declinedAndCancelled` in una transazione: richiesta `declined`, blocco rilasciato, prenotazione `CANCELLED` (`cancelledBy = gestore`, `cancelReason = structure`, `cancelAsStructureInTx`: l'avviso «nuova prenotazione» non consegnato è ritirato, le opzioni della ricerca d'origine diventano `conflict`), nessuna penale (non esistono pagamenti), `retryExhausted` (nessuna offerta «cerca un altro campo»), il **vecchio orario prende l'esito scelto sull'intero intervallo** (`applyOldSlotOutcomeInTx`, stessa funzione dell'accettazione ma senza togliere il nuovo orario). Il giocatore non riceve avvisi, solo la risposta al comando («Ok, la prenotazione di {slot} è annullata.»); il gestore riceve `gestore.move_result` con esito `declined_cancelled` («{Nome} ha rifiutato lo spostamento {code}: la prenotazione di {slot} è stata annullata. L'orario è ora {occupato da terzi | chiuso[ · nota] | disponibile}.»; template `esito_spostamento` con esito «rifiutata, prenotazione annullata»), audit `booking.move.declined_cancelled`. **Conferma:** `answer_move_request` con `decline` su una proposta che annulla senza conferma risponde «Se rifiuti, la prenotazione di {slot} viene annullata. Confermi?» (chat: bottone «Sì, annulla», chiave `movedecline:<requestId>`, scade con le altre conferme; voce: `needs_confirmation` e poi `confirmed: true`); il bottone «No, annulla» della chat e «Rifiuta e annulla la prenotazione» della pagina valgono come conferma, il tocco «No, annulla» del template WhatsApp no. Un secondo «no» risponde duplicato, ancora «annullata».
- **Ritira** (`cancelMoveRequest`, solo chi ha chiesto): blocco rilasciato, l'avviso alla controparte non ancora consegnato è ritirato (per la proposta della struttura già consegnata vedi «Chiusura senza risposta» sotto);
- **Scade** (`sweepExpiredChangeRequests`, ogni minuto): blocco rilasciato. Il richiedente riceve l'esito: il gestore `gestore.move_result`; il giocatore, se la richiesta era sua, «Nessuna risposta alla richiesta di spostamento {code}. La prenotazione resta {slot}.» (in silenzio se la partita è già iniziata); una risposta arrivata dopo la scadenza ma prima dello sweep chiude la richiesta come scaduta, senza avvisare chi ha risposto;
- **Chiusura senza risposta della proposta della struttura** (`notifyPlayerProposalClosed`): se la proposta era arrivata al giocatore (avviso `player.move_request` inviato o provato, o chiamata di ripiego inviata) e lui non ha risposto, riceve un `player.move_result` con `requestedBy: "gestore"` quando la struttura la ritira («La struttura ha ritirato la proposta di spostamento {code}. La prenotazione resta {slot}.»), quando il nuovo orario viene preso, anche dal gestore stesso («Lo spostamento {code} non è più possibile: il nuovo orario non è più libero. La prenotazione resta {slot}.») e quando scade («La proposta di spostamento {code} è scaduta senza risposta. La prenotazione resta {slot}.»). Stessa transazione della chiusura, solo per prenotazione `BOOKED` e non iniziata, mai per una proposta mai consegnata, né per la risposta tardiva o lo slot preso scoperto dal giocatore che accetta, né alla chiusura con la prenotazione;
- **La prenotazione si chiude** (annullamento del giocatore, annullamento o evento della struttura, rilascio): `closePendingRequestInTx` chiude la richiesta e rilascia il blocco nella stessa transazione.
**Chiamata di ripiego (S6b, Trello #79/#80).** Se il gestore non risponde: coda pg-boss `change-request-fallback` a `fallback_at` (stesso `GESTORE_CHECK_FALLBACK_MINUTES` delle verifiche, subito se il telefono è il suo canale principale) e `sweepDueChangeRequestFallbacks` nello sweep al minuto come rete di sicurezza. `runChangeRequestFallback` (stesso modello di `runCheckFallback`) richiede la richiesta `pending`, fa un claim atomico su `phone_attempts = 0`, usa la prossima fascia di chiamata della struttura e **non chiama se la chiamata partirebbe a o dopo `expires_at`**; accoda una riga `move.fallback_call` (canale `phone`, con `structure_id`, `booking_id`, payload con `requestId`, `recipientRole = gestore`, codice, campi, orari attuale e proposto, nome del giocatore, `expiresAt`). L'avviso scritto `gestore.move_request` resta com'è (push, pagina, chat): la chiamata è un'altra riga. Il dispatcher la tratta come le altre chiamate (`PHONE_CALL_KINDS`): resta dentro le fasce, non squilla se il numero è già in chiamata con noi (rinvio), si ritira alla scadenza della richiesta (`booking.move.fallback_call.expired`) e senza fasce abilitate si ritira da sola (`booking.move.fallback_call.escalated`, motivo `no_window`) lasciando la richiesta `pending` fino a `expires_at`. L'assistente apre con «… {Giocatore} chiede di spostare la prenotazione C, C, 7, K, 4, M, {campo}, da {slot} a {nuovo slot}. Va bene?» e registra la risposta con il tool `answer-move-request` (`answerMoveRequest`, chiave `voice:<call_control_id>:move`, vedi `docs/telnyx-assistant-tools.md`). Una chiamata «risposta» ma con la richiesta ancora `pending` vale come senza risposta: si richiama ogni `PHONE_RETRY_INTERVAL_MIN` fino a `PHONE_RETRY_MAX`, dentro le fasce e solo se la richiesta è ancora in attesa e non scaduta; a tentativi esauriti audit `booking.move.fallback_call.escalated` e la richiesta resta `pending` fino a `expires_at`. Risposta, ritiro, scadenza o chiusura della prenotazione ritirano le righe `move.fallback_call` ancora in coda. La chiamata al giocatore è descritta sotto (S7).

**Spostamento chiesto dal gestore (S7, D29).** `requestMove` con attore gestore (`canActOnStructure`; la prenotazione deve avere un giocatore, altrimenti `no_player`): `fieldId` facoltativo, un campo attivo della stessa struttura con lo stesso `footballType` (`invalid_field` altrimenti); i due campi si leggono prima della transazione e si bloccano insieme e in ordine (`lockFields`); stessi controlli di slot libero e «slot promesso» di S6a; il blocco `move_hold` è sul campo di arrivo; `to_price_cents` = `price90_cents` del campo nuovo (stesso campo: prezzo della prenotazione). La richiesta (`requested_by = gestore`) avvisa il giocatore con `player.move_request` («Richiesta di spostamento {code} / Da: {struttura} / Campo / Orario attuale / Nuovo orario proposto[, campo nuovo] / Prezzo: {prezzo} (solo se cambia) / (messaggio) / Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.»; template `richiesta_spostamento_giocatore_nota` (`TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER`; con `onDecline = cancel` l'ultima riga diventa «Se non accetti, la prenotazione viene annullata. Dimmi sì o no. Finché non rispondi resta tutto com'è.» e il template è `richiesta_spostamento_annulla`, `TELNYX_WA_TEMPLATE_MOVE_REQUEST_PLAYER_CANCEL`, chiave `moveRequestPlayerCancel`, bottoni «Sì, va bene» / «No, annulla», senza env quello di sempre; 6 variabili, la sesta è il messaggio, «nessuna» se manca; con la chiave `moveRequestPlayer` in `TELNYX_WA_TEMPLATE_BUTTON_KEYS` porta i bottoni «Sì, va bene» / «No, resta così», payload `pmv:<requestId>:y|n`, e il tocco è la conferma di `moveans:<id>:accept`; env vuota = nessun template, mai quello del gestore: messaggio di sessione) con «Richiesta da: {struttura}» e campo/prezzo nuovi nel parametro del nuovo orario; senza template messaggio di sessione). Risponde solo il giocatore proprietario (`answerMoveRequest`); il gestore può ritirare. Il rifiuto lascia tutto com'è o annulla la prenotazione secondo `onDecline` (sopra, D46). L'esito va al gestore come `gestore.move_result` (accettata; rifiutata «Il giocatore non ha accettato lo spostamento {code}. La prenotazione resta {slot}. Se devi annullarla scrivimelo.»; scaduta; «non più possibile» se il nuovo orario viene preso) con cascata WA → TG → email, e **chiamata informativa** (`call_mode = move_result`, senza tool, ritardo d'avviso, fasce, mai dopo l'inizio) se il suo canale principale è il telefono. Chi chiude una prenotazione (giocatore, struttura, evento, rilascio) blocca anche il campo di arrivo della richiesta pendente (`pendingTargetFields`, `closePendingRequestInTx` ricontrolla) e la chiude.

**Chiamata al giocatore (S7).** Dopo `GESTORE_CHECK_FALLBACK_MINUTES` senza risposta `runChangeRequestFallback` accoda una riga `move.fallback_call` con **solo `user_id`** (`structure_id` NULL, payload `recipientRole = player`, `calleeName`, `counterpartName` = struttura, campo e prezzo nuovi) nella finestra predefinita 09-21 Europe/Rome (`nextDefaultCallTime`, nucleo puro `nextWindowTime`), non a o dopo la scadenza; senza telefono (`no_phone`) non chiama. Il dispatcher compone `users.phone_e164` e mai il telefono della struttura. Apertura: «Buongiorno {nome}, sono {agente}, l'assistente virtuale di {servizio}. {Struttura} chiede di spostare la tua partita da {slot} a {nuovo slot}[, sul {campo}]. [Il prezzo diventa {prezzo}.] Ti va bene?» (con `onDecline = cancel`: «Se non accetti, la prenotazione viene annullata. Ti va bene lo spostamento?»). Il tool `answer-move-request` agisce come giocatore; `record-external-event`, `report-conflict` e `record-structure-response` rispondono 409.

Le chiavi di idempotenza si consumano **dopo** i controlli di stato (un rifiuto non le brucia). Prima di aprire la richiesta il dominio non consulta il gestore: il blocco serve proprio a non promettere due volte lo stesso orario.

### 8.1 Pulizia della sessione all'orario della partita (Trello #79/#80, S5, D28)

Al `start_at` di una prenotazione (qualsiasi stato) e di una ricerca finita senza prenotazione (`NO_AVAILABILITY`, annullata, ancora aperta: la ricerca che ha prodotto una prenotazione si segna con lei) si ripuliscono contesto, messaggi e memoria della sessione, esito buono o no. Le chat coinvolte sono tutte quelle (PWA, WhatsApp, Telegram) del giocatore e, per le prenotazioni, dei gestori della struttura (responsabile e membri con ruolo gestore). Tre livelli, dentro la coda dei turni della **persona** (una coda per persona e ruolo, D76: la memoria del Joker è una sola per tutte le sue chat):
1. **Sempre**: spurgo mirato dello scope (`purgeScopeFor`): azioni in sospeso, proposte, opzioni numerate, `lastNotice`, chiavi `booked:`/`notice:`/`exhausted:` e note che citano quella prenotazione, ricerca o le sue opzioni. Le tracce di altre partite restano. Bozza e riepilogo non hanno un id di partita e non si toccano.
2. **Memoria {delAgent}** (una per persona e ruolo, tabella `agent_memories`, D76): conversazione OpenAI cancellata, id azzerato, **tutte** le note generali di tutte le chat della persona azzerate (ciò che è ancora vivo torna dal contesto del DB, S4; le note legate a una chat e le azioni restano). Solo se **tutte** le chat della persona sono **quiete**: ultima attività (il più recente tra `lastActivityAt` e l'ultimo messaggio in cronologia) oltre 15 minuti fa e nessuna proposta, bozza o riepilogo **recenti** (bloccano solo finché la chat non è ferma da 2 ore; le proposte scadute dopo 3 giorni vengono tolte). Basta una chat non quieta: `agent_memories.cleanup_due = true` e lo sweep riprova al minuto successivo, dalle persone ferme da più tempo. Il lavoro di pulizia non conta come attività.
3. **Cronologia visibile** (`chat_messages`, come `/nuova`), **chat per chat**: solo se QUELLA chat è quieta **e** la persona non ha **nient'altro in programma**: giocatore = nessuna ricerca né prenotazione con `start_at` futuro, in **qualsiasi stato** (anche annullata con l'offerta di un altro campo o senza disponibilità: ognuna si pulisce al proprio orario e l'ultima a finire svuota la chat); gestore = nessuna prenotazione futura nelle sue strutture e nessuna verifica in attesa. Un gestore senza prenotazioni future né verifiche in attesa vede quindi l'intera chat svuotata all'avvio dell'ultima partita. Altrimenti la cronologia resta. Su WhatsApp/Telegram si cancella solo la nostra copia e la memoria. Una chat già vuota non pubblica eventi né chiude sessioni. La sessione si chiude prima di cancellare i messaggi. Dopo il wipe si pubblica `chat.message` e la PWA si ricarica.

Lo spurgo toglie anche le azioni che puntano a una proposta tolta e quelle sulle verifiche collegate alla ricerca (`checkId`, `lastNotice`, chiavi `check:`).

`sweepSessionCleanups(now)` gira in una coda pg-boss a parte (`session-cleanup-sweep`, ogni minuto) perché un giro lento non ritardi fallback e conflitti scaduti; prende le partite con `start_at <= now`, `session_cleaned_at IS NULL`, nelle ultime 48 ore (la migrazione 0016 segna come già pulite tutte quelle iniziate prima del deploy). Una prenotazione spostata (S6) si pulisce al suo nuovo `start_at`. `/nuova` azzera invece la memoria per **tutti** i canali, ma cancella i messaggi e lo stato della sola chat in cui è chiesto: bozza, riepilogo, azioni e proposte delle altre chat restano (una conferma armata altrove resta valida là). Una conversazione OpenAI da cancellare entra nella tabella `openai_deletions` (solo l'id, nessun riferimento alla persona) nella stessa transazione che la stacca dalla memoria, ed esce solo se OpenAI conferma o risponde 404: se no la ritenta il job `session-cleanup-sweep`, 50 per giro. Se una chat ferma si svuota mentre un'altra è attiva, le sue note generali non ancora lette passano a quella attiva.

## 9. Eventi, dati e audit suggeriti (non nomi API vincolanti)

**Eventi logici:** `booking.move.requested`, `booking.move.declined`, `booking.moved`, `booking.move.cancelled`, `booking.move.closed`, `booking.move.expired`, `search.created`, `availability.check.requested`, `availability.check.answered`, `availability.invalidated`, `slots.opened`, `external.booking.recorded`, `booking.committed`, `booking.notice.requested`, `booking.notice.sent`, `booking.notice.failed`, `booking.notice.call.no_answer`, `booking.conflict.reported`, `booking.replacement.offered`, `booking.replaced`, `booking.conflict.declined`, `booking.note.added`, `booking.note.removed`, `booking.cancelled.by_player`, `booking.cancelled.call.sent` / `.failed` / `.no_answer` / `.escalated` / `.expired`.

**Informazioni minime:**

- Richiesta: ID, utente, snapshot parametri e prezzi autorizzati, ordine filtrato e prima scelta effettiva, scelta automatica/manuale, data creazione, stato.
- Slot/intervallo: struttura, campo, `[startAt,endAt)`, versione e stato noto, origine aggiornamento, istante della dichiarazione e identificativo verifica/apertura.
- Verifica: ID, chiave canonica `(struttura, formato, orario)`, campi candidati (con `ord`, scarto e motivo), canale gestore, stato, timestamp, SÌ/NO, `yes_at` (sì ricevuto, campo da scegliere), campo scelto, eventuale intervallo di occupazione/causale.
- Prenotazione: ID, richiesta, campo/intervallo, prezzo, autore/contesto, timestamp commit, stato/incidente; se annullata `cancelled_at/by` e `cancel_reason` (`player`, `structure`, `conflict`, `replaced`); `snapshot.retrySearchId` quando «Cerca un altro campo» è stato usato.
- Notifica: booking ID, canale preferito al momento dell'invio, destinatario autorizzato, provider message/call ID, numero tentativi telefonici, esito consegna e callback contestazione.
- Audit: comandi gestore via chat/voce/app, modifiche calendario (`slots.opened`), eventi concorrenti e timestamp; minimizzazione dei dati personali e politiche di retention.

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
- [ ] Il gestore manda un avviso su una prenotazione `BOOKED` → il giocatore lo riceve, la prenotazione resta `BOOKED`; non su prenotazioni annullate, in conflitto o già finite; testo fuori da 3-300 caratteri rifiutato; la rimozione non avvisa; chiave di idempotenza.
- [ ] Il giocatore annulla da `BOOKED` e da `CONFLICT_REPORTED` (conflitto `declined`, senza avviso al gestore) anche a pochi minuti dall'inizio; non dopo l'inizio (`already_started`), non se non è sua, non se già annullata; la chiave di idempotenza non si brucia con un rifiuto; le opzioni `lost` di altre ricerche si riaprono e si rivalutano, lo slot resta Disponibile; da `BOOKED` il gestore riceve `gestore.booking_cancelled` (template, sessione, cascata WA→TG→email; con il telefono come canale principale una chiamata informativa `booking_cancelled`).
- [ ] Il gestore segnala occupazione esterna, chiusura o «altro» bloccante **dopo** il commit (o inserisce un evento sopra la prenotazione) → `CANCELLED` subito (`cancel_reason = structure`), evento `closed`/`busy` che blocca l'orario, le opzioni perse non si riaprono, il giocatore riceve il motivo (niente annullamento silenzioso).
- [ ] «Cerca un altro campo»: nuova ricerca per lo stesso orario con le strutture d'origine meno quella che ha annullato, modalità d'origine; una sola volta, solo il proprietario, non dopo l'inizio, non offerta senza altre strutture.
- [ ] «Altro» non bloccante → avviso (`add_booking_note`), la prenotazione resta `BOOKED`; bloccante → annullamento. A voce `blocking` decide; senza, l'assistente chiede.
- [ ] Righe `CONFLICT_REPORTED` esistenti: alternative, rifiuto, sweep all'orario e annullamento del giocatore funzionano come prima.
- [ ] Spostamento chiesto dal gestore (S7): `invalid_field` (altra struttura, altro formato, campo non attivo); blocco sul campo di arrivo e prezzo del campo nuovo; accetta = campo, orario e prezzo nuovi, vecchio slot libero, esito al gestore; rifiuto → `gestore.move_result` e prenotazione intatta; ritiro, orario preso e scadenza della proposta consegnata → `player.move_result` con `requestedBy: "gestore"` (mai se non consegnata, mai sulla risposta tardiva del giocatore); annullamenti con richiesta su un altro campo senza stalli; chiamata al giocatore su `users.phone_e164` mai sul telefono della struttura, fascia 09-21, riga senza `structure_id`; 409 dei tool del gestore su quella chiamata; chiamata informativa `move_result` al gestore con telefono principale.
- [ ] Spostamento chiesto dal giocatore (S6a): blocco `move_hold` creato e rilasciato (rifiuto, ritiro, scadenza); spostamento di 30 minuti sullo stesso campo ammesso; un'altra prenotazione o un evento sul nuovo orario → `slot_not_free`; una sola richiesta `pending` per prenotazione; accetta = stessa prenotazione e stesso codice, vecchio slot libero con le opzioni riaperte, nuovo slot occupato; corsa accetta/annulla del giocatore e annullamento della struttura chiudono la richiesta; il blocco non si libera a mano; flag spento → `disabled`.
- [ ] Click SÌ tardivo dopo trenta minuti → nessun timer di scelta; verifica solo calendario aggiornato; possibile successo o messaggio non disponibile.
- [ ] Slot Disponibile realmente libero → booking senza contatto al gestore; notifica normale.
- [ ] «Segna disponibile» su slot scelti annulla le prenotazioni solo con il codice dell'anteprima; la ricorrenza non sovrascrive booking preesistenti.
- [ ] Slot Disponibile poi occupato esternamente e comunicato → non prenotabile; registro modifica e conflitto se già assegnato.
- [ ] Notifica gestore su canale preferito WhatsApp/Telegram: nessun bottone («Se devi segnalare una variazione scrivimelo.»), nessun ACK.
- [ ] «Sì» del gestore in conversazione che prenota in automatico (tier 1 o 2): nessun `booking.notice`, nessuna push, la risposta al «Sì» porta l'avviso (senza bottoni), ma la campanella conta la prenotazione come nuova (#119); un «Sì» ripetuto la riporta; prenotazione manuale, slot già disponibile, «sì» risolto dal sistema e «Sì» di un admin mantengono l'avviso.
- [ ] Notifica telefonica: risposta al primo tentativo → nessun richiamo; mancata risposta → retry distanziati e limitati; un booking solo.
- [ ] Nessuna risposta alle notifiche testuali → booking invariato, nessuna chiamata di sollecito automatica.
- [ ] Notifica al gestore inviata solo a struttura aggiudicataria e solo dopo commit, con dati personali minimi.
- [ ] Verifica anonima non comunica nome/telefono del giocatore.
- [ ] Modifica profilo dopo invio ricerca non cambia snapshot già inviato.
- [ ] Due slot con intervalli sovrapposti non possono essere assegnati allo stesso campo.
- [ ] Webhook/callback duplicati, risposte tardive e riconnessioni non producono doppie prenotazioni o notifica incoerente.
- [ ] Transazioni riuscite con notifiche fallite rimangono `BOOKED`; il problema di consegna viene registrato separatamente.
- [ ] Una sola ricerca attiva per giocatore; una seconda richiesta richiede di interrompere la prima (UC11).
- [ ] Riepilogo in chat con strutture riordinabili e selezionabili per la sola ricerca; la modalità scelta arriva allo snapshot senza cambiare le preferenze del profilo.
- [ ] Tab «Calendario» (D58): ricerca con `structureId` → solo quella struttura, anche fuori raggio; slot Disponibile prenotato subito, ogni altro → `not_available` (D67); calendario spento → `calendar_hidden`; occupato, sconosciuto e verifica in corso di altri si leggono tutti «non disponibile»; `firstAvailable=true` dà la settimana del primo orario disponibile (fino a 4), con una sola lettura.
- [ ] Verifica senza risposta oltre `GESTORE_CHECK_FALLBACK_MINUTES` → chiamata solo dentro le fasce consentite; fuori fascia rimandata alla prossima fascia.
- [ ] Richiesta 21:30–23:00 su un campo con assegnazione 21:00–22:30 → non disponibile (UC23).
- [ ] Ricerca con formato assente → `football_type_required`; la lista contiene una riga per struttura con almeno un campo di quel formato, ordinata per preferenze di struttura.
- [ ] Struttura con due campi dello stesso formato → una sola riga per il giocatore e **una sola richiesta** al gestore; con un formato diverso la verifica è separata.
- [ ] Due ricerche sulla stessa struttura, formato e orario → una verifica condivisa (single-flight); formati diversi → verifiche distinte.
- [ ] Sì con un solo candidato voluto → si prenota subito, senza chiedere il campo.
- [ ] Sì con più candidati → la verifica resta aperta con `yes_at`, il gestore sceglie il campo; solo dopo la scelta si prenota; `ord` non valido o campo non voluto → `invalid_field` / `stale` con le scelte rimaste.
- [ ] Sì al campo A, poi A prenotato da altri prima della scelta → A esce dalle scelte; se ne resta uno è lui la risposta. Sì risolto su A e poi A preso da altri → le altre ricerche che volevano B ricevono una nuova verifica sul campo B.
- [ ] Il gestore ritira il sì prima della scelta del campo → NO vero: tutti i candidati vivi occupati sull'orario richiesto; dopo la scelta una risposta diversa è `stale`.
- [ ] No → ogni candidato vivo occupato **solo** sull'orario richiesto; l'intervallo più largo vale solo con un candidato vivo.
- [ ] Campo che diventa `UNKNOWN` dopo l'apertura della verifica → si aggiunge come candidato tardivo con `ord` nuovo, senza una seconda domanda.
- [ ] Campo con slot Disponibile o già verificato in una struttura → nessuna verifica per quel campo, arbitraggio diretto; gli altri campi del formato si chiedono se `UNKNOWN`.
- [ ] Prima scelta per struttura: la prima struttura filtrata prenota in automatico con uno qualunque dei suoi campi; per le altre una sola offerta per struttura; il «No» chiude tutta la struttura.
- [ ] Sì senza scelta del campo dopo `GESTORE_FIELD_CHOICE_MINUTES` → chiamata `choose_field` che chiede solo quale; senza esito la verifica scade e ogni candidato torna `UNKNOWN`.
- [ ] Scelta del campo su WhatsApp/Telegram (`chf:<checkId>:<ord>`), lista WhatsApp oltre 3 campi, domanda aperta oltre 10, nome scritto a mano risolto prima dell'agente; voce: `field_name` risolto prima di registrare, senza consumare la chiave di idempotenza quando manca o è ambiguo.
- [ ] Preferenze: migrazione per struttura (posizione del primo campo, esclusa solo se esclusi tutti i campi attivi); l'esclusione di una struttura la toglie dalla lista senza riordinarla; lo snapshot v2 non cambia dopo l'invio.

## 11. Diagramma logico sintetico

```mermaid
flowchart TD
    A[Giocatore invia ricerca e snapshot preferenze] --> B[Filtri ed esclusioni, lista ordinata]
    B --> C[Verifica parallela delle strutture eleggibili per il formato]
    C --> D{Slot disponibile?}
    D -- Sì --> F[Disponibilità immediata]
    D -- No --> E{Disponibilità già nota?}
    E -- No --> V[Verifica anonima condivisa col gestore]
    E -- Sì libero --> F
    E -- Occupato --> X[Non proporre]
    V -- Sì --> W{Più campi liberi possibili?}
    W -- No --> F
    W -- Sì --> Y[Il gestore indica quale campo è libero]
    Y --> F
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
    P -- Sì --> T[Prenotazione annullata subito, orario bloccato, avviso con il motivo]
    T --> U{Il giocatore vuole un altro campo alla stessa ora?}
    U -- Sì --> V[Nuova ricerca: stesso orario, altre strutture]
    U -- No o nessuna altra struttura --> W[Fine: prenotazione annullata]
```

## 12. Confini del lavoro

1. Prima di implementare, mappare la specifica all'architettura già esistente e indicare quali moduli sono interessati: profilo utente, motore ricerca/matching, calendario e «Segna disponibile», gestore, webhook canali, notifiche e audit.
2. Preservare tutte le regole già esistenti non contraddette da questo documento (identità/verifiche, cancellazioni, vincoli di prenotazione, durata fissa ecc.).
3. Non introdurre nuove modalità di prodotto o meccanismi di timer per «semplificare» la concorrenza.
4. Esplicitare eventuali impossibilità tecniche dei provider e proporre il minimo fallback necessario, senza modificare unilateralmente le regole di business.
5. Consegnare con test di concorrenza, idempotenza e casi di comunicazioni esterne tardive.
