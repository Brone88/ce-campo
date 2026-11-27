# 03 · Gestore: account, verifica, calendario, deleghe, canali

**Versione:** 2026-11-16 (verifica per struttura e formato, Trello #45/#47)
**Fonti:**
- casi d'uso UC13–UC22, UC27, UC28, UC31–UC36 (`05-mappa-schermate.md`);
- `01-flusso-prenotazione.md` §4, §6, §7, §8;
- decisioni D1, D2, D7, D12, D22 in `00-decisioni.md`.

Il gestore è un utente con ruolo `gestore` collegato a una o più strutture. L'interfaccia è la stessa PWA, con navigazione **Chat · Calendario · Account**. Nella vista gestore l'header mostra «GESTORE». Il contatore consumi e crediti del design **non** c'è (D19): i costi si vedono solo nel report admin.

## 1. Registrazione, struttura e campi (UC27)

1. **«REGISTRAZIONE GESTORE · Configura la tua struttura».** Campi: Nome della struttura, indirizzo («Indirizzo» da autocompletamento, «Civico» facoltativo, «CAP» scritto dal gestore; Comune e Provincia non sono campi, vengono dal suggerimento; Indicazioni per l'ingresso facoltative), Email, «Username (facoltativo)» (il nome con cui `{agentName}` si rivolge al gestore), Password e «Ripeti password». Da invito dell'admin (#14) nome struttura ed «Email invitata» sono in sola lettura e l'indirizzo è precompilato. Il testo dice «Telefono verificato obbligatorio. Nessuna carta o dato di fatturazione.» e il pulsante è «Continua con la verifica OTP».
2. **«Verifica telefono»** (`/gestore/verifiche`, account già creato). Si inserisce il numero, poi il codice OTP Telnyx Verify («Verifica e collega», «Invia di nuovo»). Il telefono verificato diventa il **fallback** (§5) e attiva da sola la struttura se la checklist passa. Poi Telegram e WhatsApp, saltabili.
3. **«Dati della struttura».** «L'indirizzo è condiviso da tutti i campi della struttura.» Il campo «Indirizzo» è un autocompletamento (Photon, `GET /api/geo/suggest?kind=address`, istanza configurabile con `PHOTON_URL`): i suggerimenti sono «Via X, Comune (SIGLA)» senza CAP; Comune e Provincia (può mancare) vengono dalla scelta e le coordinate viaggiano con l'indirizzo (obbligatorie, dentro l'Italia); i risultati senza comune sono scartati. Il «Civico» è testo libero e facoltativo. Il «CAP» è un campo di testo di 5 cifre sempre visibile, mai precompilato da Photon: è obbligatorio quando l'indirizzo viene inviato (nuova scelta o testo cambiato); con l'indirizzo salvato intatto mostra il CAP già salvato e non si invia nulla. Modificare il testo dell'indirizzo toglie la scelta (civico e CAP restano) e va riscelto dall'elenco. Una struttura senza coordinate (indirizzi precedenti) non entra nei filtri per distanza, e la UI lo dice finché il gestore non salva di nuovo l'indirizzo.
4. **«I campi della struttura».** «Tipologia, ambiente, superficie e prezzo per 90 minuti.» Comandi: «+ Aggiungi campo» e modifica dal dialog «Modifica campo». Campi del dialog:
   - Nome del campo;
   - Giocatori per squadra (5/7/8/9/11 contro);
   - Ambiente (Indoor/Outdoor);
   - Superficie;
   - Prezzo per 90 minuti (€).

   Le modifiche non toccano le ricerche già inviate.

## 2. Verifica anonima di disponibilità (UC13–UC15, UC23)

- **Una domanda per struttura e formato.** Per ogni `(structureId, footballType, startAt, endAt)` con almeno un campo in stato `UNKNOWN` parte **una sola** domanda, condivisa da tutte le ricerche interessate (single-flight). Anche se la struttura ha più campi di quel formato (Antistadio con due campi di calcio a 5) il gestore riceve una richiesta sola. Gestore e struttura sono 1:1. Non contiene **nessun dato del giocatore** e non nomina nessun campo: i campi che possono rispondere sono tutti i campi attivi di quel formato con lo slot `UNKNOWN` (i «candidati»).
- **Messaggio** (WhatsApp, Telegram, PWA, chat): «Nuova richiesta di prenotazione per {struttura}.», poi «Campo: calcio a N», «Quando: …» e la domanda **«Hai un campo libero?»**. Bottoni «Sì, libero» / «No, occupato». L'email è solo informativa: contiene il testo della domanda, senza bottoni né link; il gestore risponde dalla PWA (o da un altro canale), non dalla mail.
- **Canale della domanda:**
  - nella chat della PWA del gestore sempre, con le card «Sì, libero» / «No, occupato»;
  - sul canale preferito: bottoni WhatsApp, inline keyboard Telegram; l'email porta solo il testo (si risponde dalla PWA);
  - a voce, solo in fallback (§5).
- **SÌ** (UC14):
  - con **un solo campo possibile** (un solo candidato voluto da una ricerca attiva) la verifica si chiude subito: il campo diventa `VERIFIED_FREE`, **non riservato**. «Puoi ancora ricevere prenotazioni esterne: comunicamele subito.»
  - con **più campi possibili** il sì non basta: la verifica resta aperta e {agentName} chiede **«Quale campo è libero?»**. Il messaggio ripete in una riga di contesto struttura, formato e orario («Antistadio · calcio a 5 · sabato 21 novembre alle 21:00 (fino alle 22:30)»). Solo dopo la scelta il campo è `VERIFIED_FREE` e parte la prenotazione di chi lo aspetta; gli altri campi tornano da verificare.
  - Il seguito arriva sempre dentro la finestra di 24 ore di WhatsApp, perché è la risposta a un messaggio del gestore.
- **Come si sceglie il campo:**
  - **WhatsApp:** fino a 3 campi bottoni (titolo di massimo 20 caratteri); da 4 a 10 una **lista** («Scegli il campo», righe di massimo 24 caratteri); oltre 10 una **domanda aperta** («Scrivi il nome del campo: …») a cui il gestore risponde scrivendo il nome.
  - **Telegram:** un bottone inline per campo, uno per riga. Anche qui si può scrivere il nome.
  - **Nome scritto a mano** (WhatsApp e Telegram): il messaggio è risolto dal server **prima** dell'agente, con corrispondenza esatta e poi parziale; se è ambiguo o non corrisponde, la domanda viene ripetuta con le scelte.
  - I bottoni portano `chf:<checkId>:<ord>`: `ord` è il numero d'ordine stabile del campo nella verifica. Un id di campo (UUID) non entrerebbe nei 64 byte che Telegram concede ai `callback_data`.
  - **PWA:** nella card della verifica, dopo il sì, compare l'elenco dei campi da scegliere (`POST /api/gestore/checks/:id/answer` con `fieldId`); titoli «Struttura · calcio a N» nelle Notifiche e nel Calendario.
  - **Chat:** l'agente mostra un'azione per campo (`check_field`) e accetta il nome scritto.
  - **Voce:** la risposta passa da `record-structure-response` con `field_name` opzionale, risolto nella route **prima** di registrare. Se il nome manca o è ambiguo la route risponde `needs_clarification` con le opzioni e **non consuma** la chiave di idempotenza, così l'assistente può richiamare con il nome giusto.
- **Scelta non più valida e riproposta.** Se tra il sì e la scelta un campo è stato prenotato da altri o occupato, esce dall'elenco. Se il gestore tocca un campo non più disponibile riceve «Quel campo non è più disponibile.» e le scelte rimaste; se ne resta uno solo, quello è la risposta. Se il campo scelto viene prenotato da un'altra ricerca subito dopo la scelta, le ricerche che aspettavano un altro campo ricevono una nuova verifica su quello («sì al campo A, A già preso»: nuova domanda sul campo B).
- **Ritiro del sì:** finché il campo non è stato scelto il gestore può dire «No» al posto del campo, e vale come NO. Una scelta già registrata non si cambia: la risposta tardiva è `stale` (a voce: «La risposta è già registrata: per cambiarla usa l'app.»).
- **NO** (UC15): la struttura non ha **nessun campo libero** di quel formato in quell'orario. Tutti i candidati ancora vivi risultano occupati **per l'orario richiesto**; l'intervallo più largo che il gestore indica si applica solo se la domanda riguardava di fatto un campo solo. {agentName} chiede l'intervallo occupato e il motivo («Prenotazione esterna», «Manutenzione», «Chiusura»), poi «Registra indisponibilità». Risultato: «Calendario aggiornato».
- **Senza scelta:** se il sì resta senza campo, dopo circa 10 minuti (`GESTORE_FIELD_CHOICE_MINUTES`) la telefonata di riserva (§5) chiede **solo quale campo**; se anche questa non ha esito la verifica scade e i campi tornano da verificare.
- Risposte tardive, duplicate o superate da eventi più recenti non riaprono slot occupati (versione dello slot).

## 3. Occupazioni esterne e liberazione (UC16, UC19, UC20)

- Il gestore comunica un'occupazione esterna in linguaggio naturale. Esempio: «Domani dalle 19 alle 22 il campo 2 è occupato da Stefano». {agentName} propone l'interpretazione («Sì, fino alle 22:30», «Cambia durata») e chiede conferma con «Conferma occupazione esterna».
- L'effetto è `EXTERNAL_BUSY`: le ricerche compatibili si aggiornano subito, la card del giocatore passa a `unavailable` e compare «Vedi altre disponibilità».
- Se esiste già un booking C'è Campo su quell'intervallo, la prenotazione si **annulla subito** e il giocatore è avvisato (§7, D27).
- **Liberazione (UC19):** «Libera questo evento» / «È un altro evento». La rimozione riapre lo stato precedente noto e rilancia l'abbinamento con le ricerche attive. Per un evento **chiuso** di un solo campo in chat la scheda dice «Chiuso» (più il motivo) e il pulsante è «Riapri il campo»; l'esito è «Campo riaperto». Per una chiusura di tutta la struttura (§3.1) la scheda è una sola, «Chiusura della struttura», con «Vale per tutti i campi.», il motivo e «Riapri la struttura» (comando `closure_reopen`, esito «Struttura riaperta» e «Le prenotazioni annullate non tornano.»).
- **Dettaglio dell'evento** (UC20 Stato 2): Dove, Chi, Origine «Prenotato · Esterno». Comandi: «Modifica evento», «Gestisci disdetta».
  - **Variante «chiuso»:** titolo «Campo chiuso», riga «Motivo» (la nota, che il giocatore legge come motivo dell'annullamento), comando «Riapri il campo», esito «Campo riaperto». Se la chiusura è di tutta la struttura (`structureWide`, §3.1) il titolo è «Struttura chiusa» e i comandi sono «Riapri la struttura» (libera tutti i campi) e «Riapri solo questo campo».
  - **Origine per fonte:** «Inserito dal gestore» (`gestore`), «Risposta a una verifica» (`check_no`), «Annullamento di una prenotazione» (`conflict_report`).
  - **Nota e codici:** la risposta «no» a una verifica non salva più il codice del motivo come nota (`external`, `closure`, `other`); solo la manutenzione scrive «Manutenzione». Le righe vecchie con il codice non lo mostrano (calendario, chat) e la modifica non lo riporta: il giocatore non lo legge mai. Una nota svuotata («») si salva vuota e il giocatore legge «Chiusura».

### 3.1 Chiusura di tutta la struttura (Trello #82, D39)

- Il gestore chiude **tutti i campi** della struttura (campi attivi) per uno o più giorni, o per una fascia, in un solo gesto. Da **calendario**: seleziona i giorni (da 1 a 31, al massimo 62 giorni fra il primo e l'ultimo), scrive un motivo facoltativo e vede l'**anteprima** delle prenotazioni che verranno annullate (codice, campo, orario; mai il nome del giocatore) prima di confermare. In **chat**: «domani siamo chiusi», «chiudiamo il 24 e il 25 per ferie» → {agentName} propone la chiusura (`close_structure`), mostra giorni, motivo e prenotazioni da annullare e chiede conferma («Conferma chiusura»); in chat una chiusura è **sempre dell'intera struttura**, un campo solo resta un'occupazione (§3). Senza orari ogni giorno vale dall'apertura alla chiusura della struttura.
- Effetto: ogni campo riceve un evento esterno «chiuso» per ogni intervallo (`CLOSED`, stesse regole di §3: ricerche aggiornate, verifiche aperte annullate, prenotazioni annullate con avviso, §7). Una sola transazione e una sola riga di registro (`structure.closure.recorded`).
- **Il motivo arriva al giocatore tale e quale** (push, chat, WhatsApp «Motivo»), al posto della sola parola «Chiusura»; va scritto come motivo breve («Ferie»). Vale anche per la chiusura di un singolo campo con nota (occupazione esterna di tipo «chiuso»). Senza motivo il giocatore legge «Chiusura».
- **Riapertura:** libera in una volta gli eventi «chiusi» della struttura con lo stesso inizio e la stessa fine (anche quelli creati campo per campo con lo stesso intervallo); un evento modificato a un altro intervallo resta chiuso. Le ricerche bloccate dalla chiusura riprendono. **Le prenotazioni annullate non tornano**: il giocatore ha già l'avviso. Registro: `structure.closure.released`.
- Le fasce **delegate** ad {agentName} dentro la chiusura escono dalla delega (come per ogni occupazione, §3: occorrenza esclusa con motivo `external:<evento>`) e vi rientrano alla riapertura se nessun altro evento le copre.
- **Una chiusura è una fotografia dei campi attivi in quel momento:** un campo aggiunto dopo resta aperto (e `structureWide` diventa falso), un campo disattivato dopo non è più nel conto. Cambiare l'orario di apertura della struttura cambia `wholeDay` (il giorno intero si misura sugli orari di adesso). In chat la chiusura rifiuta i giorni già passati e una struttura senza campi attivi (`no_fields`, 422 anche da API e anteprima).
- Il calendario dice a ogni evento se è una chiusura di tutta la struttura (`structureWide`: chiuso e, su ogni campo attivo, un evento chiuso con lo stesso inizio e la stessa fine) e se copre il giorno intero (`wholeDay`): il primo apre la riapertura «vale per tutti i campi», gli altri il dettaglio dell'evento di sempre.
- Il ponte telefono-chat (D38) racconta una riga per serie di giorni: «Struttura chiusa mercoledì 24 dicembre dalle 14:00 alle 23:00», «… giovedì 25 dicembre tutto il giorno», «… da mercoledì 24 dicembre a martedì 6 gennaio» (giorni interi consecutivi), con «(2 prenotazioni annullate)» se ce ne sono; «Struttura riaperta …» con le stesse forme. Mai il motivo né i codici delle prenotazioni; le prenotazioni annullate dalla chiusura non compaiono anche come righe a sé.

## 4. Prenotazione effettuata (UC06 Stato 2, UC14 Stato 2, UC20, UC21)

> WhatsApp: la verifica (§2) e questo avviso, avviati da noi, partono come template Meta approvati fuori dalla finestra di 24 ore (dentro, D36, parte il messaggio libero con i bottoni della verifica) (`richiesta_disponibilita`, `prenotazione_effettuata`: stessi dati del messaggio di sessione, bottoni a risposta rapida finché la chiave `check` / `notice` è in `TELNYX_WA_TEMPLATE_BUTTON_KEYS`; il bottone «Segnala variazione» del notice sparisce con il template senza bottoni `prenotazione_registrata`, D30) quando `TELNYX_WA_TEMPLATE_CHECK` / `TELNYX_WA_TEMPLATE_NOTICE` sono impostate; senza, come messaggio di sessione. Se Telnyx rifiuta subito l'invio vale il ripiego su Telegram / email; un rifiuto che arriva dopo (webhook di consegna) non è gestito.

- La notifica parte **solo dopo il commit**, alla struttura assegnataria e **solo sul canale preferito**. In più compare sempre nella chat della PWA del gestore.
- **Quando la prenotazione nasce dal «Sì» del gestore** (primo campo preferito del giocatore o ricerca automatica) non parte nessuna notifica a parte, né chiamata né push: la **risposta al «Sì» è l'avviso**, con lo stesso testo (WhatsApp e Telegram senza bottoni: «Se devi segnalare una variazione scrivimelo.»; in app la pagina della prenotazione tiene «Segnala variazione»; la chat non propone più i bottoni dei motivi dopo il «sì»); a voce la risposta dice «Prenotazione effettuata: campo, quando, a nome di giocatore». La notifica resta per le prenotazioni manuali, gli slot già verificati o delegati e i «sì» dati da un admin.
- **Contenuto:**
  - titolo «Prenotazione effettuata»;
  - riferimento `#CC-xxxx`;
  - struttura e campo, data e ora (90 minuti);
  - giocatore: nome, cognome e telefono («dati autorizzati»);
  - origine «C'è Campo» con l'ora dell'assegnazione.
- **Avvisi inviati:** nel dettaglio, in qualsiasi stato, la sezione «Avvisi inviati» elenca gli avvisi attivi (ora, testo); «Rimuovi» c'è solo finché la prenotazione è `BOOKED`. Il giocatore li vede sotto «Comunicazioni dalla struttura» in ogni stato.
- **Una sola azione in app:** «Segnala variazione» (su WhatsApp e Telegram nessun bottone: «Se devi segnalare una variazione scrivimelo.»). Note: «Se è tutto corretto non devi fare nulla.» e «Nessuna risposta necessaria se tutto è corretto.»
- Lettura e consegna si registrano per il monitoraggio, ma **non** confermano né annullano nulla.
- **Spostamento chiesto dal gestore (S7, D29):** dal selettore `/variazione` terza voce «Proponi un altro orario» (`/variazione/sposta`: Giorno, Ora, «Campo» solo se la struttura ha più campi attivi dello stesso formato, «Messaggio per il giocatore», «Invia richiesta»; errori «Quell'orario non è libero.», «C'è già una richiesta in attesa.», «È già l'orario della prenotazione.») o {conAgent} (`request_move`, conferma «Invia richiesta»). Il nuovo orario resta bloccato finché il giocatore risponde; sul dettaglio «Hai proposto {slot}. In attesa della risposta del giocatore.» e «Ritira la proposta». Se il giocatore rifiuta, scade o l'orario non è più libero il gestore riceve `gestore.move_result` (template `esito_spostamento`; telefono come canale principale: chiamata informativa) e decide lui se annullare. Se ritira la proposta, o il nuovo orario viene preso, o scade, anche il giocatore a cui era arrivata riceve l'esito (`player.move_result`, «la prenotazione resta com'è»). Il prompt elenca anche le proposte in attesa.
- **Richiesta di spostamento del giocatore (Trello #79/#80, S6a, D29):** con `MOVE_REQUESTS` acceso il gestore riceve `gestore.move_request` sul canale preferito («Richiesta di spostamento {code} / Da / Campo / Orario attuale / Nuovo orario proposto / messaggio / Rispondimi sì o no. Finché non rispondi la prenotazione resta com'è.», senza bottoni dentro la finestra di 24 ore; WhatsApp template `richiesta_spostamento`, o `richiesta_spostamento_gestore_nota` (6 variabili, la sesta è il messaggio, «nessuna» se manca) con i bottoni «Sì, accetto» / «No, rifiuto» (`gmv:<requestId>:y|n`, chiave `moveRequest` in `TELNYX_WA_TEMPLATE_BUTTON_KEYS`, solo per il gestore con permesso sulla struttura della richiesta; il tocco è la conferma dell'accettazione), cascata WA → TG → email, push `move.requested` se l'app non è aperta). Risponde **a parole** (un «sì» scritto autorizza l'accettazione, `answer_move_request`; un «no» rifiuta) o dalla pagina della prenotazione («Il giocatore chiede di spostare a {slot}.», con prezzo se cambia e messaggio, e «Accetta lo spostamento» / «Rifiuta»). Finché non risponde il nuovo orario è bloccato sul calendario con «Spostamento in attesa · #CODICE», non rilasciabile a mano. Se non risponde riceve la chiamata di ripiego (S6b, §5 «Regola di fallback»).
- **Annullamento del giocatore (Trello #79, D26):** quando il giocatore annulla (prima dell'inizio, in qualsiasi momento) il gestore riceve `gestore.booking_cancelled` sul canale preferito: «Prenotazione annullata dal giocatore {code} / Campo / Quando / Giocatore / L'orario è di nuovo libero in calendario.», senza bottoni; su WhatsApp template `annullamento_prenotazione` (con ripiego sul messaggio di sessione), cascata WA → TG → email come per l'avviso. Con il **telefono** come canale principale parte una **chiamata informativa** (`booking_cancelled`, senza tool, stesso ritardo minimo e stesse richiamate del punto seguente, ma dentro le fasce di chiamata, §5). Il calendario si aggiorna dal vivo (`calendar.updated`) e il dettaglio mostra «Annullata dal giocatore».
- **Canale telefonico come preferito (UC35):**
  - un tentativo iniziale;
  - se il gestore risponde, la comunicazione è avvenuta;
  - se non risponde, retry ogni `PHONE_RETRY_INTERVAL_MIN` fino a `PHONE_RETRY_MAX`, poi escalation operativa;
  - il booking resta sempre `BOOKED` («Non dipende dall'esito della chiamata»);
  - la stessa regola vale per l'avviso di annullamento del giocatore (chiamata informativa).

## 5. Canali e fallback (UC34) — decisione D2

**Canali e notifiche**
- Le card WhatsApp, Telegram ed Email mostrano «Opzionale · non collegato» e i comandi «Collega e verifica» / «Usa come principale».
- «I canali opzionali sono selezionabili solo dopo la verifica.»
- Il collegamento usa gli stessi servizi del giocatore (`02-giocatore-identita-canali.md`): codice WhatsApp, deep link Telegram con conferma PWA, OTP email.

**Telefono**
- Mostra «Fallback · verificato». Il gestore sceglie «Quando può chiamarti {agentName}?»:
  - giorni: Lun–Ven, Tutti i giorni, Weekend o giorni singoli;
  - preset orari: Durante il giorno 09:00–21:00, Pausa pranzo 12:00–14:00, Dopo il lavoro 18:00–21:00;
  - intervallo Dalle/Alle, con «+ Aggiungi una seconda fascia»;
  - fuso Europe/Rome.

**Canale principale predefinito (D2 bis):** finché il gestore non verifica e sceglie WhatsApp, Telegram o Email, il canale principale è il telefono verificato. Le notifiche di prenotazione arrivano quindi per telefonata, con le regole di UC35.

**Regola di fallback**
- Il fallback scatta solo se una **verifica di disponibilità** resta senza risposta per `GESTORE_CHECK_FALLBACK_MINUTES`. In quel caso parte una chiamata Telnyx con l'assistente vocale, dentro la prossima fascia consentita.
- La chiamata pone la stessa domanda anonima, sul formato: «Hai un campo da calcio a N libero …?». Se il gestore aveva già detto sì ma non ha scelto il campo, la chiamata ha fase `choose_field` e chiede solo «quale?» tra i campi voluti. La risposta passa dal tool `record-structure-response` (con `field_name` quando i campi sono più d'uno).
- Se la verifica riceve risposta prima dell'inizio della fascia, la chiamata si annulla.
- La **notifica di prenotazione** non usa mai il fallback.
- **Richiesta di spostamento senza risposta (S6b, Trello #79/#80).** Il fallback vale anche per `gestore.move_request`, con la stessa attesa `GESTORE_CHECK_FALLBACK_MINUTES` (subito se il telefono è il canale principale): se la richiesta è ancora in attesa parte una chiamata `move.fallback_call` nella prossima fascia, solo se prima della scadenza della richiesta. L'assistente dice «{Giocatore} chiede di spostare la prenotazione {codice}, {campo}, da {slot} a {nuovo slot}. Va bene?» e registra sì/no con il tool `answer-move-request`; una chiamata senza risposta registrata si ripete ogni `PHONE_RETRY_INTERVAL_MIN` fino a `PHONE_RETRY_MAX`, dentro le fasce; a tentativi esauriti la richiesta resta in attesa fino alla scadenza (`booking.move.fallback_call.escalated`).
- La **chiamata informativa** per l'annullamento del giocatore (gestore con il telefono come canale principale, §4) non è un fallback, ma a differenza dell'avviso di prenotazione resta dentro le fasce di chiamata: fuori fascia slitta all'apertura successiva, senza fasce abilitate non parte (escalation registrata `booking.cancelled.call.escalated`; dopo l'inizio della partita la chiamata non parte più: `booking.cancelled.call.expired`).

## 6. Calendario e deleghe (UC18, UC28, UC31–UC33, UC36)

**Viste**
- Giorno e Settimana per campo, con la selezione «Campo: … ▾» e la navigazione «‹ Oggi ›».
- Sette stati distinguibili per testo e simbolo:

| Simbolo e testo | Stato |
|---|---|
| … Da verificare | `UNKNOWN` / `CHECKING` |
| ✓ Verificato | `VERIFIED_FREE` |
| ✦ Affidato a {agentName} | `DELEGATED_FREE` |
| ● C'è Campo | `BOOKED` |
| ↗ Esterno | `EXTERNAL_BUSY` |
| × Chiuso | `CLOSED` |
| ! Conflitto (solo righe esistenti, D27) | `CONFLICT_REPORTED` |

- La griglia usa fasce da 90 minuti a partire dall'apertura configurata (default 14:00–23:00). Le occupazioni esterne possono avere intervalli arbitrari e coprono tutte le fasce con cui si sovrappongono.

**Delega**
- **Singola (UC31):** si seleziona uno slot libero, poi «Affida a {agentName}», il riepilogo «Stai affidando a {agentName}», «Conferma delega» e infine «Delega attiva». Testo: «{agentName} potrà prenotarlo senza chiederti conferma.»
- **Multipla (UC32):** la selezione o la fascia elenca gli slot inclusi ed esclusi («Libero · incluso», «Occupazione esterna · escluso»). Nessuna modifica alle occupazioni preesistenti.
- **Ricorrente (UC33):** Campo, Giorni, Orario, Periodo, Eccezioni, poi «Controlla le occorrenze». Il riepilogo mostra gli slot nel perimetro, quelli liberi delegabili e quelli già occupati (esclusi). Le modifiche successive valgono solo per le occorrenze future.
- **Da tastiera (UC36):** selezione multipla con focus visibile e frecce. Gli stessi comandi sono disponibili in chat.

**Revoca (UC28)**
- «Riprendi controllo» vale solo per le occorrenze **future e ancora libere**. Quelle già prenotate restano escluse («Prenotato · C'è Campo · escluso»).
- Dopo la revoca, {agentName} verifica di nuovo la disponibilità.

**Effetto della delega**
- Gli slot `DELEGATED_FREE` sono prenotabili **subito**, senza chiedere SÌ.
- Per il giocatore manuale che non ha quello slot come prima scelta compare: «Questo slot è affidato a {agentName}. Per te è un'alternativa» (UC30).

## 7. Conflitto (UC17)

0. «Segnala variazione» apre il selettore «Che cosa è cambiato?» con due azioni: «Avvisa il giocatore» (`/gestore/prenotazioni/:id/variazione/avviso`) e «Annulla la prenotazione» (`/gestore/prenotazioni/:id/variazione/annulla`, il flusso qui sotto). **Avviso:** campo «Messaggio» (massimo 300 caratteri), nota «La prenotazione resta valida. Il giocatore riceve il messaggio.», comando «Invia avviso», conferma «Avviso inviato.». Nel dettaglio di una prenotazione `BOOKED` gli avvisi inviati stanno nella sezione «Avvisi inviati», ognuno con «Rimuovi» (non avvisa il giocatore). In chat {agentNameMid} propone l'avviso («Invia avviso») e lo manda solo dopo la conferma esplicita; con più prenotazioni e nessun codice chiede «Di quale prenotazione parli?». Un problema che non impedisce di giocare è un avviso, non un annullamento (D25).
1. Il gestore sceglie «Annulla la prenotazione» e risponde per `#CC-xxxx`. Opzioni, senza una scelta di partenza: «Chiusura», «Prenotazione esterna» (al giocatore resta «Già occupato») e «Altro». Con «Altro» il campo «Motivo» è **obbligatorio** (almeno 3 caratteri): senza motivo la segnalazione non parte da nessun canale (web, WhatsApp, Telegram, chat, assistente, telefono), perché il giocatore lo legge. Con «Chiusura» e «Prenotazione esterna» il dettaglio è libero; il comando sul web è «Invia segnalazione» (nota del modulo: «La prenotazione viene annullata e il giocatore riceve il motivo. L'orario resta bloccato in calendario.»). In chat {agentNameMid} mostra «Annullo la prenotazione #CC-xxxx. Motivo per il giocatore: «…»» e attende la conferma esplicita con il pulsante «Annulla la prenotazione»; testi segnaposto come «altro» o «nessun motivo» valgono come motivo mancante. Su WhatsApp e Telegram il tocco su «Segnala variazione» non mostra più i tre bottoni (vedi §9): i bottoni `cfr:` esistono solo nei messaggi già consegnati e funzionano così. Anche lì «Prenotazione esterna» e «Chiusura» non annullano al tocco: {agentName} risponde «Annullo la prenotazione #CC-xxxx. Motivo per il giocatore: «…». Rispondimi sì per confermare.» e solo un «sì» scritto annulla (azione silenziosa nella chat del gestore). Sui bottoni di WhatsApp e Telegram «Altro» non segnala: {agentName} chiede «Qual è il motivo? E si può giocare lo stesso? Scrivimelo: lo riporto al giocatore.» e poi, secondo la risposta, annulla (`cancel_booking`, bloccante) o manda un avviso (`add_booking_note`, non bloccante).
2. Il booking passa **subito** a `CANCELLED` (D27: `cancelled_by = gestore`, `cancel_reason = structure`) e l'orario resta bloccato in calendario: evento esterno `closed` («Chiusura» e «Altro», con il motivo come nota; il gestore può liberarlo dal calendario) o `busy` («Prenotazione esterna»). La timeline si registra: Disponibilità verificata, Prenotazione registrata, Occupazione esterna. La nota del modulo dice: «La prenotazione viene annullata e il giocatore riceve il motivo. L'orario resta bloccato in calendario.». Il comando resta «Invia segnalazione» sul web; in chat il pulsante di conferma è «Annulla la prenotazione», preceduto da «Annullo la prenotazione #CC-xxxx. Motivo per il giocatore: «…»».
3. Il giocatore riceve «Prenotazione annullata» con il motivo scritto dal gestore (o l'etichetta, mai solo «Altro» senza testo) e, se la sua ricerca aveva altre strutture, con «Vuoi che cerchi un altro campo alla stessa ora?». I comandi in chat sono «Cerca un altro campo» / «No, grazie»; nella pagina della prenotazione annullata: «Annullata dalla struttura: {motivo}.» e «Cerca un altro campo». Il gestore vede nel dettaglio «Annullata dopo la tua segnalazione: {motivo}»; per una prenotazione annullata da una chiusura vede «Annullata per chiusura: {motivo}» (il motivo è la nota della chiusura, «Chiusura» se manca).
3 bis. **«Altro» bloccante o no:** sul web il selettore separa «Avvisa il giocatore» (non bloccante, D25) da «Annulla la prenotazione» (bloccante). Su chat, WhatsApp, Telegram, bottone `cfr:o` e voce {agentNameMid} chiede «Qual è il motivo? E si può giocare lo stesso?»: se impedisce di giocare usa `cancel_booking` (reason `other`, details = motivo), se si può giocare lo stesso usa `add_booking_note`. A voce il tool `report-conflict` ha il parametro facoltativo `blocking`: `false` crea un avviso («Va bene, avviso il giocatore. La prenotazione resta valida.»), `true` annulla («Fatto: la prenotazione è annullata e il giocatore riceve il motivo.»); senza `blocking` con «altro» l'assistente chiede «Si può giocare lo stesso, oppure impedisce di giocare?».
4. **Solo righe esistenti** (`CONFLICT_REPORTED` create prima di D27): l'alternativa va **autorizzata** dal giocatore («Autorizza questa alternativa») e mostra le differenze di prezzo. Esempio: «Sporting Club · €100 → Olimpia · €90». Sotto l'elenco c'è sempre «Annulla la prenotazione»: o si autorizza un'alternativa, o la prenotazione si chiude senza nulla di fatto (`CANCELLED`, conflitto `declined`; il gestore non viene avvisato e non c'è addebito). Poi {agentName} propone di riprovare con un altro orario. Se il giocatore non risponde, all'orario di inizio la prenotazione si chiude allo stesso modo, senza avvisi.
4 bis. **Annullamento del giocatore:** da `CONFLICT_REPORTED` il giocatore può annullare anche con il pulsante «Annulla la prenotazione» della pagina di dettaglio o {conAgent} (D26): il conflitto si chiude `declined` e la prenotazione `CANCELLED` con `cancelled_by = player`, `cancel_reason = player`. Come un rifiuto, **il gestore non riceve `gestore.booking_cancelled`** (la sospensione l'ha decisa lui) e lo slot non si riapre; il calendario si aggiorna comunque (`calendar.updated`, `booking.updated`).
5. Nessuna cancellazione silenziosa: il giocatore riceve sempre «Prenotazione annullata» con il motivo. Per le **righe `CONFLICT_REPORTED` esistenti** vale ancora l'unica eccezione: senza risposta, all'orario della partita la prenotazione si annulla da sola; con 0 alternative si chiudevano subito. Le nuove segnalazioni non entrano più in quello stato.

## 8. Prova e abbonamento (UC22, simulati) — decisione D1

| Stato | Badge | Azione principale |
|---|---|---|
| `setup` | «Configura {agentName}» | «Attiva la prova · demo» |
| `trial` | «Prova gratuita» + «N giorni rimanenti» | «Gestisci abbonamento» |
| `ending` | «Prova in scadenza» | «Continua con un abbonamento» |
| `active` | «Abbonamento attivo» | «Gestisci abbonamento» |
| `expired` | «Prova terminata» | «Attiva l'abbonamento» |

- Con `expired`, le nuove operazioni di {agentName} sono sospese. Booking, storico e segnalazioni restano disponibili.
- Nessun pagamento reale. Lo stato dell'abbonamento lo cambia solo l'admin dalla scheda struttura.
- Nessun contatore consumi (D19).

## 9. Chat del gestore (UC18)

- Chat con la card del servizio (prova). A chat vuota (#84) lo stato vuoto con l'illustrazione del libro mastro, occhiello «AL CALENDARIO PENSO IO», titolo «Che variazione segniamo?» e «Dimmi cosa è occupato o cosa mi affidi. Ti chiedo conferma e aggiorno il calendario.», che sparisce appena il gestore invia un messaggio (al suo posto un h1 visibile solo agli screen reader, «Chat con {agentName}»); avviso di cancellazione e card della prova restano sotto, anche a chat piena. Verifiche e prenotazioni non stanno più qui: sono nella pagina **Notifiche** (`/gestore/notifiche`), raggiunta dalla campanella in intestazione (pallino acceso con almeno una verifica in attesa; solo in app, decisione D21).
- Ogni riga delle Notifiche apre il Calendario con una card di dettaglio sopra: «Sì, libero» / «No, occupato» per la verifica, «Segnala variazione» per la prenotazione. Le push puntano allo stesso dettaglio (`/gestore/calendario?verifica=<id>` o `?prenotazione=<id>`).
- Il composer usa «Comunica una variazione…».
- Strumenti di lettura e scrittura sulle prenotazioni: `list_bookings` (prossimi 7 giorni o un giorno, al massimo 15), `booking_details` (stato, avvisi inviati, problema segnalato) e `add_booking_note` (proposta «Invia avviso», comando `g_note_send`, conferma esplicita). `cancel_booking` annulla **subito** la prenotazione (chiusura, prenotazione esterna, «altro» bloccante: pulsante «Annulla la prenotazione» dopo «Annullo la prenotazione #CC-xxxx. Motivo per il giocatore: «…»»); davanti a un «altro» {agentNameMid} chiede il motivo e se impedisce di giocare: se impedisce usa `cancel_booking`, altrimenti `add_booking_note`. Con più prenotazioni e nessun codice chiede quale: con più prenotazioni in arrivo l'ultimo avviso vale solo se ha meno di 30 minuti, altrimenti chiede; scelta senza codice, la conferma dice anche campo e orario («Annullo la prenotazione #CC-xxxx (Campo 2 · sab 22/11 18:00). Motivo…»).
- **Avvisi in memoria e contesto (S4).** Ogni avviso in uscita al gestore (`check.request`, `booking.notice`, `gestore.conflict_ack`, `gestore.booking_cancelled`) entra nella chat del canale su cui è **davvero arrivato** (anche dopo un ripiego WhatsApp → Telegram → email); la chat si crea se manca. Con più membri solo la chat del destinatario risolto. La PWA del gestore riceve solo la memoria (nota e `scope.lastNotice`), nessun messaggio. La risposta a un «Sì, libero» che prenota è essa stessa l'avviso `booking.notice` e viene registrata allo stesso modo. Dedupe in `scope.noticeKeys`: `check:<id>`, `notice:<bookingId>`, altrimenti `ob:<riga outbox>`.
- **A cosa risponde un messaggio.** `scope.lastNotice` = `{kind, bookingId?, checkId?, requestId?, searchId?, optionId?, at}`; il prompt ha la riga «Ultimo avviso in questa chat: …» più le **verifiche in attesa in dettaglio** (max 8: struttura, formato, orario; anonime) e le **prenotazioni dei prossimi 7 giorni** (max 15: codice, campo, orario, giocatore, avvisi inviati). `add_booking_note`, `cancel_booking`, `booking_details` senza codice usano la prenotazione dell'ultimo avviso (meno di 48 ore, ancora pertinente), altrimenti l'unica candidata, altrimenti `which_booking` («Di quale prenotazione parli?»): «annullala, è chiusa» dopo l'avviso di una prenotazione riguarda quella.
- **Scelte a parole (D37).** Su WhatsApp/Telegram le scelte non portano numeri e il codice esegue solo forme esatte (un «sì»/«no» secco su una sola azione fresca, l'etichetta intera, il solo nome, un ordinale esatto, una parola di un motivo); ogni altra frase va al modello con le solite autorizzazioni. Annullamento senza motivo: elenco puntato «Prenotazione esterna», «Chiusura», «Altro» e «Qual è il motivo? Scrivimelo.»; solo «chiusura», «esterna», «altro» o l'etichetta scelgono il motivo (mostrano la conferma, non annullano; «Altro» chiede il motivo a parole), «è chiusa», «non è chiusura», «no» vanno al modello. Conferma dell'annullamento: «Dimmi sì per confermare.»; «annulla» da solo non conferma, e un «sì» dopo l'esito di un'altra azione (scelte portate avanti) non annulla nulla. Più conferme insieme si nominano dal codice, con il «sì» davanti («sì #CC-…»). Più verifiche o eventi: «Scrivimi il campo, tipo «Campo 1», e se è libero o occupato»; vale solo «Campo 1 libero» / «Campo 1 occupato», il resto va al modello. «Di quale prenotazione parli?» chiude con «Quale? Scrivimi il codice, oppure il campo e il giorno.». Gli avvisi al gestore restano come sono.
- **«Sì»/«no» scritto su WhatsApp/Telegram.** Dopo una verifica un «sì» **secco** («sì», «sì libero», «libero», «ok», «certo», «va bene»; «sì, alle 21» no) risponde a **quella** verifica senza il modello solo se è l'unica in attesa (controllo sul DB al momento della risposta), è l'ultimo avviso della chat e in chat non c'è già una conferma in attesa; un «no» secco registra subito il no (come il tocco) e chiede l'intervallo come facoltativo. Con più verifiche in attesa decide il modello, che le vede in dettaglio. I pulsanti `chk:`/`chf:` restano. Il nome del campo scritto dopo il «sì» (`answerTypedField`) vale solo se la frase è **solo** il nome o il numero (max 40 caratteri, 4 parole, nessuna parola di comando o di orario): «sposta la prenotazione sul campo 2» o «annulla quella delle 18» vanno all'agente.
- **«Segnala variazione» (`cfl:`)** su WhatsApp/Telegram non mostra più i bottoni dei motivi: risponde «Che cosa è cambiato? Puoi avvisare il giocatore di un problema o annullare la prenotazione. Scrivimelo.» e imposta `lastNotice` su quella prenotazione (nessun turno col modello). Gli handler `cfr:` restano per i messaggi già consegnati.

- **Richiesta di spostamento del giocatore (S6a).** Il prompt del gestore elenca le **richieste in attesa** (anche oltre i 7 giorni: codice, campo, orario, giocatore, nuovo orario, prezzo se cambia, messaggio) e ogni prenotazione con una richiesta lo dice; la riga «Ultimo avviso» (richiesta del giocatore di spostare la partita) vale solo finché la richiesta è `pending`. Su WhatsApp/Telegram l'avviso `gestore.move_request` arma un «sì»/«no» silenzioso (azioni `g_move_answer`, rispettando la regola «in attesa» di S4); il «sì» scritto autorizza **solo** `moveans:<requestId>:accept` e il modello chiama `answer_move_request` (accetta: conferma «Accetta lo spostamento»; rifiuta: nessuna chiave, il dominio verifica struttura e stato). Risposte fisse: «Fatto: la prenotazione è spostata.» / «Va bene, la prenotazione resta com'è.». Strumento e regole compaiono solo con `MOVE_REQUESTS` acceso.
- **Pulizia all'orario della partita (S5).** All'orario di inizio di una prenotazione le azioni in sospeso, le proposte e gli avvisi su quella prenotazione escono dalle chat dei gestori della struttura (responsabile e membri); la memoria riparte pulita a chat quieta. La cronologia si svuota solo se il gestore non ha altre prenotazioni future attive né verifiche in attesa: con molte prenotazioni la sua cronologia resta. Vedi `01-flusso-prenotazione.md` §8.1.

## 10. API (contratto)

| Metodo e percorso | Uso |
|---|---|
| `POST /api/gestore/register`, `POST /api/gestore/phone/otp/*` | UC27 |
| `GET/PUT /api/gestore/structure`, `GET/POST/PUT /api/gestore/fields[/:id]` | struttura e campi |
| `GET /api/gestore/checks`, `POST /api/gestore/checks/:id/answer` `{answer: yes|no, fieldId?, busyFrom?, busyTo?, reason?}` | verifiche per struttura e formato (`footballType`, `candidates`, `yesAt`); `fieldId` sceglie il campo dopo il sì |
| `POST /api/gestore/external-events`, `PATCH/DELETE /api/gestore/external-events/:id` | occupazioni esterne |
| `POST /api/gestore/closures` `{structureId, ranges: [{from, to}] (1–31), note?}` (header `idempotency-key`), `POST /api/gestore/closures/preview` `{structureId, ranges}`, `POST /api/gestore/closures/reopen` `{structureId, from, to}` | chiusura di tutta la struttura (§3.1): `201 {status: applied|duplicate, conflictBookingIds}`; anteprima `{bookings: [{id, code, fieldName, startAt, endAt}]}`; riapertura `{status}` (404 `not_found` se non c'è una chiusura con quell'intervallo); 422 `invalid_interval`, 403 su un'altra struttura; ogni evento di `GET /api/gestore/calendar` porta `structureWide` e `wholeDay` |
| `GET /api/gestore/calendar?fieldId&from&to` | calendario |
| `POST /api/gestore/delegations` `{kind: single|multi|recurring, …}`, `POST /api/gestore/delegations/preview`, `POST /api/gestore/delegations/:id/revoke` | deleghe |
| `GET /api/gestore/bookings/:id`, `POST /api/bookings/:id/conflict` | dettaglio (con `notes[]`, gli avvisi attivi) e conflitto |
| `POST /api/move-requests/:id/answer` `{answer: accept|decline, reason?}` (header `idempotency-key`) | il gestore risponde alla richiesta di spostamento del giocatore: `accepted`, `declined`, `duplicate`; 409 `not_available` (slot non più libero, richiesta chiusa), `not_pending`, `expired`; il dettaglio della prenotazione porta `moveRequest` |
| `POST /api/gestore/bookings/:id/move-requests` `{startAt, fieldId?, note?}` (header `idempotency-key`) | il gestore chiede al giocatore di spostare la partita: `requested`, `duplicate`; 409 `slot_not_free`, `request_pending`, `booking_not_active`, `disabled`; 422 `invalid_field`, `same_slot`, `start_in_past`, `no_player`; risponde il giocatore con `POST /api/move-requests/:id/answer`, il gestore ritira con `.../cancel` |
| `POST /api/gestore/bookings/:id/notes` `{text}` (header `idempotency-key`), `DELETE /api/gestore/bookings/:id/notes/:noteId` | avviso sulla prenotazione e sua rimozione |
| `GET/PUT /api/gestore/channels`, `PUT /api/gestore/call-windows` | canali e fasce |
| `GET/PUT /api/gestore/service-state` | abbonamento (stato simulato) |

Webhook in ingresso: WhatsApp (bottoni), Telegram (callback query) e voce (tool) passano dallo stesso servizio di dominio delle API.
