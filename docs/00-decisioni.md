# 00 · Registro delle decisioni

**Aggiornato:** 2026-11-17
**Gerarchia delle fonti:** questo registro **>** documenti `01`–`07` **>** `archivio/`.

Il nome dell'agente e il brand sono variabili d'ambiente (`AGENT_NAME`, `BRAND_*`). Nei documenti si usa «Orietta» e «C'è Campo» solo come valori attuali di esempio. Nell'interfaccia vanno scritti `{agentName}` e `{serviceName}`.

## 1. Decisioni di prodotto

| # | Tema | Decisione | Origine |
|---|---|---|---|
| D1 | Crediti e monetizzazione | Si segue solo il design. Gestore: stati di prova e abbonamento **simulati** (UC22: setup, trial, ending, active, expired) e contatore «Consumi {agentName}» (contatore **rimosso**: D19). Giocatore: **nessun wallet**, bonus o garanzia. WAL e BUD diventano `futuro/`. | Utente, 2026-11-01 |
| D2 | Fallback telefonico al gestore | Se una **verifica di disponibilità** non riceve risposta entro `GESTORE_CHECK_FALLBACK_MINUTES`, il sistema chiama, ma solo nelle fasce consentite (UC34). Se il canale principale del gestore è il **telefono**, la chiamata parte **subito** se il momento cade in una fascia consentita, altrimenti all'apertura della fascia successiva. La **notifica di prenotazione** va sul canale preferito e non fa cascata per mancata risposta; se il provider **rifiuta** l'invio in modo definitivo (messaggio mai consegnato), lo stesso invio (verifica o notifica) viene ritentato sugli altri canali attivi e verificati dello stesso destinatario (una volta ciascuno, nell'ordine WhatsApp → Telegram → Email), mai sul telefono. Il retry telefonico scatta solo per mancata risposta, con `PHONE_RETRY_INTERVAL_MIN` e `PHONE_RETRY_MAX` (UC35). | Utente |
| D2 bis | Canale principale predefinito del gestore | Telefono verificato finché non viene scelto un canale verificato tra WhatsApp, Telegram ed Email (UC34 + UC35). | Lettura combinata di UC34 e UC35 |
| D3 | Riepilogo per ricerca | Il riepilogo UC03 è **sempre in sola lettura** (nessun flag). La modalità automatica/manuale si sceglie per questa sola ricerca sul modulo (casella «Prenotazione automatica», valore iniziale dalle preferenze) o in chat; il predefinito si cambia solo da Account → Preferenze campi. «Salva come predefinito» non esiste più. Con «Avvia ricerca disponibilità» si crea uno snapshot immutabile. | Utente |
| D4 | Notifiche push | Web Push sempre attivo **in aggiunta** al canale principale. Il permesso si chiede all'avvio della prima ricerca. Nessuna card nuova in UC24. | Utente |
| D5 | Admin | Incluso nella demo: login separato con TOTP, strutture, scheda a tab, wizard in 6 passi. Fonte: il design dell'admin (2026-11-03); supera il mockup `docs/riferimenti/mockup-site/`, che resta solo come riferimento storico. Gli elementi di demo del design non si implementano (D20): badge «MOCKUP · DATI DEMO», sezione «ESPLORA IL MOCKUP», «Note di progetto», footer «Proposta UX/UI · Ottobre 2026». Nei controlli reali le parole demo/mockup/dimostrativo sono tolte dal testo. Vedi `06-admin.md`. | Utente |
| D6 | Ricerche attive | **Una sola** ricerca attiva per giocatore. Per cambiarla: interrompi e crea una nuova richiesta (UC11). | Utente |
| D7 | Linguaggio visivo | Le **Tavole** sono il design system ovunque. Le schermate presenti solo come «Sites mobile» (UC18, 22, 24, 27, 34, storico vuoto) vanno ridisegnate in stile Tavole **con gli stessi testi**. L'header «MOCKUP · DATI DEMO» non esiste più: con D20 non ci sono più modalità o badge demo. | Utente |
| D8 | Reportistica | Nella demo: ogni costo (token, minuti, messaggi) è legato a un'operazione e a una struttura per quantificare il prezzo al gestore. Vedi `07-reportistica-consumi.md`. | Utente |
| D9 | Brand e agente | Tutti i nomi sono variabili, letti a runtime (`GET /api/config`): non si scrivono come letterali in codice, prompt o template. | Utente |
| D10 | Ricerca | Ricerca parallela su tutte le strutture ammesse (per struttura e formato dal D22). Verifica single-flight per struttura, formato e orario, FIFO sulla prima scelta effettiva, poi auto ON, poi click manuali. Nessun hold e nessun timer. Commit atomico. | FO §0 |
| D11 | Raggio | 0–48 km (UC04 «10 km · intervallo 0–48 km», FO §2.1). | Design |
| D12 | Gestore | Ha un account, una chat, il calendario e la delega dei campi (UC18, UC27, UC31–36). | Design + FO §1 |
| D13 | Accesso giocatore | Email e password, Google (solo se configurato), passkey. Recupero password **via link**. Verifica email **via OTP**. Telefono via OTP Telnyx Verify. Identità via SPID **o** CIE. | Design UC25–26 + REG |
| D13 bis | Gate prenotazione | Per inviare una ricerca servono email, telefono **e** identità verificati (UC26 tre passi). Il telefono non si può saltare per prenotare. Il campo è «Nome» (non «username»). CIE: nessun adapter nel repo e il percorso simulato è stato rimosso (D20). In staging SPID passa da `spid-testenv2`. In production servono l'accreditamento AgID o un aggregatore prima che chiunque possa prenotare: è un blocco consapevole. | Design UC26 |
| D14 | Telefono e giocatore | Nessuna telefonata da o verso il giocatore. | LEGGIMI, REG §16 |
| D15 | Sport | Solo calcio a 5, 7, 9 e 11. Durata fissa di 90 minuti. Prezzo per 90 minuti. | Design UC04, ADM §7 |
| D17 | Motore conversazionale | **Voce:** l'AI Assistant di Telnyx conduce la conversazione telefonica; il backend fornisce variabili dinamiche e tool webhook (`record-structure-response`, `report_conflict`, `record_external_event`), che chiamano gli stessi comandi di dominio. **Testo** (PWA, WhatsApp, Telegram): orchestratore OpenAI del backend. Telnyx è scelto solo perché rende meglio al telefono. | Utente, 2026-11-01 |
| D18 | Report dei consumi | Il report serve al titolare per capire **quanto costa ogni operazione**. La fatturazione vera arriverà con l'abbonamento della struttura a fine prova. L'unità è il **ciclo di prenotazione**, cioè tutto quello che nasce da una ricerca, legato alla prenotazione qualunque struttura la concluda. Il costo di una verifica condivisa va per intero alla ricerca che l'ha aperta. Il dettaglio per caso d'uso segue la granularità del design. La vista per struttura resta informativa. Dettaglio in `07` §11. | Utente, 2026-11-02 |
| D19 | Contatore consumi del gestore | **Rimosso dalla PWA del gestore**, nonostante il design (UC06/UC13/UC22): è un'informazione che il gestore non saprebbe leggere. Consumi e crediti si vedono solo nel report admin. Non esiste più `GET /api/gestore/usage` o `/consumption`. Supera D1 nella parte sul contatore. | Utente, 2026-11-02 |
| D20 | Ambienti | Tre ambienti, `APP_MODE` = `dev` \| `staging` \| `production`, obbligatorio. Il codice è lo stesso: cambia solo la configurazione (`04-architettura-ambienti.md`). La **demo è il flusso reale in staging**: da admin si registra la struttura davanti al gestore, ci si registra come giocatore e si fa una prenotazione vera. Gli strumenti demo e di simulazione sono rimossi ovunque, anche in dev (pannello simulatore, cambio ruolo, le route demo dell'API, badge, CIE simulata, provider simulati, dry-run). Il reindirizzamento dei canali su un numero di prova è abbandonato. | Utente, 2026-11-03 |
| D16 | Provider | Telnyx per voce, WhatsApp e Verify. Telegram Bot API. Resend per le email. OpenAI per l'orchestratore testuale e la trascrizione. Wazzup non è più usato. | LEGGIMI |
| D21 | Notifiche del gestore | Chat ripulita: restano solo la chat, il titolo e gli avvisi (eliminazione, prova). Verifiche e prenotazioni stanno nella pagina **Notifiche** (`/gestore/notifiche`), raggiunta dalla **campanella** nell'intestazione. Il pallino della campanella è acceso finché c'è almeno una verifica in attesa (nessuna tabella nuova, nessuno stato «letto»). Notifiche **solo in app**. Ogni riga apre il Calendario con il dettaglio sopra (rispondi alla verifica o «Segnala variazione»); il Calendario si intitola «Calendario» con il sottotitolo «Disponibilità e deleghe dei tuoi campi.». Niente chip di suggerimento. Dopo la risposta si torna alle Notifiche. Nel dettaglio compare il nome di battesimo del giocatore. | Utente (Trello #32) |
| D22 | Prenotazioni per struttura | **Gestore e struttura sono 1:1**, quindi la verifica è per `(struttura, formato, orario)`: il gestore riceve **una sola** domanda («Hai un campo libero?») anche se la struttura ha più campi dello stesso formato; col sì, se i campi possibili sono più d'uno, gli si chiede «Quale campo è libero?». Il giocatore vede **una riga per struttura**; il **formato è obbligatorio** in ogni ricerca (`football_type_required`). Il prezzo della riga è un intervallo «€ X–€ Y» (un solo prezzo se uguali) finché non c'è un campo assegnato, poi il prezzo esatto. Preferenze (ordine ed esclusioni) **per struttura**: nella migrazione una struttura prende la posizione del suo primo campo ed è esclusa solo se lo erano tutti i suoi campi attivi. **Perché le «gambe» per campo:** le opzioni di ricerca restano **una per campo** (non una riga per struttura), così calendario, prenotazione, deleghe, `settleAfterBooking` e `markBusy` continuano a lavorare sul campo e il prezzo resta obbligatorio; verifiche, arbitraggio e vista del giocatore ragionano sul gruppo (ricerca, struttura). **Pulsanti con indice:** la scelta del campo usa `chf:<checkId>:<ord>`, dove `ord` è l'indice stabile del campo nella verifica, perché un UUID di campo non entra nei 64 byte dei `callback_data` di Telegram. **WhatsApp:** fino a 3 campi bottoni, da 4 a 10 una lista, **oltre 10 una domanda aperta** dentro la finestra di 24 ore (il gestore scrive il nome). **No:** tutti i campi candidati sono occupati solo per l'orario richiesto (l'intervallo più largo solo con un candidato vivo). **Sì senza scelta:** dopo `GESTORE_FIELD_CHOICE_MINUTES` (10) la chiamata di riserva chiede solo quale campo, poi la verifica scade. L'email resta informativa. Il template WhatsApp del #46 cambia di conseguenza (struttura, «Campo: calcio a N», «Hai un campo libero?»). Dettagli in `01` §0, §2, §4, §5 e `03` §2. | Utente (Trello #45, #47) |
| D23 | Foto del campo e campo preferito | **Foto:** il gestore (e l'admin) carica una foto per campo (JPG, PNG o WebP, **5 MB** al massimo). Il server la valida dal formato reale, la ridimensiona (lato lungo 1600) e la salva in **WebP** con `sharp` su un **volume Docker con nome `uploads`** sul NAS (`UPLOADS_DIR`); in `fields.photo_key` sta solo la chiave. URL pubblico `/api/fields/:id/photo?v=...` (senza sessione, `v` = versione corrente, cache immutabile solo con la versione giusta). I file si cancellano **dopo il commit** alla sostituzione, alla rimozione e all'eliminazione della struttura. **Senza foto** il campo mostra il disegno del campo con il colore del formato: token `--color-pitch-5/7/8/9/11` (il 5 viene dal design, gli altri li ha proposti Fable e sono approvati il 2026-11-17) più `--color-pitch-line` e `--color-pitch-label`. **Preferito:** un solo campo preferito per (struttura, formato); serve **solo** a decidere quale foto vede il giocatore quando le opzioni di una struttura sono raggruppate (D22), non cambia ordine, ricerca o prenotazione. **Regola stretta:** si usa la foto del preferito; se non c'è un preferito, quella del primo campo attivo in ordine alfabetico; se quel campo non ha foto, niente foto (nessun ripiego sulle foto di altri campi). | Utente (Trello #12, #13) |
| D24 | Bottoni | Un solo `ActionButton` con tre varianti: **primary** pieno verde, **secondary** tenue senza bordo (`--color-section`), **tertiary** bianco con bordo 1px (`--color-rule`); `danger` su primary e secondary. Taglie `md` 48px raggio 10 (app), `sm` 40px raggio 7 e `xs` 32px raggio 7 (admin). Niente più pillole: per la forma dei bottoni supera D7. Specifica e mappa d'uso in `09-bottoni.md`. Le altre divergenze dal design (input, card, dialog, chip) restano come sono. | Utente (Trello #17) |
| D25 | Avviso del gestore su una prenotazione (non la annulla) | Un problema che non impedisce di giocare (docce, spogliatoi, parcheggio) è un **avviso**, non un annullamento: il gestore scrive un messaggio da 3 a 300 caratteri sulla prenotazione `BOOKED` non ancora finita, il giocatore lo riceve (template WhatsApp `comunicazione_prenotazione`, push, chat) e lo rilegge nel dettaglio sotto «Comunicazioni dalla struttura». La prenotazione resta valida. Il gestore può rimuovere l'avviso («Rimuovi»): la rimozione non avvisa nessuno. Si invia dalla pagina (`/gestore/prenotazioni/:id/variazione/avviso`) o in chat con Orietta (proposta «Invia avviso» e conferma esplicita). Dati nella tabella `notices`, generica per le note su struttura e campo di #63 (qui solo con `booking_id`). Il costo segue il `booking_commit` della prenotazione, nessun nuovo tipo di operazione. | Utente (Trello #79) |

## 2. Incongruenze trovate e come sono risolte

### 2.1 Flusso operativo 25/10 rispetto ai piani precedenti

| # | Incongruenza | Risoluzione |
|---|---|---|
| 1 | Raggio 1–100 km (FUN §6.1, REG §20) contro 0–48 km (FO §2.1) | 0–48 km (D11) |
| 2 | «Niente pagina Preferiti» (FUN §5.1, REG §20) contro lista completa ordinata nel profilo (FO §2.1) | Lista nel profilo (UC29). Il modulo e il riepilogo la usano come default modificabile per la singola ricerca (UC03/04). |
| 3 | Esclusione che richiede una nuova autorizzazione (FUN §5.3, §15) contro esclusione categorica (FO) | Categorica: «Un campo escluso non verrà contattato né prenotato» (UC29). |
| 4 | Ricerca sequenziale (FUN §8) contro parallela (FO §0.5) | Parallela |
| 5 | Blocco interno e hold (FUN §11, ADM §12, WAL §10) contro «Nessuna HELD» (FO §3) | Nessun hold. Lo stato `HELD` del vecchio wallet non esiste nella demo. |
| 6 | Attesa e richiamata della struttura (FUN §10, REP) | Eliminate. La verifica ha solo due esiti, SÌ o NO, con un eventuale intervallo occupato (UC15). |
| 7 | Conferma verbale della struttura che vale come booking (FUN §3.5) | No. Il SÌ registra disponibilità. Il booking è il commit interno e il gestore riceve solo una notifica (FO §0.2, §0.11). |
| 8 | Avvisare le strutture non scelte (FUN §13.2) | Non serve, perché il SÌ non riserva nulla. |
| 9 | Parità tra risposte risolta per ranking (FUN §13.4) | Regole FO §5.1 |
| 10 | Coda per risorsa con priorità (FUN §12) | FIFO solo tra le prime scelte, poi auto ON, poi corsa manuale (FO §5.1). |
| 11 | Scadenze delle proposte (FUN §18.4, §28.12) | Nessun timer di scelta (FO §0.9) |
| 12 | Strutture senza account (WHL §14, ADM §23) | Il gestore ha un account (D12). L'admin resta per la gestione centrale. |
| 13 | Calendario in sola lettura senza disponibilità inserite (ADM §11.5) | Calendario del gestore con delega (FO §7). L'admin vede gli stati e non inventa disponibilità. |
| 14 | Giocatore al telefono (FO §1) contro rifiuto della chiamata (WHL §9, REG §16) | Nessuna telefonia per il giocatore (D14). |
| 15 | Cascata di canali con priorità (ADM §8, §13) contro canale preferito unico (FO §6.2) | Canale preferito più fallback telefonico solo sulle verifiche (D2). |
| 16 | Orari di contatto bloccanti (ADM §9.5) contro solo informativi (FO §1) | Le fasce sono **bloccanti per le chiamate di fallback** e informative per i messaggi asincroni. |
| 17 | Chi configura i canali del gestore (ADM: l'admin; FO: il gestore) | Entrambi: il gestore dal proprio account (UC34), l'admin dalla scheda struttura. |
| 18 | Dati del giocatore inviati al gestore | Nome, cognome e telefono, solo dopo il commit (FO §6.1, UC20 «dati autorizzati»). |
| 19 | Stati UX vecchi (FUN §16) | Si usano gli stati di FO §3 più gli stati delle card `Risultato / pending|available|booked|unavailable|lost|external|conflict`. |
| 20 | Prezzo massimo | Filtro predefinito nel profilo e override per ricerca (UC04 «massimo € 100», UC29). |
| 21 | «Sport» generico (FO) | Solo calcio (D15) |
| 22 | Compensazione con chiamata alla struttura (FUN §13.5) | Incidente `CONFLICT_REPORTED` (motivo «Chiusura», «Prenotazione esterna» o «Altro»; con «Altro» il motivo scritto è obbligatorio e il giocatore lo legge), avviso, alternativa con consenso oppure «Annulla la prenotazione»: senza alternativa autorizzata la prenotazione si chiude (UC17, FO §8). |
| 23 | Crediti assenti in FO | Fuori dalla demo per il giocatore (D1) |
| 24 | Avvio da chat senza riepilogo esplicito (FO §2.2) contro riepilogo obbligatorio (FUN §6.5, REG §13) | Il riepilogo e l'autorizzazione sono sempre presenti (D3). |

### 2.2 Incongruenze tra i piani precedenti

| # | Incongruenza | Risoluzione |
|---|---|---|
| 25 | Pass, prova e abbonamenti residui nel piano funzionale | Rimossi. L'unica «prova» è quella del gestore, simulata (D1). |
| 26 | Budget residuo (WAL §6) | Rimosso |
| 27 | Sostituto sulla disdetta (FUN §20) contro nessuna lista d'attesa (WAL §10) | La disdetta del giocatore non è nella demo (`futuro/`). |
| 28 | Nome «Wazzup» nel file | Solo Telnyx (D16) |
| 29 | Link email (prototipo) contro OTP (REG) | OTP per verificare l'email, link per il recupero password (D13). |
| 30 | «Una ricerca attiva» non deliberata | Deliberata: una sola ricerca attiva (D6). |
| 31 | Precompilazione dall'ultima richiesta (FUN) contro preferenze del profilo (FO) | Preferenze del profilo. «Ripeti l'ultima partita» (UC01) è una scorciatoia esplicita. |
| 32 | Telegram: demo senza conferma PWA | La conferma PWA è richiesta anche in demo. |
| 33 | Retry telefonici | Compatibili. Limitati e solo su mancata risposta (D2). |
| 34 | Finestra di disdetta | Resta un dato anagrafico della struttura (ADM). Non serve alla demo. |

### 2.3 Incongruenze del vecchio design (storiche)

| # | Incongruenza | Risoluzione |
|---|---|---|
| F1 | UC22 «Prova e abbonamento» (nell'indice compare come «Consumi della struttura») | Stati di abbonamento. Il contatore consumi è stato rimosso (D19). |
| F2 | UC34: telefono come «Fallback · verificato» | D2 |
| F3 | Email come canale del gestore (UC34), assente in FO | Ammessa come canale principale per le notifiche dopo la verifica. |
| F4 | Header «digital mop®» nei frame Sites | D7, D9 |
| F5 | «La tua posizione» mostra il raggio 1–100 km | Si mantiene 0–48 km (D11): gli estremi dello slider sono «0 km» e «48 km». |
| F6 | «La tua posizione» scrive «Preferenza salvata sul dispositivo», ma la posizione e il raggio si salvano sul server (`player_prefs`) | Si tiene il testo del design. |
| F7 | «La tua posizione» non prevede «Rimuovi» | Niente «Rimuovi»: campo vuoto e «Salva posizione predefinita» azzerano la posizione. Comportamento non disegnato. |
| F8 | Il login mostra «Usa una passkey» (`I Action / Usa una passkey`) | Passkey tolta dal prodotto, frontend e backend, su richiesta dell'utente (2026-11-06). Il pulsante non compare più (chiave rimossa dal catalogo dei testi). |
| F9 | Sotto il composer c'è la nota «Testo e dettatura · stessa conversazione» | Dettatura sospesa e nota tolta del tutto, su richiesta dell'utente (2026-11-06). |
| F10 | UC26 mostra il menu di navigazione in tutti gli stati, e non prevede «Salta» | Il menu c'è solo nel contesto account (`/account/verifiche`, voce Account attiva); il wizard di registrazione (`/verifiche`) resta senza menu ed è in due passi: il primo ha solo il telefono e il pulsante «Continua», attivo dopo la verifica; il secondo (`?passo=altre`) ha email e identità e il pulsante secondario «Salta», subito attivo, con la nota «Senza email e identità verificate non potrai prenotare. Puoi completarle anche più tardi dal tuo account.». «Continua», «Salta» e la nota non sono nel design (`TODO(copy:app)`), approvati dall'utente (2026-11-07). Nel contesto account non compare mai lo Stato 3 «Sei pronto a prenotare.»: si vede sempre l'elenco dei tre passi. |
| F11 | «Richiesta inviata» ha il pulsante «Torna all’account demo», residuo del prototipo | Pulsante tolto. Al suo posto «Esci» (chiave esistente `account.logout`), che porta ad `/accedi`. Decisione dell'utente (2026-11-07). |
| F12 | L'eliminazione account è una «richiesta», con dialog di sola conferma (niente password) e nessun copy per email o annullamento | Richiesta con periodo di grazia `ACCOUNT_DELETION_GRACE_DAYS` (0 su staging = cancellazione immediata, default 30). Alla conferma si chiudono tutte le sessioni; un login entro il periodo annulla la richiesta con l'avviso «La richiesta di eliminazione dell’account è stata annullata.». Allo scadere: cancellazione vera (hard delete); le prenotazioni confermate restano senza utente; le strutture di cui era l'unico gestore passano a `suspended`, e l'admin le elimina con il DELETE esistente. Email di conferma «Account eliminato» / «Il tuo account CeCampo è stato eliminato. Le prenotazioni già confermate restano valide.». Testi non previsti dal design, approvati dall'utente (2026-11-07). Protezioni: rate limit `strict` e controllo Origin anti-CSRF; niente ri-autenticazione, come nel design. |

## 3. Testi

Il testo visibile è quello del catalogo in `web/src/copy/` (nato dal vecchio design, ora mantenuto a mano). Regole:

- I nomi dell'agente e del brand diventano placeholder.
- I testi completati a mano e ancora da rileggere (stati di errore, etichette admin…) sono marcati `TODO(copy:…)`.
  - L'implementazione li completa in modo minimale e coerente con FO.
  - **Il registro da rivedere è l'export `pendingCopy` di `web/src/copy/it.ts`** (fonti: `copy/generated.ts`, `copy/core.ts`, `copy/app.ts`, `copy/admin.ts`).
