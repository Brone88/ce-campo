# 06 — Admin: gestione strutture

Fonti, in ordine di precedenza: decisioni di progetto (piano "Decisioni prese") > flusso operativo 25/10 (FO) > mockup HTML in `docs/riferimenti/mockup-site/` (copy e struttura delle schermate) > vecchio piano ADM in `docs/archivio/` (solo regole di dominio ancora valide).

Per testi e layout fa fede l'admin implementato (D5); il mockup è un prototipo misto: si ignorano wallet, abbonamenti giocatore, link email e la pagina "Note di progetto" (rimossa).

Segnaposto per il copy: `{agentName}` (env `AGENT_NAME`) e `{serviceName}` (env `BRAND_SERVICE_NAME`). Nel mockup compaiono con nomi d'esempio; vanno sempre sostituiti dal segnaposto, mai scritti letterali.

## 1. Cosa cambia rispetto al piano ADM

| Tema | ADM (superato) | Modello attuale |
|---|---|---|
| Gestori | Senza account, solo contatti in whitelist | Hanno un account (autoregistrazione, UC27), un calendario con «Segna disponibile» (UC31-33, UC36) |
| Contatti | Cascata di priorità fra canali (telefono, WhatsApp, SMS, email, Telegram) | Un solo **canale preferito** per le notifiche di prenotazione, più il **telefono verificato come fallback** con fasce di chiamata. Niente cascata, niente SMS |
| Attesa/blocco | Blocco temporaneo "In attesa" con scadenza | Non esiste: nessun hold/timer (FO §0). Ricerca parallela, single-flight per slot |
| Disponibilità | Stati Sconosciuto / Disponibile / Occupato / In attesa / Prenotato | Stati del calendario centrale (sez. 8) |
| Crediti e penali | Citati come sistema centrale | Nessun wallet. Per il gestore solo lo stato di servizio simulato (sez. 5.2) |
| Persistenza | MongoDB | Postgres 16 con Drizzle |
| Admin | Creare/modificare strutture | Resta così, e in più può **assegnare o invitare un gestore** a una struttura |

Resta valido da ADM: stati struttura, regole di attivazione, prezzo per campo in centesimi, soglia unica di disdetta gratuita, divieto per l'agente di eseguire azioni amministrative, fuso `Europe/Rome`.

## 2. Responsabilità

- **Admin**: censisce strutture e campi, configura contatti, fasce, disdetta; assegna il gestore; consulta disponibilità e report.
- **Gestore**: gestisce il proprio calendario (compreso «Segna disponibile») e i propri canali dall'app (`/gestore/*`). L'admin non lo sostituisce nel dichiarare disponibilità.
- **Agente {agentName}**: legge i dati operativi tramite servizi di dominio; non modifica prezzi, tipologie, indirizzi, canali, fasce o soglia di disdetta.
- **Motore prenotazioni**: possiede gli stati reali dei calendari e delle prenotazioni. L'admin non crea prenotazioni.

## 3. Accesso amministratore

- Login **separato** dall'account giocatore/gestore. Nessuna registrazione pubblica; un utente SPID/CIE o gestore non acquisisce permessi admin.
- Credenziali da env: `ADMIN_EMAIL`, `ADMIN_PASSWORD` (confronto timing-safe) e secondo fattore **TOTP** con segreto `ADMIN_TOTP_SECRET`. Nessuna credenziale nel repository.
- Flusso: email + password, poi codice TOTP a 6 cifre, poi sessione admin.
- Cookie `HttpOnly`, `SameSite`, `Secure` in HTTPS; CSRF su ogni scrittura; rate limit sul login e blocco temporaneo dopo tentativi ripetuti; scadenza per inattività; logout lato server.
- Se una delle tre variabili manca, `/admin/accesso` mostra che l'admin non è configurato e rifiuta l'accesso. Non esiste un codice fisso: nel mockup «123456» era solo dimostrativo.
- Le credenziali e le sessioni admin non passano mai all'agente.

## 4. Schermate e route

| Route | Schermata | Mockup |
|---|---|---|
| `/admin/accesso` | Accesso amministratore + secondo fattore | `adminLogin()` |
| `/admin` | Gestione strutture: statistiche, ricerca, filtro, elenco | `admin()`, `adminRows()` |
| `/admin/strutture/nuova` | Wizard in 6 passi | `adminCreate()` |
| `/admin/strutture/:id?tab=…` | Scheda struttura a tab | `adminDetail()`, `adminContent()` |
| `/admin/report` | Report consumi: sessioni pertinenti e non, Listino (vedi sez. 11) | fuori da questo doc |
| `/admin/giocatori` | Giocatori e piani (vedi sez. 17) | nessun mockup |
| `/admin/impostazioni` | Impostazioni globali (vedi sez. 16) | nessun mockup |

Valori di `tab`: `panoramica` (default), `anagrafica`, `campi`, `contatti`, `reperibilita`, `disdette`, `disponibilita`. Un valore sconosciuto (anche il vecchio `storico`) ricade su `panoramica`.

Navigazione laterale admin (mockup): «Strutture» e «Disponibilità rilevate» (quest'ultima è la vista `availability()` con intestazione, per struttura e data; in alternativa al tab «Disponibilità»). Etichetta area: «{serviceName} ADMIN». Voci "Note di progetto", "Area utente" e "ESPLORA IL MOCKUP" non esistono nell'app.

Regole di stile: design system "Tavole", regole CSS di progetto (altezza fissa solo sul contenitore, stato sul contenitore, nessun radius ripetuto sotto `overflow: hidden`). Le misure del mockup sono input, non valori da trascrivere.

### 4.1 `/admin/accesso`

Copy dal mockup:
- Eyebrow «AREA RISERVATA» (il suffisso «· DEMO» del mockup non esiste più: D20).
- Titolo «Accesso amministratore», sottotitolo «Un accesso separato dall'account utente.»
- Campi «Email» (placeholder `admin@example.com`) e «Password».
- Pulsante «Continua nella simulazione» sostituito da «Continua»: il testo originale descrive una simulazione che qui non c'è. Vedi contraddizioni, punto 4.
- Secondo fattore: titolo «Secondo fattore · demo» → «Secondo fattore», campo «Codice» (6 cifre), pulsante «Accedi alla UI Admin».
- Nota piccola: «Non è prevista registrazione pubblica degli amministratori.» (la frase «Nessuna autenticazione reale. Non inserire credenziali vere.» è falsa nel nuovo modello e si rimuove).

### 4.2 `/admin` — Gestione strutture

- Intestazione: eyebrow «AMMINISTRAZIONE {serviceName}», titolo «Le strutture, ben organizzate.», sottotitolo «Anagrafiche e regole operative a disposizione del tuo agente.», azione primaria «+ Nuova struttura».
- Tre statistiche:
  - «Strutture censite» (totale) con riga «2 attive · 1 sospesa · 1 bozza» calcolata;
  - «Campi configurati» con riga «Calcio a 5, 7 e 11» (tipologie realmente presenti, incluso 8 o 9 se esistono);
  - «Da completare» («struttura») con riga motivo, es. «Autorizzazione di contatto mancante».
- Filtri: ricerca «Cerca per nome, comune o indirizzo…» (aria-label «Cerca struttura»), select «Filtra per stato» con «Tutti gli stati», «Attiva», «Sospesa», «Bozza», «Archiviata».
- Tabella: colonne «Struttura», «Comune / indirizzo», «Campi», «Tipologie», «Stato», (azioni). Riga: nome, «Roma · Via degli Ulivi 24», numero campi, «5 · 7 · 11», badge stato, pulsante «Apri ↗».
- Stato vuoto: «Nessuna struttura corrisponde ai filtri.»
- Nota: titolo «Una struttura attiva non significa un campo libero», testo «L'agente verifica la disponibilità. Le anagrafiche definiscono offerta e regole di contatto, non l'inventario delle strutture.»
- Filtri aggiuntivi dal piano ADM (non nel mockup): tipologia di campo, contatti mancanti, configurazione incompleta; ordinamento per nome, creazione, ultimo aggiornamento. Paginazione lato server.

### 4.3 `/admin/strutture/:id` — Scheda

Intestazione: eyebrow «STRUTTURA / {COMUNE}», titolo nome struttura, sottotitolo «{indirizzo} · {CAP} {comune}», badge stato. Il suffisso «· Dati dimostrativi» del mockup non esiste più (D20).

Tab (segmenti): «Panoramica», «Anagrafica», «Campi», «Contatti», «Reperibilità», «Disdette», «Disponibilità».

**Panoramica**
- Card «Configurazione operativa» con righe: «Campi attivi» («3 · calcio a 5, 7, 11»), «Contatto prioritario» (qui: canale preferito, vedi 6.1), «Prossima fascia utile», «Preavviso disdetta gratuita» («24 ore»), «Posizione geografica» («Verificata» / «Non verificata»).
- Card «Abbonamento» subito dopo quella con «Stato del servizio» (D62): «Fine prova» (se c'è), poi, con un abbonamento, «Stato» (stato Stripe), «Prossimo rinnovo», «Prezzo», «Disdetta» («Termina il {data}» o «No»), «Ultimo pagamento» («Riuscito» / «Non riuscito»); «Cliente Stripe» (id) se esiste; senza abbonamento «Nessun abbonamento.». I dati stanno in `billing` di `GET /admin/api/structures/:id` (ultima riga di `subscriptions`, anche terminata).
- Aggiungere le righe «Gestore» (nome o «Nessun gestore assegnato») e «Stato del servizio» (sez. 5.2).
- Nota «Pronta per le nuove richieste» con testo «Campi, prezzi, recapiti, autorizzazioni e preavviso sono configurati. Le prenotazioni esistenti mantengono le condizioni originali.»; se la configurazione è incompleta, la nota elenca i requisiti mancanti (stessi controlli di 5.3).
- Card «Stato della struttura»: testo «Sospendere esclude la struttura dalle nuove ricerche. Lo storico e le prenotazioni già confermate restano gestibili.»; pulsanti «Sospendi» / «Riattiva» e «Archivia».
- Conferma di cambio stato (modale): titolo «Sospendere la struttura?» / «Riattivare la struttura?» / «Archiviare la struttura?»; testo «Le prenotazioni storiche e gli impegni già confermati restano consultabili.» (senza la frase «Questa modifica riguarda solo la simulazione.»); pulsanti «Annulla» e «Conferma stato {Sospesa|Attiva|Archiviata}»; toast «Stato aggiornato».

**Anagrafica** (form «Dati della struttura»)
- Campi: «Nome», «Indirizzo» (autocompletamento Photon, senza CAP nelle voci; comune e provincia vengono dalla scelta e non sono campi), «Civico» (facoltativo), «CAP» (5 cifre, scritto dall'admin, obbligatorio se l'indirizzo viene inviato), «Paese», «Latitudine», «Longitudine», «Fuso orario» (sola lettura, `Europe/Rome`). Nel mockup le etichette coordinate hanno il suffisso «· demo»: si toglie.
- «Note operative interne» (textarea) con nota «Le note interne non vengono mostrate nell'area utente.»
- Pulsante «Salva modifiche».
- Coordinate: vengono solo dall'autocompletamento dell'indirizzo (Photon, `GET /api/geo/suggest`, `PHOTON_URL`), non si digitano a mano; l'indirizzo scelto dall'admin le segna «verificate», quello scelto dal gestore no. Se mancano, nessuna distanza viene calcolata e la struttura non entra nelle ricerche per raggio.

**Campi** (`adminFieldsTable()`)
- Card con titolo «I campi della struttura» e pulsante «+ Aggiungi campo».
- Tabella: «Nome», «Tipologia» («Calcio a 5/7/8/9/11»), «Ambiente» («Indoor»/«Outdoor»), «Prezzo / 90 min», «Stato», azione «Modifica».
- Nota: «Ambiente e prezzo appartengono al singolo campo. Le richieste inviate conservano i propri dati.»
- Modale «Aggiungi campo» / «Modifica {nome}»: «Nome», «Tipologia», radio «Ambiente del campo» con «Outdoor» (sottotitolo «All'aperto») e «Indoor» (sottotitolo «Al coperto»), «Prezzo per 90 minuti (€)», «Stato» (opzioni «Attivo», «Temporaneamente non utilizzabile», «Disattivato»); pulsante «Salva campo». Toast «Campo salvato.»
- Il mockup offre solo 5/7/11 nel select: l'app offre 5/7/8/9/11.

**Contatti** — vedi sez. 6.

**Reperibilità** — vedi sez. 6.3.

**Disdette**
- Titolo «Preavviso per disdetta gratuita», testo «Una sola condizione per tutti i campi della struttura.»
- Campo «Preavviso minimo (ore)» (intero ≥ 0; conversione in minuti, `cancellationFreeWindowMinutes`).
- Esempio calcolato: «Con 24 ore di preavviso, una partita sabato alle 21:00 può essere disdetta gratuitamente fino a venerdì alle 21:00, incluso.»
- Pulsante «Salva preavviso». Nota: «Le condizioni già associate a una prenotazione restano invariate. Le politiche dei crediti sono gestite centralmente.»
- Nessun importo, percentuale o formula di penale.

**Disponibilità** — vedi sez. 8.

### 4.4 `/admin/strutture/nuova` — Wizard

Intestazione: eyebrow «NUOVA STRUTTURA», titolo «Una nuova possibilità di gioco.», sottotitolo «Configura la struttura in sei passaggi o conserva una bozza.»

> **Fonte del wizard.** Il wizard implementato (passi 0–5 e conferma finale). Il mockup `docs/riferimenti/mockup-site/` non è più la fonte (D5).

Indicatore passi: «1. Anagrafica», «2. Campi», «3. Contatti», «4. Reperibilità», «5. Disdette», «6. Riepilogo» (il passo corrente è pieno, gli altri chiari); nella scheda: contatore «n / 6» e titolo del passo. Pulsanti: «← Indietro» (dal passo 2), «Salva bozza», «Continua →»; al passo 6 il primario è «Attiva struttura».

| Passo | Contenuto (testi del design) |
|---|---|
| 1 Anagrafica | «Nome struttura», «Indirizzo» (autocompletamento Photon), «Civico» (facoltativo), «CAP» (scritto dall'admin, 5 cifre); Comune e Provincia dalla scelta (griglia a due colonne) |
| 2 Campi | «Nome primo campo» e «Tipologia» (Calcio a 5/7/8/9/11) affiancati; «Ambiente del campo» come due schede radio: **Outdoor** «All'aperto», **Indoor** «Al coperto» (obbligatorio, nessun predefinito); «Prezzo per 90 minuti (€)». Il design mostra un solo campo; il wizard permette di aggiungerne altri («+ Aggiungi un altro campo») perché una struttura reale ne ha più d'uno |
| 3 Contatti | Select «Canale prioritario» (valore «Telefonata»: il telefono è il canale principale predefinito, D2 bis; WhatsApp, Telegram, Email compaiono disabilitati «Da verificare» finché il gestore non li verifica), «Recapito» (telefono E.164), checkbox «Autorizzazione operativa registrata». In più rispetto al design, per il modello di produzione: «Nome del referente», nota sul fallback telefonico e invito del gestore via email (la verifica del telefono la completa il gestore: senza di essa la struttura non è attivabile, 5.3) |
| 4 Reperibilità | Testo «Fascia feriale del canale prioritario. Potrai aggiungere altre fasce ed eccezioni nella scheda.»; «Dalle», «Alle» (predefiniti 09:00 / 19:00, applicati da lunedì a venerdì); nota «Sabato e domenica: non contattare. Fuso Europe/Rome.» |
| 5 Disdette | «Preavviso minimo per disdetta gratuita (ore)» (predefinito 24); testo «Applicato a tutti i campi. Nessuna penale economica viene configurata nella scheda.» |
| 6 Riepilogo | Tabella «Configurazione» / «Valore»: Struttura, Indirizzo, Comune, CAP, (per ogni campo: Campo, Tipologia, Ambiente in minuscolo come nel design, «Prezzo 90 min (€)»), Canale, Recapito, Dalle, Alle, «Preavviso (ore)». Nota «Controlli completati» + «Anagrafica, campo, prezzo, recapito, fascia, autorizzazione e termine di disdetta sono presenti.» (se mancano requisiti, al suo posto l'elenco di 5.3); avviso «Coordinate non verificate: nessuna distanza viene calcolata.» |

Parti del design **non** implementate (D20): badge «MOCKUP · DATI DEMO», sezione sidebar «ESPLORA IL MOCKUP», «Note di progetto», footer «Proposta UX/UI · Ottobre 2026». Parole demo nei testi dei controlli, tolte: «Salva bozza demo» → «Salva bozza»; «Recapito dimostrativo» → «Recapito»; «Autorizzazione operativa registrata (simulazione)» → «Autorizzazione operativa registrata»; «Attiva struttura demo» → «Attiva struttura»; «Controlli completati nel percorso demo» → «Controlli completati».

Bozza: «Salva bozza» persiste server-side una `structure` in stato Bozza con i passi compilati (anche solo il nome); toast «Bozza conservata. Puoi riprendere dalla scheda della struttura.» La bozza compare nell'elenco con badge «Bozza» e si riprende con `/admin/strutture/nuova?bozza={id}`: il wizard ricarica anagrafica, campi, fascia e preavviso; il recapito salvato è mascherato dal server, quindi viene mostrato come segnaposto e **non** viene riscritto finché non lo si modifica. «Attiva struttura» è una transizione distinta (5.3).

Conferma finale: modale sopra il riepilogo con ✓, titolo «Struttura configurata.», testo «{nome} è pronta.» (il design dice «… è pronta nel percorso dimostrativo. Nessun dato viene inviato a un backend.», non vero in produzione), pulsante «Torna alle strutture» (anche ✕ riporta all'elenco).

## 5. Stati

### 5.1 Stato amministrativo della struttura

| Stato | Significato | Visibile alle ricerche |
|---|---|---|
| Bozza | In configurazione | No |
| Attiva | Configurata, partecipa alle ricerche | Sì |
| Sospesa | Esclusa dalle **nuove** ricerche; prenotazioni e conflitti esistenti restano gestibili, i contatti necessari non si revocano | No |
| Archiviata | Non operativa, storico conservato, nessuna cancellazione fisica | No |

Transizioni: Bozza → Attiva; Attiva ↔ Sospesa; Attiva|Sospesa → Archiviata. Archiviata è terminale per la UI.

### 5.2 Stato del servizio del gestore (D61, D62)

Valori `setup`, `trial`, `ending`, `active`, `expired` (UC22). Nell'admin è mostrato come badge nella Panoramica e modificabile per la demo da «Stato del servizio» tramite `PUT /admin/api/structures/:id/service-state`. Con Stripe configurato (D62) lo stato `active`/`expired` lo porta il webhook; il cambio a mano dell'admin resta un'eccezione e **non chiama Stripe**. Nessun wallet giocatore. Il gestore non ha un contatore consumi (D19): consumi e crediti si vedono solo nel report admin (vedi 07). Uno stato `expired` non cambia lo stato amministrativo: l'effetto sul servizio è definito in `03-gestore.md`.

### 5.3 Requisiti di attivazione

Una struttura passa a Attiva solo se, verificato dal backend:
1. nome e indirizzo validi; coordinate presenti (altrimenti avviso non bloccante);
2. almeno un campo Attivo con tipologia 5/7/8/9/11, ambiente e prezzo validi;
3. un **telefono verificato**: per D2 bis vale come canale principale predefinito; WhatsApp, Telegram o Email verificati sono facoltativi;
4. almeno una fascia di chiamata valida per il telefono;
5. `cancellationFreeWindowMinutes` impostato;
6. autorizzazione operativa registrata.

Errori bloccanti e avvisi sono elencati nel Riepilogo e nella Panoramica. L'admin non può forzare l'attivazione.

### 5.4 Stato del campo

`Attivo`, `Temporaneamente non utilizzabile`, `Disattivato`. I non Attivi sono esclusi dalle nuove ricerche; nessuna cancellazione fisica se ci sono prenotazioni. Il `structureId` di un campo non è modificabile.

## 6. Contatti e reperibilità

### 6.1 Regola

Non esiste cascata di priorità. Per ogni struttura:
- **Canale preferito** (uno solo: WhatsApp, Telegram o Email): riceve verifiche di disponibilità e notifiche di prenotazione. Selezionabile solo dopo la verifica del canale.
- **Telefono verificato**: se il telefono è il canale principale, la chiamata della verifica parte subito, dentro una fascia consentita (UC34). Altrimenti è un fallback, usato **solo** quando una verifica non riceve risposta entro `GESTORE_CHECK_FALLBACK_MINUTES` **e** il momento cade in una fascia consentita. Genera una chiamata Telnyx.
- Le **notifiche di prenotazione** non fanno cascata per mancata risposta: restano sul solo canale preferito, anche senza risposta o con pulsante non premuto (FO §6.2). Se invece il provider **rifiuta** definitivamente l'invio (messaggio mai consegnato), l'invio (`check.request` e `booking.notice`) è ritentato sugli altri canali attivi e verificati dello stesso gestore (una volta ciascuno, nell'ordine WhatsApp → Telegram → Email); il telefono non è mai destinazione del ripiego. Se il canale preferito è il telefono, vale il retry di 6.2; il telefono come "canale preferito" non è però offerto nel selettore (vedi contraddizioni, punto 2).
- Gli errori tecnici di invio sono registrati e segnalati all'operatività, senza duplicare né annullare la prenotazione.
- Il silenzio del gestore non è un rifiuto; lo stato di consegna/lettura non conferma né annulla nulla.

### 6.2 Retry telefonico

Solo per mancata risposta: intervallo `PHONE_RETRY_INTERVAL_MIN`, massimo `PHONE_RETRY_MAX` richiami, sempre dentro le fasce. Risposta al primo tentativo: nessun richiamo. Uno stesso evento non produce mai più di un booking.

### 6.3 Tab «Contatti»

Copy dal mockup adattato:
- Card «Ordine di contatto» → rinominata «Canali di contatto» (l'ordinamento 1-2-3 non esiste più; vedi contraddizioni, punto 1). Pulsante «+ Aggiungi contatto» → «Aggiungi contatto».
- Per ogni canale (WhatsApp, Telegram, Email, Telefono): nome, recapito mascherato («+39 ••• ••• 0000»), badge «Autorizzato» e «Abilitato», eventuale badge «Verificato» / «Da verificare», e per il preferito «Canale principale»; pulsante «Configura». Azione «Usa come principale» (disabilitata se non verificato), identica per etichetta alla pagina canali del gestore («Collega e verifica» / «Verifica di nuovo» / «Usa come principale»).
- Il telefono porta il badge «Fallback · verificato».
- Nota (sostituisce «La priorità è solo il primo criterio»): «Un canale deve essere autorizzato, verificato e supportato per essere utilizzato. Il telefono viene chiamato solo se una verifica resta senza risposta, nelle fasce consentite.»
- Per Telegram si registra l'ID numerico del chat, non lo username; per WhatsApp il numero in E.164; per il telefono E.164. L'admin può avviare il collegamento ma la verifica (OTP, bot, codice in chat) la completa il gestore: l'admin non verifica per conto suo.

### 6.4 Tab «Reperibilità»

Si applica al **telefono fallback** (le notifiche sul canale preferito non hanno fasce di chiamata). Due modi equivalenti sullo stesso dato:

Editor settimanale (tab «Reperibilità», seconda fascia, eccezione):
- Card «Orari di contatto» con badge «EUROPE/ROME».
- Select «Canale da configurare» (qui solo «Telefonata»; in passato elencava più canali).
- Sette righe lunedì-domenica: checkbox giorno, «Inizio fascia {giorno}», «Fine fascia {giorno}», pulsante «+ Fascia». Domenica disabilitata di default.
- Pulsanti «Copia lunedì sui feriali», «+ Eccezione per data», «Salva orari».
- «+ Eccezione per data» apre il modale «Eccezione di reperibilità»: «Data», «Tipo» (select: «Chiusura straordinaria» = giorno non contattabile; «Apertura straordinaria» = fascia aggiuntiva con «Dalle»/«Alle», voce non presente nel design, che mostra solo la prima), «Nota interna» (testo libero fino a 200 caratteri, salvato in `call_windows.note`, mai mostrato al gestore) e «Salva eccezione». Le eccezioni compaiono sotto le righe dei giorni con «Modifica» e «Rimuovi eccezione» e si salvano con «Salva orari».
- Nota: «Sono orari di contatto, non orari di apertura o disponibilità di gioco. Un giorno disabilitato non consente contatti.»

Widget fasce di chiamata (stesso widget di UC34 lato gestore, `PUT /admin/api/structures/:id/call-windows`):
- Titolo «Quando può chiamarti {agentName}?», sottotitolo «Scegli giorni e orari per le eventuali chiamate di fallback.»
- «Quali giorni?» con scorciatoie «Lun–Ven», «Tutti i giorni», «Weekend»; giorni «Lun»…«Dom».
- «In quali orari?» con preset «Durante il giorno» 09:00–21:00, «Pausa pranzo» 12:00–14:00, «Dopo il lavoro» 18:00–21:00; campi «Dalle»/«Alle»; «+ Aggiungi una seconda fascia» (massimo due).
- Riepilogo «FASCE CONSENTITE PER IL FALLBACK», «Ora italiana · Europe/Rome»; pulsante «Salva disponibilità».
- Errori: «Scegli almeno un giorno.» e «Controlla gli orari: la fine deve seguire l'inizio e le fasce non devono sovrapporsi.»
- Nota: «Queste fasce riguardano solo le chiamate di fallback al gestore. Gli aggiornamenti sul canale principale continuano ad arrivare.»

Regole: fuso `Europe/Rome` con ora legale; timestamp in UTC; senza fascia valida nessuna chiamata (mai 24 ore su 24); la fascia viene ricontrollata immediatamente prima di ogni chiamata, anche per i retry; una risposta ricevuta fuori fascia non si scarta; le eccezioni per data prevalgono sulla settimana.

## 7. Dati di dominio (Postgres)

- `structures`: nome, indirizzo, civico, comune, provincia, CAP, paese, lat/lon, `coordinates_verified`, `status`, `service_state`, `manager_user_id` nullable, `cancellation_free_window_minutes`, `timezone`, note interne, `version`, timestamp.
- `fields`: `structure_id`, nome (unico nella struttura), `football_type` in {5,7,8,9,11}, `environment` in {indoor, outdoor} NOT NULL, `price90_cents` ≥ 0, `currency` = EUR, `status`.
- Contatti della struttura = canali del gestore (`channel_links`: telegram/whatsapp/email, principale) + `call_windows`; non c'è una tabella separata di priorità.
- Un campo preesistente senza ambiente richiede classificazione dall'admin: nessun valore inventato.
- Le prenotazioni confermate conservano snapshot di struttura, campo, inizio, durata (90'), prezzo e `cancellationFreeWindowMinutes`. Modifiche successive non agiscono retroattivamente.
- Il seed demo usa i nomi del design (Circolo degli Ulivi con Campo 1/2/3 di 5/7/11 a €65/100/180, ecc.).

## 8. Disponibilità (sola lettura)

L'admin non inventa disponibilità: nessun controllo per dichiarare libero un campo. La vista legge i `slot_states` del calendario centrale.

Tab «Disponibilità» (e voce laterale «Disponibilità rilevate», con intestazione eyebrow «CALENDARIO INTERNO», titolo «Quello che sappiamo dei campi.», sottotitolo «Disponibilità rilevate, non inventario sincronizzato con le strutture.»):
- Filtri: select «Struttura disponibilità», data «Data disponibilità».
- Griglia: colonne «Campo 1 · a 5», righe mezz'ore («18:00–18:30», «18:30–19:00», «19:00–19:30»; dall'apertura alla chiusura della struttura, allargate agli eventi che escono dagli orari: le stesse celle del Calendario del gestore, D50). Un evento segna ogni mezz'ora che tocca. Sotto la griglia, «Dettaglio delle finestre» (una riga per campo e mezz'ora: Risorsa, Finestra, Dato ricevuto, Fonte, Ultima verifica, Versione, Prenotazione; fonte e versione sono quelle della riga di `slot_states` che copre la mezz'ora) e «Ultime osservazioni».
- Stato vuoto: «Nessuna osservazione per questa data. Disponibilità sconosciuta.»
- Tabella «Ultime osservazioni»: «Risorsa», «Fonte», «Ultima verifica», «Dato ricevuto».
- Nota: titolo «Un orario sconosciuto resta sconosciuto»; testo «Anche un orario segnalato libero può essere assegnato nel frattempo dalla struttura.»
- Nota piccola: «Vista in sola consultazione. Nessuna azione per dichiarare arbitrariamente libero un campo.»

Mappa degli stati (etichette UI) sugli stati del dominio:

| Stato dominio | Etichetta UI |
|---|---|
| `UNKNOWN` | Sconosciuto |
| `CHECKING` | Verifica in corso |
| `VERIFIED_FREE` | Disponibile |
| `EXTERNAL_BUSY` | Occupato rilevato |
| `CLOSED` | Chiuso |
| `DELEGATED_FREE` | Disponibile (valore di prima di #103: una sola etichetta per i due valori) |
| `BOOKED` | Prenotato {serviceName} |
| `CONFLICT_REPORTED` | Conflitto segnalato |

Ogni cella porta fonte (canale o apertura), istante della dichiarazione, versione, prenotazione collegata. «In attesa {serviceName}» del mockup non esiste più. Le prenotazioni confermate prevalgono sulle osservazioni precedenti; una cancellazione non rende lo slot libero.

## 9. Audit delle modifiche

Le modifiche amministrative (anagrafica, campi, contatti, fasce, gestore, stato, eliminazione) **non** scrivono più eventi di audit e la scheda struttura non ha il tab «Storico». Restano gli eventi di dominio in `events_audit` (prenotazioni, ricerche, verifiche, eliminazione account) l'evento `structure.status` dell'attivazione da parte del gestore, `structure.manager` all'accettazione di un invito, i login admin (`admin.login`, `admin.login_failed`) e l'export CSV dei report (`report.export`); nessun endpoint admin li legge.

## 10. Gestore assegnato

- Scheda, tab «Panoramica»: riga «Gestore» con «Assegna gestore» (cerca un utente con ruolo gestore) e «Invita gestore» (email con link di registrazione UC27, legato alla struttura).
- Un gestore può avere più strutture. Rimuovere il gestore non elimina calendario, aperture o prenotazioni.
- L'admin non vede né modifica aperture e occupazioni del calendario del gestore: sono dati del gestore, qui in sola lettura (sez. 8).

## 11. Report consumi

Route `/admin/report`, descritta in `docs/07-reportistica-consumi.md`. Dal #72 il report mostra le **sessioni** dell'utente con l'agente in due tab (pertinenti / non pertinenti), con filtri periodo, canale e stato, più il collegamento secondario «Listino prezzi». Dal D61 c'è anche la tab **«Per struttura»** (`vista=strutture`), descritta in `07` §7. Il link «Report consumi» dalla scheda struttura e il filtro per struttura non esistono più (le sessioni non sono legate a una struttura nella vista), e la Panoramica non lo mostra. Nessun contenuto del report si duplica in questo documento.

## 12. API `/admin/api/*`

Tutte richiedono sessione admin e, per le scritture, token CSRF. Errori standard `{ error: { code, message, fields? } }`. Le scritture usano `version` (concorrenza ottimistica: `409` se obsoleta).

| Metodo e path | Scopo |
|---|---|
| `POST /admin/api/auth/login` | Email e password; risponde `mfaRequired` |
| `POST /admin/api/auth/mfa` | Codice TOTP, crea la sessione |
| `POST /admin/api/auth/logout` | Termina la sessione |
| `GET /admin/api/auth/me` | Sessione corrente |
| `GET /admin/api/structures` | Elenco: `q`, `status`, `footballType`, `incomplete`, `sort`, paginazione; include conteggi per le statistiche |
| `POST /admin/api/structures` | Crea (anche bozza parziale) |
| `GET /admin/api/structures/:id` | Scheda completa e checklist di attivazione |
| `PATCH /admin/api/structures/:id` | Modifica anagrafica e soglia (`cancellationFreeWindowMinutes`) |
| `POST /admin/api/structures/:id/activate` | Bozza o Sospesa → Attiva, rifiuta con elenco requisiti |
| `POST /admin/api/structures/:id/suspend` | Attiva → Sospesa |
| `POST /admin/api/structures/:id/archive` | → Archiviata |
| `PUT /admin/api/structures/:id/service-state` | Stato servizio a mano (5.2), senza chiamare Stripe |
| `PUT /admin/api/structures/:id/manager` | Assegna gestore (`userId`) o rimuove |
| `POST /admin/api/structures/:id/manager-invites` | Invita gestore per email |
| `GET /admin/api/structures/:id/fields` | Campi della struttura |
| `POST /admin/api/structures/:id/fields` | Aggiunge campo |
| `PATCH /admin/api/fields/:fieldId` | Modifica nome, tipologia, ambiente, prezzo, stato |
| `POST /admin/api/fields/:fieldId/deactivate` | Disattiva |
| `GET /admin/api/structures/:id/contacts` | Canali del gestore, stato di verifica, canale preferito, telefono |
| `PUT /admin/api/structures/:id/contacts/preferred` | Imposta il canale preferito (solo se verificato) |
| `POST /admin/api/structures/:id/contacts/:channel/link` | Avvia il collegamento/verifica del canale |
| `PUT /admin/api/structures/:id/call-windows` | Fasce di chiamata del telefono fallback e eccezioni per data |
| `PUT /admin/api/structures/:id/cancellation-window` | Imposta `cancellationFreeWindowMinutes` (alias esplicito di PATCH) |
| `GET /admin/api/structures/:id/availability?date=` | Stati per campo e mezz'ora (celle del calendario, D50) |
| `GET /admin/api/fields/:fieldId/availability?date=` | Come sopra per un campo |
| `GET /admin/api/settings`, `PUT /admin/api/settings` | Impostazioni globali (sez. 16) |
| `GET /admin/api/report/*` | Endpoint del report: contratto in `07-reportistica-consumi.md` |

Nessun endpoint scrive in `slot_states` o crea prenotazioni. L'agente non ha strumenti amministrativi.

## 13. Sicurezza e dati

- I recapiti sono visibili solo all'admin e ai servizi che ne hanno bisogno; mai restituiti a giocatori o all'agente oltre il necessario.
- Nessuna verifica di disponibilità comunica nome o telefono del giocatore.
- Contatti revocati non si riattivano con il seed.
- L'admin non invia messaggi: le verifiche dei contatti partono dai provider veri.

## 14. Criteri di accettazione

Accesso
- [ ] `/admin/accesso` richiede email, password e TOTP; con `ADMIN_EMAIL`, `ADMIN_PASSWORD` o `ADMIN_TOTP_SECRET` mancanti l'accesso è rifiutato.
- [ ] Non esiste registrazione admin; un giocatore o gestore loggato riceve `403` su `/admin/api/*`.
- [ ] Login con rate limit e blocco; CSRF su tutte le scritture; logout invalida la sessione.

Elenco e wizard
- [ ] L'elenco mostra statistiche, ricerca per nome/comune/indirizzo e filtro stato; stato vuoto con il copy del mockup.
- [ ] Il wizard ha i 6 passi nell'ordine Anagrafica → Campi → Contatti → Reperibilità → Disdette → Riepilogo; «Salva bozza» persiste e la bozza si riprende.
- [ ] «Attiva struttura» fallisce con elenco dei requisiti mancanti, e riesce solo con campo valido, canale preferito verificato, telefono verificato, fascia di chiamata e soglia.

Campi
- [ ] Tipologie 5/7/8/9/11; ambiente Indoor/Outdoor obbligatorio; prezzo per campo in centesimi interi per 90 minuti.
- [ ] Un campo non Attivo non compare nelle nuove ricerche; le prenotazioni storiche conservano snapshot.

Contatti
- [ ] Nessun ordine di priorità né cascata; un solo canale preferito, selezionabile solo se verificato.
- [ ] Una notifica di prenotazione parte solo sul canale preferito e non genera chiamate o altri canali.
- [ ] Il telefono fallback chiama solo dopo `GESTORE_CHECK_FALLBACK_MINUTES` senza risposta e dentro le fasce; fuori fascia nessuna chiamata.
- [ ] Con il telefono come canale principale la chiamata della verifica parte subito se si è in fascia; fuori fascia all'apertura della successiva.
- [ ] Retry solo per mancata risposta, con `PHONE_RETRY_INTERVAL_MIN` e `PHONE_RETRY_MAX`.
- [ ] Fasce valutate in `Europe/Rome` (test su cambio ora solare/legale, bordi inizio e fine).

Disdette
- [ ] Esiste solo `cancellationFreeWindowMinutes`, per struttura; nessun campo monetario di penale.
- [ ] Cambiare la soglia non modifica le prenotazioni già confermate.

Disponibilità
- [ ] La tab «Disponibilità» mostra gli stati UNKNOWN, CHECKING, VERIFIED_FREE (etichetta «Disponibile», come DELEGATED_FREE), EXTERNAL_BUSY, CLOSED, BOOKED, CONFLICT_REPORTED con fonte e ultima verifica; non ha azioni di scrittura.

Branding e copy
- [ ] Nessuna occorrenza letterale del nome dell'agente o del servizio nel codice della UI admin: il nome viene da `/api/config`.
- [ ] Il testo "Note di progetto" non è presente; il copy coincide con le citazioni di questo documento tranne le righe esplicitamente riscritte.

## 15. Contraddizioni e punti aperti

1. Il mockup mostra «Ordine di contatto» con rango 1-3; il modello attuale non ha priorità. Qui il tab è riscritto come «Canali di contatto» con un canale principale. È una deviazione dal copy del mockup, decisa dalle "Decisioni prese".
2. **Risolto (D2 bis in `00-decisioni.md`).** Il telefono verificato è il canale predefinito delle notifiche finché non viene verificato e scelto come principale un altro canale tra WhatsApp, Telegram ed Email (UC34 + UC35). Il selettore offre solo canali verificati. Il telefono non va mai in cascata dopo un altro canale.
3. Il mockup elenca solo 5/7/11; il piano e FO dicono 5/7/8/9/11. Si usa 5/7/8/9/11.
4. Copy del login: il mockup è esplicitamente "demo/simulazione"; in questo documento sono rimossi i riferimenti a «simulazione» perché l'auth è reale. Con D20 non esiste più un testo «demo» diverso.
5. Il fallback telefonico dipende dalle fasce del telefono; l'ADM voleva fasce per ogni canale. Qui sono solo per il telefono (UC34). Le eccezioni per data (ADM §9.3) restano in scope.

## 16. Impostazioni

Pagina `/admin/impostazioni` (voce «Impostazioni» nella navigazione laterale, dopo «Report consumi»): diciassette valori globali, modificabili senza deploy, in schede; l'ultima, «Costi in dollari», contiene il cambio USD → EUR.

**Piani e prove (D61, Trello #115; D62).** Salvando un prezzo diverso (con Stripe configurato) parte il job `billing-price-change`: crea il Price nuovo e porta ogni abbonamento in corso (`active`, `trialing`, `past_due`) al prezzo nuovo **dal rinnovo successivo**, senza proration, con un avviso a ciascun abbonato; il job è idempotente per abbonamento. Card «Piani e prove», dopo «Manutenzione» e prima dell'attesa: cinque valori (prezzi mensili IVA inclusa; un prezzo nuovo vale per i nuovi abbonati subito e per chi è già abbonato dal rinnovo successivo, con un avviso).

| Chiave | Variabile d'ambiente (predefinito) | Limiti | Significato |
|---|---|---|---|
| `playerPlanPriceEur` | `PLAYER_PLAN_PRICE_EUR` (4,99) | 0-1000 | Prezzo del piano Completo (€ al mese) |
| `gestorePlanPriceEur` | `GESTORE_PLAN_PRICE_EUR` (49) | 0-10000 | Prezzo dell'abbonamento gestore (€ al mese) |
| `playerTrialDays` | `PLAYER_TRIAL_DAYS` (14) | 0-365 | Giorni di prova dei giocatori; vale per le prove che iniziano da ora |
| `gestoreTrialDays` | `GESTORE_TRIAL_DAYS` (30) | 0-365 | Giorni di prova dei gestori; idem |
| `playerFreeDailyTokens` | `PLAYER_FREE_DAILY_TOKENS` (60000) | 0-10000000 | Token al giorno nel piano Free; si azzera a mezzanotte (ora italiana); superato il tetto l'agente risponde solo per chiudere una prenotazione già avviata |

| Chiave | Variabile d'ambiente (predefinito) | Limiti | Significato |
|---|---|---|---|
| `gestorePushAckSeconds` | `GESTORE_PUSH_ACK_SECONDS` (90) | 0-600 | **Attesa della conferma della push (secondi)** (scheda «Attesa prima di chiamare», prima di `gestoreCheckFallbackMinutes`; D53): per verifiche e richieste di spostamento con canale principale WhatsApp o Telegram, il messaggio parte solo se nessun dispositivo del gestore conferma la push entro questo tempo; 0 = parte insieme alla push |
| `gestoreCheckFallbackMinutes` | `GESTORE_CHECK_FALLBACK_MINUTES` (15) | 1-120 | Attesa della risposta scritta prima della chiamata (verifiche e richieste di spostamento) |
| `gestoreFieldChoiceMinutes` | `GESTORE_FIELD_CHOICE_MINUTES` (10) | 1-60 | Attesa della scelta del campo dopo un «sì» senza campo |
| `phoneRetryIntervalMin` | `PHONE_RETRY_INTERVAL_MIN` (10) | 1-60 | Intervallo tra le chiamate senza risposta |
| `phoneRetryMax` | `PHONE_RETRY_MAX` (3) | 0-10 | Richiami dopo la prima chiamata |
| `accountDeletionGraceDays` | `ACCOUNT_DELETION_GRACE_DAYS` (30) | 0-365 | Giorni tra la richiesta di eliminazione e l'eliminazione |
| `noticeAlertDays` | `NOTICE_ALERT_DAYS` (7) | 0-60 | Alla creazione di un avviso di struttura o campo, giorni entro cui i giocatori con una partita ricevono la notifica (0 = nessuna) |
| `agentTurnsPerHour` | `AGENT_TURNS_PER_HOUR` (60) | 1-1000 | Tetto di messaggi con il modello per account, ultima ora (scheda «Protezione dagli abusi»: vale per ogni account e piano, anche per chi non ha il tetto di token del piano Free, ed è distinta da `playerFreeDailyTokens`) |
| `agentTurnsPerDay` | `AGENT_TURNS_PER_DAY` (200) | 1-10000 | Idem, ultime 24 ore |
| `phoneConcurrentCalls` | `PHONE_CONCURRENT_CALLS` (3) | 1-10 | Chiamate in uscita in corso contemporaneamente; al salvataggio è impostato come `concurrent_call_limit` del profilo Telnyx `TELNYX_OUTBOUND_VOICE_PROFILE_ID` |
| `phoneBusyDeferSec` | `PHONE_BUSY_DEFER_SEC` (90) | 30-600 | Rinvio di una chiamata rifiutata da Telnyx per limite di chiamate simultanee (90042), senza consumare tentativi, al massimo 15 volte |
| `usdEurRate` | `REPORT_USD_EUR_RATE` (0,92) | 0,1-10 | **Cambio USD → EUR** (scheda «Costi in dollari»): quanti euro vale un dollaro. Converte i listini in USD (OpenAI, Telnyx osservato) e i costi reali Telnyx riconciliati. Vale per i calcoli e le riconciliazioni successivi: i costi già riconciliati restano al cambio di allora (`reprice` ricalcola le stime, mai i costi reali). Vedi `07` sez. 2.3 |

I limiti sono dichiarati una volta in `packages/shared` (`ADMIN_SETTINGS_BOUNDS`) e usati da server e pagina.

**Manutenzione (D59, Trello #130).** Prima scheda della pagina, «Manutenzione»: due caselle, «Manutenzione per i giocatori» e «Manutenzione per i gestori», ciascuna con un avviso visibile finché è spuntata. Si salvano con «Salva impostazioni», nella stessa transazione e versione dei valori; non fanno parte di `ADMIN_SETTINGS_BOUNDS` (numerico). `GET /admin/api/settings` risponde anche `maintenance: { player, gestore }`; `PUT` lo riceve (facoltativo: senza, gli interruttori restano come sono). Colonne `maintenance_player` e `maintenance_gestore` di `admin_settings`; la copia in memoria (`domain/maintenance.ts`) si aggiorna dopo il commit e all'avvio. Il comportamento per canale è in D59.

**Archiviazione.** Tabella `admin_settings`, riga singleton (`id = 1`, `values` jsonb, `version`, `updated_at`). Contiene solo gli override: un valore uguale al predefinito dell'env non viene salvato, quindi cambiare l'env cambia anche il valore effettivo dei campi mai toccati. La pagina mostra «Predefinito: n.» per ogni campo.

**API.** `GET /admin/api/settings` risponde `{ settings, defaults, version }` (settings = effettivi). `PUT /admin/api/settings` riceve i diciassette valori e `version`; `version` obsoleta: `409 version_conflict`; valore fuori limiti: `400 invalid_request`. A ogni salvataggio, anche se il valore non cambia, `phoneConcurrentCalls` è prima applicato a Telnyx (così un profilo divergente dal DB si riallinea: timeout ambiguo, profilo configurato dopo, predefinito dell'env cambiato) (PATCH `/v2/outbound_voice_profiles/{id}`) dentro la transazione del salvataggio: se Telnyx rifiuta, `502 provider_rejected` e non si salva nulla. Senza `TELNYX_OUTBOUND_VOICE_PROFILE_ID` (o `TELNYX_API_KEY`) la sincronizzazione è saltata con un avviso nel log; mai all'avvio. Nessun audit.

**Quando valgono.** All'avvio, dopo le migrazioni, `loadSettings()` applica gli override a `domainConfig` (un override non valido o sconosciuto è scartato con un avviso). Al salvataggio `domainConfig` è aggiornato subito. Valgono subito i richiami (`phoneRetry*`) e i tetti di messaggi (`agentTurns*`), il limite di chiamate in contemporanea e il rinvio per linea occupata (`phoneConcurrentCalls`, `phoneBusyDeferSec`; una chiamata già rinviata mantiene il suo orario). Le attese (`gestore*Minutes`) e i giorni dell'eliminazione valgono per le richieste create da ora in poi: le chiamate già programmate e le eliminazioni già richieste restano alla loro data.

**Limite: istanza unica.** `domainConfig` vive nella memoria del processo. Con più istanze del server il salvataggio aggiorna solo quella che lo riceve; servirebbe un ricaricamento periodico o un segnale tra istanze. Oggi si gira su una sola istanza.

## 17. Giocatori e piani (D61, Trello #115)

Pagina `/admin/giocatori` (voce «Giocatori» nel menu, tra «Strutture» e «Report consumi»). Stesso impianto di «Strutture»: ricerca per nome, email o telefono, tabella con colonne **Giocatore, Contatti, Piano** (badge «In prova», «Free», «Completo»), **Fine prova** («—» se non in prova) e **Cambia piano**, un select in riga che salva al cambio con un avviso «Piano aggiornato.». Paginata.

- **API.** `GET /admin/api/players?q&offset` risponde `{ players, total }`; `PUT /admin/api/players/:id/plan` `{plan: trial|free|paid}` risponde la riga aggiornata; `404 not_found` se il giocatore non c'è.
- **Cambio a mano.** Passare a `trial` riavvia la prova (data di inizio = ora). Passare a `free` toglie WhatsApp come principale (Telegram se collegato, altrimenti app) senza revocare il collegamento. Ogni cambio è in `events_audit` come `player.plan_changed` (da, a, chi).
- Con Stripe (D62) il piano lo cambia anche il webhook; questo cambio a mano resta un'eccezione e **non chiama Stripe** (un abbonamento già attivo non si tocca).
