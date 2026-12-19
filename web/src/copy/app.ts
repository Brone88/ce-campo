/**
 * Testi delle schermate collegate alle API che il design non scrive (stati di errore, etichette di
 * moduli, pannello demo…). Sono tutti proposte in attesa del design: ogni voce è marcata
 * TODO(copy:app) e finisce in `appPending`. Il testo che il design scrive sta in `generated.ts`.
 */
export const app = {
  // Errori e stati generici
  "err.generic": "Qualcosa non ha funzionato. Riprova.", // TODO(copy:app)
  "err.network": "Connessione non riuscita. Riprova.", // TODO(copy:app)
  "err.session": "Sessione scaduta. Accedi di nuovo.", // TODO(copy:app)
  "common.loading": "Caricamento…", // TODO(copy:app)

  // Chat
  "chat.loadError": "Impossibile caricare la conversazione.", // TODO(copy:app)
  "chat.sendError": "Messaggio non inviato. Riprova.", // TODO(copy:app)
  "chat.heading": "Chat {conAgent}", // TODO(copy:app)
  "chat.thinking": "{agentName} sta scrivendo", // TODO(copy:app) — i puntini animati li aggiunge LoadingDots
  "dictation.recording": "Sto ascoltando… tocca di nuovo il microfono per terminare.", // TODO(copy:app)
  "dictation.transcribing": "Sto trascrivendo…", // TODO(copy:app)
  "dictation.listening": "In ascolto…", // TODO(copy:app) — segnaposto del campo mentre si registra
  "dictation.denied": "Microfono non disponibile. Controlla i permessi del browser.", // TODO(copy:app)
  "dictation.unsupported": "La dettatura non è supportata da questo browser.", // TODO(copy:app)
  "dictation.failed": "Trascrizione non riuscita. Riprova.", // TODO(copy:app)
  // Limiti della dettatura (Trello #155)
  "dictation.limit": "Hai dettato molti messaggi in poco tempo. Riprova più tardi, oppure scrivi il messaggio.", // TODO(copy:app)
  "dictation.inProgress": "Sto ancora trascrivendo il messaggio di prima. Aspetta che finisca e riprova.", // TODO(copy:app)
  "dictation.planLimit": "Per oggi hai raggiunto il limite di messaggi del piano Free. Riprova domani o passa al piano Completo.", // TODO(copy:app)
  "dictation.serviceSuspended": "Il servizio è sospeso: per ora non posso trascrivere. Per ripartire attiva l'abbonamento.", // TODO(copy:app)
  "dictation.tooLong": "Il messaggio vocale è troppo lungo. Registrane uno più breve.", // TODO(copy:app)

  "chat.newChat": "Nuova chat", // TODO(copy:app)
  "chat.newChatTitle": "Cancellare la conversazione e ricominciare?", // TODO(copy:app)
  "chat.newChatBody": "{agentName} dimentica quello che vi siete detti, anche su WhatsApp e Telegram. I messaggi spariscono solo da questa chat. Le prenotazioni e le richieste in corso restano.", // TODO(copy:app)
  "chat.newChatCancel": "Annulla", // TODO(copy:app)
  "chat.newChatError": "Impossibile ricominciare la chat. Riprova.", // TODO(copy:app)
  "chat.newChatConfirm": "Conferma", // TODO(copy:app)

  // Chat: scheda fissata in cima e righe di riferimento nella cronologia (Trello #125)
  "chat.pinned.label": "Stato della prenotazione", // TODO(copy:app)
  "chat.pinned.structures": "{n} strutture", // TODO(copy:app)
  "chat.pinned.show": "Mostra i dettagli", // TODO(copy:app)
  "chat.pinned.hide": "Nascondi i dettagli", // TODO(copy:app)
  "chat.pinned.stop": "Interrompi la ricerca", // TODO(copy:app)
  "chat.pinned.stop.title": "Vuoi interrompere la ricerca?", // TODO(copy:app)
  "chat.pinned.stop.body": "Smetto di chiedere alla struttura. Questa ricerca non potrà più generare prenotazioni.", // TODO(copy:app)
  "search.detail.open": "Apri il dettaglio della richiesta", // TODO(copy:app)
  "progress.stopped": "Questa ricerca non può più generare prenotazioni.", // TODO(copy:app)
  "chat.ref.open": "Vedi lo stato aggiornato", // TODO(copy:app)

  // Pannello demo
  "demo.pending": "Verifiche in attesa", // TODO(copy:app)
  "demo.competing": "Simula un altro giocatore", // TODO(copy:app)
  "demo.competingTakes": "Un altro giocatore prenota {field}", // TODO(copy:app)
  "demo.reset": "Azzera la demo", // TODO(copy:app)
  "demo.resetDone": "Demo azzerata.", // TODO(copy:app)
  "demo.answerDone": "Risposta registrata.", // TODO(copy:app)
  "demo.feed": "Messaggi e chiamate simulati", // TODO(copy:app)
  "demo.feedEmpty": "Nessun messaggio simulato.", // TODO(copy:app)
  "demo.competingStarted": "Altro giocatore in ricerca.", // TODO(copy:app)

  // Accesso e recupero
  "auth.newPassword": "Nuova password", // TODO(copy:app)
  "auth.savePassword": "Salva password", // TODO(copy:app)
  "auth.passwordSaved": "Password aggiornata. Ora puoi accedere.", // TODO(copy:app)
  "auth.resetInvalid": "Il link non è valido o è scaduto. Richiedine un altro.", // TODO(copy:app)
  "register.exists": "Esiste già un account con questa email.", // TODO(copy:app)
  "auth.emailNotFound": "Nessun account con questa email.", // TODO(copy:app)
  "auth.googleEmailExists": "Esiste già un account con questa email. Accedi con email e password.", // TODO(copy:app)
  "auth.googleFailed": "Accesso con Google non riuscito. Riprova o accedi con email e password.", // TODO(copy:app)
  "register.invalid": "Controlla i dati: la password richiede almeno 8 caratteri.", // TODO(copy:app)
  "register.invalidName": "Ci sono caratteri non ammessi. Usa lettere, numeri, spazi, apostrofi, trattini e punti.", // TODO(copy:app) — #155

  // Verifiche
  "verify.email": "Verifica la tua email", // TODO(copy:app)
  "verify.phoneLabel": "Telefono", // TODO(copy:app)
  "verify.phoneVerified": "Telefono verificato", // TODO(copy:app)
  "verify.identityVerified": "Identità verificata", // TODO(copy:app)
  "verify.sendCode": "Invia il codice", // TODO(copy:app)
  "verify.codeSent": "Codice inviato.", // TODO(copy:app)
  "verify.spid": "Verifica con SPID", // TODO(copy:app)
  "verify.identityError": "Verifica dell’identità non riuscita. Riprova.", // TODO(copy:app)
  "verify.continue": "Continua", // TODO(copy:app): scelto dall'utente
  "verify.skip": "Salta", // TODO(copy:app): approvato
  "verify.skipNote": "Senza email e identità verificate non potrai prenotare. Puoi completarle anche più tardi dal tuo account.", // TODO(copy:app): approvato

  // Modulo di ricerca (UC04)
  "form.sportOption": "Calcetto {n}", // TODO(copy:app)
  "form.radiusValue": "{n} km · intervallo 0–48 km", // TODO(copy:app)
  "form.any": "Qualsiasi", // TODO(copy:app)
  "form.indoor": "Indoor", // TODO(copy:app)
  "form.outdoor": "Outdoor", // TODO(copy:app)
  "form.maxPriceLabel": "Prezzo massimo",
  "form.maxPricePlaceholder": "€",
  "form.showPassword": "Mostra password",
  "form.hidePassword": "Nascondi password",
  "form.startNotAligned": "Scegli un orario alle :00 o alle :30.", // TODO(copy:app) — #123
  "form.outsideHours": "Quest'orario è fuori dagli orari di apertura della struttura.", // TODO(copy:app) — #146
  // Limiti alle ricerche (Trello #155): 10 l'ora e 30 in 24 ore; inizio entro 90 giorni
  "search.err.tooMany": "Hai avviato molte ricerche in poco tempo. Aspetta un po' e riprova.", // TODO(copy:app)
  "search.err.tooFar": "Puoi prenotare fino a 90 giorni prima. Scegli una data più vicina.", // TODO(copy:app)
  "form.invalidDate": "Scegli una data e un’ora future.", // TODO(copy:app)

  // Righe per struttura (ricerca, riepilogo, preferenze): testi che il design non scrive
  "structure.fields.one": "1 campo", // TODO(copy:app)
  "structure.fields.many": "{n} campi", // TODO(copy:app)
  "prefs.structureExcludedNote": "Una struttura esclusa non verrà contattata né prenotata, anche se è libera.", // TODO(copy:app): le preferenze sono per struttura
  "search.structures.noneSelected": "Seleziona almeno una struttura per avviare la ricerca.", // TODO(copy:app)
  "search.confirm.single": "Se c'è posto prenoto subito.", // TODO(copy:app)
  "search.structures.allUnavailable": "Nessuna struttura è disponibile in questo orario.", // TODO(copy:app)
  "structures.moveUp": "Sposta su {name}", // TODO(copy:app)
  "structures.moveDown": "Sposta giù {name}", // TODO(copy:app)
  "structures.moved": "{name}: posizione {n} di {total}", // TODO(copy:app)
  "prefs.structureIncluded": "Inclusa", // TODO(copy:app)
  "prefs.structureExcluded": "Esclusa", // TODO(copy:app)
  "prefs.structureMeta": "{types} · {state}", // TODO(copy:app)
  "prefs.structureMetaKm": "{types} · {state} · {km} km", // TODO(copy:app)

  // Ricerca in corso
  "progress.alternativeTime": "Orario proposto dalla struttura: avevi chiesto le {requestedTime}",
  "progress.notAvailable": "Il campo non è più disponibile.", // TODO(copy:app)
  "search.progress.noAvailability": "Nessuna disponibilità",
  // Contatto con la struttura, dentro la card in attesa (impersonale: niente nome dell'agente)
  "search.progress.contact.sending": "Invio della richiesta alla struttura…", // TODO(copy:app)
  "search.progress.contact.sent": "Messaggio inviato · in attesa di risposta", // TODO(copy:app)
  "search.progress.contact.callScheduled": "Chiamata prevista alle {time}", // TODO(copy:app)
  "search.progress.contact.calling": "Tentativo di chiamata n. {n}", // TODO(copy:app)
  "search.progress.contact.noAnswerRetry": "Nessuna risposta · nuovo tentativo alle {time}", // TODO(copy:app)
  "search.progress.contact.choosingField": "Campo libero · in attesa di sapere quale", // TODO(copy:app)

  // Storico
  "history.confirmed": "Confermata", // TODO(copy:app)
  "history.done": "Conclusa", // TODO(copy:app)
  "history.conflict": "Problema segnalato", // TODO(copy:app)
  "history.cancelled": "Annullata", // TODO(copy:app)
  "history.bookingCancelled": "Prenotazione annullata", // TODO(copy:app)
  "history.cancelledAfterConflict": "Annullata dopo il problema segnalato dalla struttura.", // TODO(copy:app)
  "history.cancelledAfterConflictReason": "Annullata dopo il problema segnalato dalla struttura: {reason}.", // TODO(copy:app)
  "conflict.reasonLine": "Motivo: {reason}", // TODO(copy:app)
  "conflict.cancelBooking": "Annulla la prenotazione", // TODO(copy:app)
  "history.cancelledByStructure": "Annullata dalla struttura.", // TODO(copy:app)
  "history.cancelledByStructureReason": "Annullata dalla struttura: {reason}.", // TODO(copy:app)
  "history.retrySearch": "Cerca un altro campo", // TODO(copy:app)
  "history.retryInProgress": "Sto già cercando un altro campo.", // TODO(copy:app)
  "history.retryNoFields": "Non trovo altri campi per quell'orario.", // TODO(copy:app)
  "history.retryActiveSearch": "Hai già una ricerca in corso.", // TODO(copy:app)
  "history.cancelledByPlayer": "Hai annullato questa prenotazione.", // TODO(copy:app)
  "player.cancel.action": "Annulla la prenotazione", // TODO(copy:app)
  "player.cancel.note": "Annullando liberi il campo e la struttura viene avvisata.", // TODO(copy:app)
  "player.cancel.confirm": "Conferma annullamento", // TODO(copy:app)
  "player.cancel.back": "Indietro", // TODO(copy:app)
  "player.cancel.done": "Prenotazione annullata.", // TODO(copy:app)
  "player.cancel.started": "La partita è già iniziata.", // TODO(copy:app)
  "player.cancel.notActive": "Questa prenotazione non è più attiva.", // TODO(copy:app)
  "conflict.declinedTimeline": "Prenotazione annullata", // TODO(copy:app)
  "history.rowSub": "{range} · {status}", // TODO(copy:app)
  "history.activeSearch": "Ricerca in corso", // TODO(copy:app)
  "booking.when": "{range} · {min} minuti", // TODO(copy:app)
  "alt.line": "{from} · {old} → {to} · {new}. Stesso giorno e orario.", // TODO(copy:app)
  "alt.none": "Non ci sono alternative disponibili ora.", // TODO(copy:app)
  "alt.toVerify": "Da verificare", // TODO(copy:app)

  // Account
  "account.identityLine": "{name} · Identità verificata", // TODO(copy:app)
  "account.identityPending": "{name} · Identità da verificare", // TODO(copy:app)
  "account.primaryLine": "{channel} · canale principale", // TODO(copy:app)
  "account.back": "Torna all’account", // TODO(copy:app)

  // Tutorial al primo accesso (Trello #64): schede e alt stanno nei JSON di public/tutorial, qui solo il guscio
  "tutorial.label": "Tutorial", // approvato
  "tutorial.next": "Avanti", // approvato
  "tutorial.back": "Indietro", // approvato
  "tutorial.done": "Inizia", // approvato
  "tutorial.dontShow": "Non mostrarlo più all’apertura", // approvato
  "tutorial.counter": "{n} di {total}", // approvato
  "tutorial.dot": "Scheda {n} di {total}: {title}", // approvato
  "tutorial.error": "Tutorial non disponibile. Riprova.", // approvato
  "tutorial.account.title": "Tutorial", // approvato
  "tutorial.account.sub": "Rivedi come funziona {serviceName}", // approvato
  "history.back": "Torna alle tue partite",
  "account.logout": "Esci", // TODO(copy:app)
  "account.phone": "Telefono", // TODO(copy:app)
  "account.positionNone": "Non impostata", // TODO(copy:app)

  // La tua posizione. Le prime voci sono il testo della schermata; le ultime sono stati che non disegna.
  "position.eyebrow": "IL TUO PUNTO DI PARTENZA",
  "position.title": "Dove ti trovi di solito?",
  "position.lede": "La nuova ricerca parte da qui. Puoi cambiare zona per una singola partita.",
  "position.addressLabel": "Dove ti trovi?",
  "position.useLocation": "⌖ Usa la mia posizione",
  "position.attribution": "Indirizzi © OpenStreetMap · Photon",
  "position.hint": "Cerca un indirizzo oppure usa la posizione del dispositivo.",
  "position.save": "Salva posizione predefinita",
  "position.storedNote": "Preferenza salvata sul dispositivo  ⓘ", // il salvataggio e sul server: da correggere
  "position.searching": "Cerco indirizzi…", // TODO(copy:app)
  "position.none": "Nessun indirizzo trovato. Aggiungi la città.", // TODO(copy:app)
  "position.unavailable": "Ricerca indirizzi non disponibile. Riprova.", // TODO(copy:app)
  "position.geoDenied": "Posizione del dispositivo non disponibile. Cerca un indirizzo.", // TODO(copy:app)
  "address.searching": "Cerco indirizzi…", // TODO(copy:app)
  "address.none": "Nessun indirizzo trovato. Aggiungi la città.", // TODO(copy:app)
  "address.unavailable": "Ricerca indirizzi non disponibile. Riprova.", // TODO(copy:app)
  "address.attribution": "Indirizzi © OpenStreetMap · Photon", // TODO(copy:app)
  "gestore.structure.address": "Indirizzo", // TODO(copy:app)
  "gestore.structure.civico": "Civico", // TODO(copy:app)
  "address.pick-from-list": "Scegli un indirizzo dall'elenco", // TODO(copy:app)
  "position.saved": "Posizione salvata.", // TODO(copy:app)
  "position.removed": "Posizione rimossa.", // TODO(copy:app)

  // Preferenze (UC29)
  "prefs.included": "Incluso", // TODO(copy:app)
  "prefs.excluded": "Escluso", // TODO(copy:app)
  "prefs.exclude": "Escludi", // TODO(copy:app)

  // Canali (UC24)
  "channels.linkWhatsapp": "Collega WhatsApp", // TODO(copy:app)
  "channels.linkEmail": "Collega Email", // TODO(copy:app)
  "channels.openTelegram": "Apri Telegram", // TODO(copy:app)
  "channels.telegramWaiting": "In attesa del tuo messaggio su Telegram…", // TODO(copy:app)
  "channels.telegramClaimed": "Telegram ha ricevuto il messaggio: {name}.", // TODO(copy:app)
  "channels.confirm": "Conferma il collegamento", // TODO(copy:app)
  "channels.whatsappCode": "Invia questo codice {alAgent} su WhatsApp: {code}", // TODO(copy:app)
  "channels.openWhatsapp": "Apri WhatsApp", // TODO(copy:app)
  "channels.unavailable": "Non disponibile", // TODO(copy:app)
  "channels.emailToVerify": "Da verificare", // TODO(copy:app)
  // Gestore: calendario e deleghe (UC18, UC31–UC33, UC28)
  "gestore.today": "Oggi", // TODO(copy:app): nel design «‹ Oggi ›» è un'unica stringa
  "gestore.prevLabel": "Precedente", // TODO(copy:app)
  "gestore.nextLabel": "Successivo", // TODO(copy:app)
  "gestore.noFields": "Nessun campo configurato per questa struttura.", // TODO(copy:app)
  "gestore.slotLine": "{when} · {state}", // TODO(copy:app)
  "gestore.external.uno-slot-e-stato-appena-prenotato": "Uno di questi orari è stato appena prenotato. Controlla il calendario.", // TODO(copy:app) — testo del piano #103
  "gestore.external.title": "Registra occupazione esterna", // TODO(copy:app): titolo del dialog = testo del comando
  "delegation.from": "Dal", // TODO(copy:app)
  "delegation.to": "Al", // TODO(copy:app)
  "delegation.addException": "Aggiungi eccezione", // TODO(copy:app)
  "delegation.removeException": "Rimuovi", // TODO(copy:app)
  "delegation.excludeDate": "Escludi {when}", // TODO(copy:app)
  "delegation.perimeter": "{n} giorni", // TODO(copy:app) — #117
  "delegation.perimeterOne": "1 giorno", // TODO(copy:app) — #117

  // Gestore: chat e servizio
  "gestore.daysLeft": "{n} giorni rimanenti", // TODO(copy:app)
  "gestore.trial.eyebrow": "{state} · {agentName}", // TODO(copy:app)
  "gestore.trial.expired": "Le nuove operazioni {delAgent} sono sospese.", // TODO(copy:app)
  "gestore.trial.pastDue": "Pagamento non riuscito", // TODO(copy:app)
  "gestore.trial.progress": "Tempo di prova trascorso", // TODO(copy:app)
  "gestore.trial.inline": "Prova gratuita · {n} giorni rimanenti", // TODO(copy:app)
  "gestore.trial.lastDay": "Ultimo giorno di prova", // TODO(copy:app)
  "gestore.trial.cardLabel": "Il tuo abbonamento", // TODO(copy:app)
  "gestore.checks.failed": "Risposta non registrata. Riprova.", // TODO(copy:app)
  "gestore.checks.whichField": "Quale campo è libero?", // TODO(copy:app)
  "gestore.checks.back": "Indietro", // TODO(copy:app)
  "gestore.checks.confirmField": "Conferma", // TODO(copy:app)
  "gestore.checks.fieldTaken": "Quel campo non è più disponibile.", // TODO(copy:app)
  "gestore.checks.stale": "La verifica è già stata chiusa.", // TODO(copy:app)
  "gestore.checks.answeredByPhone": "Hai risposto al telefono. Verifica chiusa.", // TODO(copy:app)
  "gestore.checks.no-longer-valid": "La decisione non è più valida.", // TODO(copy:app)

  // Gestore: notifiche push di questo dispositivo (Canali e notifiche)
  "gestore.device.title": "Questo dispositivo", // TODO(copy:app)
  "gestore.device.enable": "Attiva notifiche", // TODO(copy:app)
  "gestore.device.state.inactive": "Non attive", // TODO(copy:app)
  "gestore.device.state.active": "Attive", // TODO(copy:app)
  "gestore.device.state.blocked": "Bloccate", // TODO(copy:app)
  "gestore.device.inactive": "Ricevi le verifiche quando non stai guardando l’app. Prenotazioni e richieste di spostamento arrivano solo quando l’app non è aperta su nessun tuo dispositivo.", // TODO(copy:app)
  "gestore.device.active": "Le notifiche arrivano su questo dispositivo.", // TODO(copy:app)
  "gestore.device.blocked": "Le notifiche sono bloccate. Consentile nelle impostazioni del browser per questo sito, poi torna qui.", // TODO(copy:app)
  "gestore.device.unsupported": "Questo browser non supporta le notifiche.", // TODO(copy:app)
  "gestore.device.ios": "Su iPhone e iPad, aggiungi prima l’app alla schermata Home: tocca Condividi, poi «Aggiungi alla schermata Home». Apri l’app da lì e torna qui.", // TODO(copy:app)
  "gestore.device.state.unconfirmed": "Da controllare",
  "gestore.device.unconfirmed": "L’ultima notifica non è arrivata su questo dispositivo. Finché non la riattivi, le verifiche e le richieste di spostamento ti arrivano più tardi, sul canale principale.",
  "gestore.device.reenable": "Riattiva notifiche",
  "gestore.device.failed": "Attivazione non riuscita. Riprova.", // TODO(copy:app)

  // Gestore: prenotazione ed evento
  "gestore.booking.phoneAuthorized": "{phone} · dati autorizzati", // TODO(copy:app)
  "gestore.booking.assignedAt": "Assegnazione registrata alle {time}", // TODO(copy:app)
  "gestore.booking.notFound": "Prenotazione non trovata.", // TODO(copy:app)
  "gestore.booking.torna-alla-prenotazione": "Torna alla prenotazione", // TODO(copy:app)
  "gestore.event.notFound": "Evento non trovato.", // TODO(copy:app)
  "gestore.event.editTitle": "Modifica evento", // TODO(copy:app)
  "gestore.event.save": "Salva", // TODO(copy:app)
  "gestore.event.note": "Nota", // TODO(copy:app)
  "conflict.header": "#{code} · {field} · {when}", // TODO(copy:app)
  "conflict.sent": "Prenotazione annullata.", // TODO(copy:app)
  "conflict.reasonExternal": "Prenotazione esterna", // TODO(copy:app)
  "conflict.reasonLabel": "Motivo", // TODO(copy:app)
  "conflict.reasonPlaceholder": "Spiega cosa è successo", // TODO(copy:app)
  "history.replacedAfterConflictReason": "Sostituita con un'altra struttura dopo il problema segnalato: {reason}.", // TODO(copy:app)
  "history.replacedAfterConflict": "Sostituita con un'altra struttura dopo il problema segnalato.", // TODO(copy:app)
  "conflict.reasonRequired": "Scrivi il motivo: lo leggerà il giocatore.", // TODO(copy:app)
  "conflict.submit": "Annulla la prenotazione", // TODO(copy:app)
  "conflict.formNote": "La prenotazione viene annullata e il giocatore riceve il motivo. L'orario resta bloccato in calendario.", // TODO(copy:app)
  "gestore.booking.cancelled": "Prenotazione annullata", // TODO(copy:app)
  "gestore.booking.timeline.problemReported": "Problema segnalato · {reason}", // TODO(copy:app)
  "gestore.booking.cancelledAfterReport": "Annullata dopo la tua segnalazione: {reason}", // TODO(copy:app)
  "gestore.booking.cancelledReplaced": "Sostituita con un'altra struttura", // TODO(copy:app)
  "gestore.booking.cancelledByPlayer": "Annullata dal giocatore", // TODO(copy:app)

  // Chiusura della struttura (Trello #82)
  "action.segna-chiuso": "Segna chiuso", // TODO(copy:app)
  "action.conferma-chiusura": "Conferma chiusura", // TODO(copy:app)
  "action.riapri-la-struttura": "Rendi disponibile la struttura", // TODO(copy:app)
  "action.visualizza": "Visualizza", // TODO(copy:app)
  "calendar.hintWeek": "Tocca le mezz'ore da selezionare, oppure un giorno per selezionarlo tutto. Per selezionarne più insieme, tieni premuto e trascina. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.", // TODO(copy:app) — #103 — #118
  "calendar.hintExclude": "Tocca una mezz'ora di un giorno selezionato per escluderla. «Segna disponibile» vale solo per questo campo. Con «Segna chiuso» scegli se chiudere solo questo campo o tutta la struttura.", // TODO(copy:app) — #103 — #118
  "result.status.closed": "Chiuso", // TODO(copy:app)
  "result.status.closedReason": "Chiuso · {reason}", // TODO(copy:app)
  "result.status.unavailableReason": "Non disponibile · {reason}", // TODO(copy:app) — #125
  "gestore.closure.title": "Chiudi la struttura", // TODO(copy:app)
  "gestore.closure.allDay": "Tutto il giorno", // TODO(copy:app)
  "gestore.closure.daysAllDay": "{n} giorni · tutto il giorno", // TODO(copy:app)
  "gestore.closure.allFields": "Vale per tutti i campi della struttura.", // TODO(copy:app)
  "gestore.closure.allFieldsNamed": "Vale per tutti i campi di {name}.", // TODO(copy:app)
  "gestore.closure.noteLabel": "Motivo (facoltativo)", // TODO(copy:app)
  "gestore.closure.notePlaceholder": "Ferie", // TODO(copy:app)
  "gestore.no.body": "Indica da quando a quando il campo è occupato e perché.", // TODO(copy:app) — #125
  "gestore.check.reasonOther": "Altro", // TODO(copy:app) — #125
  "gestore.check.otherNotePlaceholder": "Lavori al campo", // TODO(copy:app) — #125
  "gestore.check.otherNoteInfo": "Lo leggono i giocatori che cercano questo orario.", // TODO(copy:app) — #125
  "gestore.check.propose.action": "Proponi un altro orario", // TODO(copy:app) — #126
  "gestore.check.propose.title": "Altro orario libero", // TODO(copy:app) — #126
  "gestore.check.propose.body": "L'orario richiesto viene segnato occupato: puoi liberarlo dal calendario.", // TODO(copy:app) — #126
  "gestore.check.propose.info": "Indica un orario dello stesso giorno in cui il campo è libero: diventa «Disponibile» nel calendario e i giocatori in attesa ricevono la proposta. {agentName} non prenota da solo: decide il giocatore.", // TODO(copy:app) — #126
  "gestore.check.propose.allFields": "Tutti i campi da calcio a {n}", // TODO(copy:app) — #126
  "gestore.check.propose.submit": "Invia proposta", // TODO(copy:app) — #126
  "gestore.check.propose.err.same": "Scegli due orari diversi.", // TODO(copy:app) — #126
  "gestore.check.propose.err.past": "Questo orario è già passato.", // TODO(copy:app) — #126
  "gestore.check.propose.err.covers": "L'altro orario comprende quello richiesto: se il campo è libero, rispondi «Sì, libero».", // TODO(copy:app) — #126
  "gestore.check.propose.err.invalid": "Orario non valido. Controlla gli orari e riprova.", // TODO(copy:app) — #126
  "gestore.check.propose.err.short": "L'altro orario deve durare almeno 90 minuti.", // TODO(copy:app) — #126
  "gestore.check.propose.done.offered": "Altro orario proposto ai giocatori in attesa. L'orario richiesto è segnato occupato.", // TODO(copy:app) — #126
  "gestore.check.propose.done.opened": "Altro orario segnato disponibile. L'orario richiesto è segnato occupato.", // TODO(copy:app) — #126
  "gestore.check.propose.done.offeredPartial": "Altro orario proposto ai giocatori in attesa, tranne gli orari già occupati. L'orario richiesto è segnato occupato.", // TODO(copy:app) — #126
  "gestore.check.propose.done.openedPartial": "Altro orario segnato disponibile, tranne gli orari già occupati. L'orario richiesto è segnato occupato.", // TODO(copy:app) — #126
  "gestore.check.propose.done.nothing": "L'orario richiesto è segnato occupato. Nell'altro orario non c'era nulla da segnare disponibile.", // TODO(copy:app) — #126
  "gestore.closure.previewTitle": "Prenotazioni da annullare", // TODO(copy:app)
  "gestore.closure.previewEmpty": "Nessuna prenotazione in questi orari.", // TODO(copy:app)
  "gestore.closure.previewChanged": "Le prenotazioni sono cambiate. Controlla l'elenco e conferma di nuovo.", // TODO(copy:app) — approvato nel piano #103
  "gestore.closure.previewError": "Non riesco a leggere le prenotazioni in questi orari. Riprova.", // TODO(copy:app)
  "gestore.closure.more": "e altre {n}", // TODO(copy:app)
  "gestore.closure.moreOne": "e un'altra", // TODO(copy:app)
  "gestore.closure.warning": "Queste prenotazioni vengono annullate e i giocatori sono avvisati. Leggono il motivo «Chiusura», oppure quello che scrivi qui sopra.", // TODO(copy:app)
  "gestore.closure.warningOne": "Questa prenotazione viene annullata e il giocatore è avvisato. Legge il motivo «Chiusura», oppure quello che scrivi qui sopra.", // TODO(copy:app)
  "gestore.closure.done": "Struttura chiusa.", // TODO(copy:app)
  "gestore.closure.doneCancelled": "Struttura chiusa. {n} prenotazioni annullate.", // TODO(copy:app)
  "gestore.closure.doneCancelledOne": "Struttura chiusa. 1 prenotazione annullata.", // TODO(copy:app)
  "gestore.closure.scopeLabel": "Che cosa chiudi?", // TODO(copy:app) — #118
  "gestore.closure.scopeField": "Solo {field}", // TODO(copy:app) — #118
  "gestore.closure.scopeStructure": "Tutta la struttura", // TODO(copy:app) — #118
  "gestore.closure.titleField": "Chiudi il campo", // TODO(copy:app) — #118
  "gestore.closure.onlyField": "Vale solo per {field}. Gli altri campi non cambiano.", // TODO(copy:app) — #118
  "gestore.closure.doneField": "Campo chiuso.", // TODO(copy:app) — #118
  "gestore.closure.doneFieldCancelledOne": "Campo chiuso. 1 prenotazione annullata.", // TODO(copy:app) — #118
  "gestore.closure.doneFieldCancelled": "Campo chiuso. {n} prenotazioni annullate.", // TODO(copy:app) — #118
  "gestore.reopen.title": "Rendere disponibile la struttura?", // TODO(copy:app)
  "gestore.reopen.info": "Vale per tutti i campi, anche per le chiusure di un solo campo in questi orari. Le prenotazioni annullate con la chiusura restano annullate.", // TODO(copy:app)
  "gestore.reopen.done": "Struttura di nuovo disponibile.", // TODO(copy:app)
  "gestore.closed.title": "Campo chiuso", // TODO(copy:app)
  "gestore.closed.titleStructure": "Struttura chiusa", // TODO(copy:app)
  "gestore.closed.reason": "Motivo", // TODO(copy:app)
  "gestore.closed.wholeDay": "tutto il giorno", // TODO(copy:app)
  "gestore.closed.badge": "Chiuso", // TODO(copy:app)
  "gestore.closed.onlyThisField": "Le operazioni riguardano solo questo campo.", // TODO(copy:app)
  "gestore.closed.allFields": "Vale per tutti i campi.", // TODO(copy:app)
  "gestore.closed.edit": "Modifica chiusura", // TODO(copy:app)
  "gestore.closed.reopen": "Rendi disponibile il campo", // TODO(copy:app)
  "gestore.closed.reopenOnlyField": "Rendi disponibile solo questo campo", // TODO(copy:app)
  "gestore.closed.reopenTitle": "Rendere disponibile il campo?", // TODO(copy:app)
  "gestore.closed.reopenInfo": "Le prenotazioni annullate non tornano: i giocatori sono già stati avvisati.", // TODO(copy:app)
  "gestore.closed.reopened": "Campo di nuovo disponibile", // TODO(copy:app)
  "gestore.closed.editInfo": "Le prenotazioni dentro il nuovo orario vengono annullate: il giocatore legge il motivo.", // TODO(copy:app)
  "gestore.event.origin.checkNo": "Risposta a una verifica", // TODO(copy:app)
  "gestore.event.origin.conflictReport": "Annullamento di una prenotazione", // TODO(copy:app)
  "gestore.booking.cancelledByClosure": "Annullata per chiusura", // TODO(copy:app)
  "gestore.booking.cancelledByClosureReason": "Annullata per chiusura: {reason}", // TODO(copy:app)
  "gestore.booking.timeline.closure": "Chiusura", // TODO(copy:app)
  "gestore.booking.timeline.closureReason": "Chiusura · {reason}", // TODO(copy:app)
  // Gestore: avviso sulla prenotazione (non la annulla)
  "gestore.variation.notify": "Avvisa il giocatore", // TODO(copy:app)
  "gestore.note.label": "Messaggio", // TODO(copy:app)
  "gestore.note.placeholder": "Le docce oggi non funzionano, il campo è regolarmente disponibile.", // TODO(copy:app)
  "gestore.note.info": "La prenotazione resta valida. Il giocatore riceve il messaggio.", // TODO(copy:app)
  "gestore.note.submit": "Invia avviso", // TODO(copy:app)
  "gestore.note.sent": "Avviso inviato.", // TODO(copy:app)
  "gestore.note.sectionTitle": "Avvisi inviati", // TODO(copy:app)
  "gestore.note.remove": "Rimuovi", // TODO(copy:app)
  "gestore.note.notActive": "Questa prenotazione non è più attiva.", // TODO(copy:app)
  "gestore.note.noPlayer": "Il giocatore non ha più un account: non è possibile avvisarlo.", // TODO(copy:app)

  // Avvisi attivi (#63)
  "player.notice.title": "Avvisi attivi", // TODO(copy:app)
  "player.notice.label": "Avvisi attivi", // TODO(copy:app)
  "player.notice.more": "+{n} altri avvisi", // TODO(copy:app)
  "player.notice.moreOne": "+1 altro avviso", // TODO(copy:app)
  "gestore.notice.accountTitle": "Avvisi attivi", // TODO(copy:app)
  "gestore.notice.accountSubtitle": "Problemi in corso sulla struttura o su un campo", // TODO(copy:app)
  "gestore.notice.title": "Avvisi attivi", // TODO(copy:app)
  "gestore.notice.lede": "Li vede chi cerca un campo e chi ha già prenotato, finché non li rimuovi o finisce il loro periodo.", // TODO(copy:app)
  "gestore.notice.add": "Nuovo avviso", // TODO(copy:app)
  "gestore.notice.empty": "Nessun avviso attivo. Se c'è un problema sulla struttura o su un campo, pubblicalo qui.", // TODO(copy:app)
  "gestore.notice.wholeStructure": "Tutta la struttura", // TODO(copy:app)
  "gestore.notice.meta": "{target} · {day}", // TODO(copy:app)
  "gestore.notice.remove": "Rimuovi", // TODO(copy:app)
  "gestore.notice.removeTitle": "Rimuovere l'avviso?", // TODO(copy:app)
  "gestore.notice.removeBody": "{target}: «{text}»", // TODO(copy:app)
  "gestore.notice.removeConfirm": "Rimuovi avviso", // TODO(copy:app)
  "gestore.notice.removed": "Avviso rimosso.", // TODO(copy:app)
  "gestore.notice.formTitle": "Nuovo avviso", // TODO(copy:app)
  "gestore.notice.targetLabel": "Riguarda", // TODO(copy:app)
  "gestore.notice.textLabel": "Avviso", // TODO(copy:app)
  "gestore.notice.placeholder": "3 luci su 4 spente.", // TODO(copy:app)
  "gestore.notice.info": "Lo vede chi cerca un campo e chi ha già prenotato. Resta visibile finché non lo rimuovi.", // TODO(copy:app)
  "gestore.notice.infoNotify": "I giocatori con una partita nei prossimi {n} giorni ricevono anche una notifica.", // TODO(copy:app)
  "gestore.notice.infoNotifyOne": "I giocatori con una partita nelle prossime 24 ore ricevono anche una notifica.", // TODO(copy:app)
  "gestore.notice.metaPeriod": "{target} · {period}", // TODO(copy:app)
  "gestore.notice.periodCheck": "Solo per un periodo", // TODO(copy:app)
  "gestore.notice.periodInfo": "Indica quando c'è il problema. L'avviso compare solo su ricerche e prenotazioni in quel periodo.", // TODO(copy:app)
  "gestore.notice.periodFrom": "Dal", // TODO(copy:app)
  "gestore.notice.periodTo": "Al", // TODO(copy:app)
  "gestore.notice.periodOrder": "La fine deve essere dopo l'inizio.", // TODO(copy:app)
  "gestore.notice.periodPast": "Questo periodo è già finito.", // TODO(copy:app)
  "gestore.notice.infoPeriod": "Lo vede chi cerca un campo o ha una prenotazione in quel periodo. Sparisce da solo quando il periodo finisce.", // TODO(copy:app)
  "gestore.notice.infoNotifyPeriod": "I giocatori con una partita in quel periodo ricevono anche una notifica.", // TODO(copy:app)
  "gestore.notice.submit": "Pubblica avviso", // TODO(copy:app)
  "gestore.notice.published": "Avviso pubblicato.", // TODO(copy:app)
  "gestore.notice.fieldGone": "Questo campo non esiste più.", // TODO(copy:app)
  "player.notes.title": "Comunicazioni dalla struttura", // TODO(copy:app)

  // Spostamento della partita (Trello #79/#80)
  "player.move.action": "Sposta la partita", // TODO(copy:app)
  "player.move.title": "Sposta la partita", // TODO(copy:app)
  "player.move.day": "Giorno", // TODO(copy:app)
  "player.move.time": "Ora", // TODO(copy:app)
  "player.move.noteLabel": "Messaggio per la struttura", // TODO(copy:app)
  "player.move.info": "La richiesta va alla struttura. Finché non risponde la prenotazione resta com'è.", // TODO(copy:app)
  "player.move.submit": "Invia richiesta", // TODO(copy:app)
  "player.move.sent": "Richiesta inviata.", // TODO(copy:app)
  "player.move.slotTaken": "Quell'orario non è libero.", // TODO(copy:app)
  "player.move.sameSlot": "È già l'orario della prenotazione.", // TODO(copy:app)
  "player.move.alreadyPending": "C'è già una richiesta in attesa.", // TODO(copy:app)
  "player.move.pending": "Hai chiesto di spostare a {slot}. In attesa della struttura.", // TODO(copy:app)
  "player.move.withdraw": "Ritira la richiesta", // TODO(copy:app)
  "player.move.withdrawn": "Richiesta ritirata.", // TODO(copy:app)
  "player.move.notActive": "Questa prenotazione non è più modificabile.", // TODO(copy:app)
  "gestore.move.request": "Il giocatore chiede di spostare a {slot}.", // TODO(copy:app)
  "gestore.move.note": "Messaggio: {note}", // TODO(copy:app)
  "gestore.move.accept": "Accetta lo spostamento", // TODO(copy:app)
  "gestore.move.decline": "Rifiuta", // TODO(copy:app)
  "gestore.move.accepted": "Spostamento accettato.", // TODO(copy:app)
  "gestore.move.declined": "Richiesta rifiutata.", // TODO(copy:app)
  "gestore.move.stale": "Questa richiesta non è più in attesa.", // TODO(copy:app)
  "gestore.move.notAvailable": "Quell'orario non è più libero.", // TODO(copy:app)
  "gestore.variation.move": "Proponi un altro orario", // TODO(copy:app)
  "gestore.move.day": "Giorno", // TODO(copy:app)
  "gestore.move.time": "Ora", // TODO(copy:app)
  "gestore.move.field": "Campo", // TODO(copy:app)
  "gestore.move.noteLabel": "Messaggio per il giocatore", // TODO(copy:app)
  "gestore.move.formInfo": "Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione resta com'è.", // TODO(copy:app)
  "gestore.move.submit": "Invia richiesta", // TODO(copy:app)
  "gestore.move.sent": "Richiesta inviata.", // TODO(copy:app)
  "gestore.move.slotTaken": "Quell'orario non è libero.", // TODO(copy:app)
  "gestore.move.sameSlot": "È già l'orario della prenotazione.", // TODO(copy:app)
  "gestore.move.alreadyPending": "C'è già una richiesta in attesa.", // TODO(copy:app)
  "gestore.move.proposed": "Hai proposto {slot}. In attesa della risposta del giocatore.", // TODO(copy:app)
  "gestore.move.withdraw": "Ritira la proposta", // TODO(copy:app)
  "gestore.move.withdrawn": "Proposta ritirata.", // TODO(copy:app)
  "player.move.accept": "Accetta lo spostamento", // TODO(copy:app)
  "player.move.decline": "Rifiuta", // TODO(copy:app)
  "player.move.accepted": "Spostamento accettato.", // TODO(copy:app)
  "player.move.declined": "Richiesta rifiutata.", // TODO(copy:app)
  "player.move.stale": "Questa richiesta non è più in attesa.", // TODO(copy:app)
  "player.move.notAvailable": "Quell'orario non è più libero.", // TODO(copy:app)
  "player.move.note": "Messaggio: {note}", // TODO(copy:app)
  "player.move.fromStructure": "La struttura chiede di spostare la partita a {slot}.", // TODO(copy:app)
  "player.notifiche.title": "Notifiche", // TODO(copy:app)
  "player.notifiche.lede": "Le decisioni che aspettano te.", // TODO(copy:app)
  "player.notifiche.decisions": "Da decidere", // TODO(copy:app)
  "player.notifiche.decisionsEmpty": "Nessuna decisione in attesa.", // TODO(copy:app)
  "player.notifiche.cancelled": "Annullate dalla struttura", // TODO(copy:app)
  "player.notifiche.cancelledEmpty": "Nessuna prenotazione annullata dalla struttura.", // TODO(copy:app)
  "player.notifiche.option": "Vuoi prenotare?", // TODO(copy:app)
  "player.notifiche.move": "Richiesta di spostamento", // TODO(copy:app)
  "gestore.move.holdTitle": "Spostamento in attesa", // TODO(copy:app)
  "gestore.move.holdInfo": "Il nuovo orario resta bloccato finché la richiesta di spostamento non ha risposta.", // TODO(copy:app)
  "gestore.move.holdLink": "Vai alla prenotazione", // TODO(copy:app) — #108
  "gestore.move.dialogTitle": "Richiesta di spostamento", // TODO(copy:app) — #108
  "gestore.move.dialogText": "{name} chiede di spostare a {slot}.", // TODO(copy:app) — #108
  "gestore.move.newPrice": "Nuovo prezzo: {price}", // TODO(copy:app) — #108
  "gestore.move.badge.player": "Spostamento richiesto", // TODO(copy:app) — #108
  "gestore.move.badge.gestore": "Spostamento proposto", // TODO(copy:app) — #108
  "gestore.move.listTitle": "Richieste di spostamento", // TODO(copy:app) — #108

  // Gestore: struttura e campi
  "gestore.structure.noGeocode": "Senza geocodifica la struttura non entra nei filtri per distanza.", // TODO(copy:app)
  "gestore.structure.saved": "Dati salvati.", // TODO(copy:app)
  "gestore.structure.nameTaken": "Esiste già una struttura con questo nome.", // TODO(copy:app)
  "gestore.fields.versus": "{n} vs {n}",
  "gestore.fields.versusLong": "{n} contro {n}", // TODO(copy:app)
  "gestore.fields.meta": "Calcio a {n} · {env} · {surface}", // TODO(copy:app)
  "gestore.fields.option": "{name} · Calcio a {n}", // TODO(copy:app)
  "gestore.fields.price": "€ {price} / 90 minuti", // TODO(copy:app)
  "gestore.fields.saved": "Campo salvato.", // TODO(copy:app)
  "gestore.fields.nameTaken": "Esiste già un campo con questo nome.", // TODO(copy:app)
  "gestore.fields.addTitle": "Aggiungi campo", // TODO(copy:app): titolo del dialog
  "gestore.fields.photoLabel": "Foto del campo", // TODO(copy:app)
  "gestore.fields.photoUpload": "Carica foto", // TODO(copy:app)
  "gestore.fields.photoHint": "JPG, PNG o WebP · massimo 5 MB", // TODO(copy:app)
  "gestore.fields.photoReplace": "Sostituisci foto", // TODO(copy:app)
  "gestore.fields.photoRemove": "Rimuovi foto", // TODO(copy:app)
  "gestore.fields.photoUploading": "Caricamento…", // TODO(copy:app)
  "gestore.fields.photoBadType": "Formato non supportato. Usa JPG, PNG o WebP.", // TODO(copy:app)
  "gestore.fields.photoTooBig": "La foto supera i 5 MB.", // TODO(copy:app)
  "gestore.fields.photoFailed": "Caricamento non riuscito. Riprova.", // TODO(copy:app)
  "gestore.fields.preferred": "Campo preferito per il calcio a {n}", // TODO(copy:app)
  "gestore.fields.preferredHint": "I giocatori vedono la foto di questo campo per il calcio a {n}. Ne puoi scegliere uno solo: sostituisce il precedente.", // TODO(copy:app)
  "gestore.fields.preferredBadge": "Campo preferito", // TODO(copy:app)

  // Gestore: canali e fasce (UC34)
  "gestore.channels.removeRange": "Rimuovi fascia", // TODO(copy:app)
  "gestore.channels.saved": "Disponibilità salvata.", // TODO(copy:app)
  // «Nessuna chiamata reale nella demo.» non c'è: tolta su richiesta dell'utente (2026-11-18), la demo non c'è più.
  "gestore.channels.queste-fasce-riguardano-solo-le-chia": "Queste fasce riguardano solo le chiamate di fallback al gestore. Gli aggiornamenti sul canale principale continuano ad arrivare.",
  "gestore.channels.summaryLine": "{days} · {range}", // TODO(copy:app)
  "gestore.channels.invalidRange": "Controlla gli orari: le fasce devono avere inizio prima della fine e non sovrapporsi.", // TODO(copy:app)
  "gestore.channels.noDays": "Scegli almeno un giorno.", // TODO(copy:app)
  "gestore.channels.primaryError": "Il canale non può essere impostato come principale.", // TODO(copy:app)

  // Gestore: registrazione (UC27)
  "gestore.register.invalid": "Controlla i dati: indirizzo, CAP di 5 cifre e password di almeno 8 caratteri.", // TODO(copy:app)
  "gestore.register.nameTaken": "Esiste già una struttura con questo nome.", // TODO(copy:app)
  "gestore.register.inviteInvalid": "Il link di invito non è valido o è scaduto. Chiedi un nuovo invito.", // TODO(copy:app)
  "gestore.register.username": "Username (facoltativo)", // Richiesta utente 2026-11-08
  "gestore.register.passwordRepeat": "Ripeti password", // Richiesta utente 2026-11-08
  "gestore.register.passwordMismatch": "Le password non coincidono.", // Richiesta utente 2026-11-08
  "gestore.register.invitedEmail": "Email invitata",
  "gestore.verifiche.skipNote": "Puoi collegare i canali anche più tardi da «Canali e notifiche».", // TODO(copy:app)
  "gestore.otp.invalid": "Codice non valido. Riprova.", // TODO(copy:app)
  "gestore.otp.expired": "Il codice è scaduto. Invia di nuovo.", // TODO(copy:app)
  "gestore.otp.cooldown": "Attendi qualche istante prima di richiedere un nuovo codice.", // TODO(copy:app)
  "gestore.otp.phoneInUse": "Questo telefono è già collegato a un altro account.", // TODO(copy:app)
  "gestore.otp.sendFailed": "Invio del codice non riuscito. Riprova.", // TODO(copy:app)
  // Cambio di email e telefono (Trello #151)
  "gestore.home.securitySub": "Email e telefono dell’account", // TODO(copy:app)
  "security.emailCodeTo": "Ti inviamo un codice a {email}", // TODO(copy:app)
  "contactChange.change": "Cambia", // TODO(copy:app)
  "contactChange.change.email": "Cambia email", // TODO(copy:app)
  "contactChange.change.phone": "Cambia telefono", // TODO(copy:app)
  "contactChange.identity.title": "Conferma che sei tu", // TODO(copy:app)
  "contactChange.identity.password": "Password attuale", // TODO(copy:app)
  "contactChange.identity.code": "Codice di conferma", // TODO(copy:app)
  "contactChange.identity.google": "Conferma con Google", // TODO(copy:app)
  "contactChange.sentTo": "Codice inviato a {target}", // TODO(copy:app)
  "contactChange.new.title.email": "Nuova email", // TODO(copy:app)
  "contactChange.new.title.phone": "Nuovo numero", // TODO(copy:app)
  "contactChange.new.label.email": "Email", // TODO(copy:app)
  "contactChange.new.label.phone": "Telefono", // TODO(copy:app)
  "contactChange.new.info": "Ti inviamo un codice al nuovo recapito. Finché non lo inserisci resta valido quello attuale.", // TODO(copy:app)
  "contactChange.warn.whatsapp": "Con il nuovo numero WhatsApp viene scollegato. Potrai ricollegarlo subito dopo.", // TODO(copy:app)
  "contactChange.warn.gestore": "Il nuovo numero diventa anche il recapito delle tue strutture: {agentName} chiamerà questo numero.", // TODO(copy:app)
  "contactChange.warn.sessions": "Dopo il cambio chiudiamo le sessioni aperte sugli altri dispositivi.", // TODO(copy:app)
  "contactChange.code.title": "Inserisci il codice", // TODO(copy:app)
  "contactChange.resendIn": "Nuovo codice tra {seconds} s", // TODO(copy:app)
  "contactChange.fix.email": "Correggi email", // TODO(copy:app)
  "contactChange.fix.phone": "Correggi numero", // TODO(copy:app)
  "contactChange.done.phone": "Numero aggiornato.", // TODO(copy:app)
  "contactChange.done.phone.unlinked": "WhatsApp è stato scollegato: se vuoi, ricollegalo con il nuovo numero.", // TODO(copy:app)
  "contactChange.done.phone.gestore": "Le chiamate per le tue strutture arrivano ora a questo numero.", // TODO(copy:app)
  "contactChange.done.email": "Email aggiornata. Le sessioni sugli altri dispositivi sono state chiuse.", // TODO(copy:app)
  "contactChange.done.email.login": "Per accedere usa il nuovo indirizzo.", // TODO(copy:app)
  "contactChange.err.password": "Password non corretta. Riprova.", // TODO(copy:app)
  "contactChange.err.expired": "Il codice è scaduto. Richiedine uno nuovo.", // TODO(copy:app)
  "contactChange.err.locked": "Troppi tentativi. Richiedi un nuovo codice.", // TODO(copy:app)
  "contactChange.err.passwordLocked": "Troppi tentativi. Riprova tra qualche minuto.", // TODO(copy:app)
  "contactChange.err.cooldown": "Attendi {seconds} secondi prima di richiedere un nuovo codice.", // TODO(copy:app)
  "contactChange.err.emailInUse": "Questa email è già collegata a un altro account.", // TODO(copy:app)
  "contactChange.err.invalid.email": "Controlla l’indirizzo email.", // TODO(copy:app)
  "contactChange.err.invalid.phone": "Controlla il numero: scrivilo con il prefisso, ad esempio +39 333 1234567.", // TODO(copy:app)
  "contactChange.err.same.email": "È già la tua email attuale.", // TODO(copy:app)
  "contactChange.err.same.phone": "È già il tuo numero attuale.", // TODO(copy:app)
  "contactChange.err.googleMismatch": "Hai scelto un account Google diverso da quello collegato. Riprova con l’account con cui accedi.", // TODO(copy:app)
  "contactChange.err.googleFailed": "Conferma con Google non riuscita. Riprova.", // TODO(copy:app)
  "contactChange.err.confirmExpired": "La conferma è scaduta. Ripeti la verifica per continuare.", // TODO(copy:app)

  // Eliminazione account
  "account.delete.title": "Gestione account", // TODO(copy:app)
  "account.delete.text": "Puoi richiedere l’eliminazione del tuo account.", // TODO(copy:app)
  "account.delete.open": "Elimina account", // TODO(copy:app)
  "account.delete.eyebrow.player": "ACCOUNT GIOCATORE", // TODO(copy:app)
  "account.delete.eyebrow.manager": "ACCOUNT GESTORE", // TODO(copy:app)
  "account.delete.dialogTitle": "Eliminare il tuo account?", // TODO(copy:app)
  "account.delete.player.body1": "Perderai l’accesso al tuo profilo, alle preferenze e ai canali collegati. Le ricerche aperte saranno interrotte.", // TODO(copy:app)
  "account.delete.player.body2": "Le prenotazioni già confermate non saranno annullate automaticamente.", // TODO(copy:app)
  "account.delete.manager.body1": "Perderai l’accesso all’account gestore. {name} smetterà di accettare nuove operazioni per la struttura.", // TODO(copy:app)
  "account.delete.manager.body2": "Le prenotazioni già confermate non saranno annullate automaticamente.", // TODO(copy:app)
  "account.delete.manager.body3": "Prima della chiusura verranno gestiti i campi, le prenotazioni e il rinnovo dell’eventuale abbonamento.", // TODO(copy:app)
  "account.delete.final": "La chiusura dell’account è definitiva.", // TODO(copy:app)
  "account.delete.keep": "Mantieni account", // TODO(copy:app)
  "account.delete.confirm": "Conferma eliminazione", // TODO(copy:app)
  "account.delete.sent.title": "Richiesta di eliminazione inviata", // TODO(copy:app)
  "account.delete.sent.text": "Ti aggiorneremo sul completamento attraverso il tuo recapito verificato.", // TODO(copy:app)
  "account.delete.cancelled": "La richiesta di eliminazione dell’account è stata annullata.", // TODO(copy:app)

  // Gestore: abbonamento (UC22)
  "gestore.subscription.changed": "Stato aggiornato.", // TODO(copy:app)
  "gestore.subscription.trialBody": "{agentName} sta gestendo le prenotazioni della tua struttura. La prova dura {days} giorni e finisce il {date}.", // TODO(copy:app)
  "gestore.subscription.endingBody": "La prova finisce il {date}. Attiva l'abbonamento per non sospendere le nuove operazioni {delAgent}.", // TODO(copy:app)
  "gestore.subscription.includes": "Un solo piano, con tutto: app, WhatsApp, Telegram e telefono.", // TODO(copy:app)
  "gestore.subscription.price": "{price} al mese, IVA inclusa", // TODO(copy:app)
  "gestore.subscription.priceNote": "Si rinnova ogni mese. Puoi disdire quando vuoi: resta attivo fino alla fine del periodo pagato.", // TODO(copy:app)
  "gestore.subscription.activeBody": "Si rinnova il {date} a {price} al mese.", // TODO(copy:app)
  "gestore.subscription.cancellingBadge": "Attivo fino al {date}", // TODO(copy:app)
  "gestore.subscription.cancellingBody": "Hai disdetto il rinnovo. Dal {date} le nuove operazioni {delAgent} sono sospese.", // TODO(copy:app)
  "gestore.subscription.resume": "Riattiva il rinnovo", // TODO(copy:app)
  "gestore.subscription.ended": "Abbonamento terminato", // TODO(copy:app)
  "gestore.subscription.expiredKeeps": "Le prenotazioni esistenti restano valide. Storico e report restano consultabili.", // TODO(copy:app)
  "gestore.subscription.pastDue": "Non siamo riusciti ad addebitare il rinnovo. Aggiorna il metodo di pagamento: riproviamo nei prossimi giorni. Se il pagamento non riesce l'abbonamento termina.", // TODO(copy:app)
  "gestore.subscription.fixPayment": "Aggiorna il pagamento", // TODO(copy:app)
  "gestore.subscription.manage": "Gestisci pagamento e ricevute", // TODO(copy:app)
  "gestore.subscription.notConfigured": "I pagamenti non sono ancora attivi. Riprova più avanti.", // TODO(copy:app)
  "gestore.subscription.return.success": "Pagamento ricevuto. L'abbonamento è attivo.", // TODO(copy:app)
  "gestore.subscription.return.pending": "Pagamento ricevuto. Stiamo attivando l'abbonamento: ci vuole qualche istante.", // TODO(copy:app)
  "gestore.subscription.return.cancelled": "Pagamento annullato. Non ti è stato addebitato nulla.", // TODO(copy:app)

  // Piano del giocatore (Trello #115)
  "player.plan.account.row.title": "Il tuo piano", // TODO(copy:app)
  "player.plan.account.row.sub.trial": "Prova gratuita · {n} giorni rimanenti", // TODO(copy:app)
  "player.plan.account.row.sub.free": "Free · {pct}% del limite di oggi", // TODO(copy:app)
  "player.plan.account.row.sub.paid": "Completo", // TODO(copy:app)
  "player.plan.eyebrow": "IL TUO PIANO", // TODO(copy:app)
  "player.plan.title": "Scegli come usare {agentNameMid}.", // TODO(copy:app)
  "player.plan.current": "Il tuo piano attuale", // TODO(copy:app)
  "player.plan.badge.trial": "Prova gratuita · {n} giorni rimanenti", // TODO(copy:app)
  "player.plan.badge.trialLast": "Prova gratuita · ultimo giorno", // TODO(copy:app)
  "player.plan.badge.free": "Free", // TODO(copy:app)
  "player.plan.badge.paid": "Completo", // TODO(copy:app)
  "player.plan.badge.cancelling": "Completo fino al {date}", // TODO(copy:app)
  "player.plan.body.trial": "Durante la prova hai tutto: app, Telegram e WhatsApp, senza limiti. Al termine passi al piano Free, senza alcun addebito.", // TODO(copy:app)
  "player.plan.body.free": "Usi {agentNameMid} nell'app e su Telegram, con un limite giornaliero di messaggi.", // TODO(copy:app)
  "player.plan.body.paid": "Si rinnova il {date} a {price} al mese.", // TODO(copy:app)
  "player.plan.body.cancelling": "Hai disdetto il rinnovo. Dal {date} passi al piano Free.", // TODO(copy:app)
  "player.plan.free.title": "Free", // TODO(copy:app)
  "player.plan.free.includes": "App e notifiche · Telegram · limite giornaliero di messaggi {conAgent}", // TODO(copy:app)
  "player.plan.paid.title": "Completo", // TODO(copy:app)
  "player.plan.paid.includes": "App e notifiche · Telegram · WhatsApp · nessun limite di messaggi", // TODO(copy:app)
  "player.plan.price": "{price} al mese, IVA inclusa", // TODO(copy:app)
  "player.plan.priceNote": "Si rinnova ogni mese. Puoi disdire quando vuoi: resta attivo fino alla fine del periodo pagato.", // TODO(copy:app)
  "player.plan.subscribe": "Passa a Completo", // TODO(copy:app)
  "player.plan.manage": "Gestisci pagamento e ricevute", // TODO(copy:app)
  "player.plan.resume": "Riattiva il rinnovo", // TODO(copy:app)
  "player.plan.fixPayment": "Aggiorna il pagamento", // TODO(copy:app)
  "player.plan.notConfigured": "I pagamenti non sono ancora attivi. Riprova più avanti.", // TODO(copy:app)
  "player.plan.return.success": "Pagamento ricevuto. Il piano Completo è attivo.", // TODO(copy:app)
  "player.plan.return.pending": "Pagamento ricevuto. Stiamo attivando il piano: ci vuole qualche istante.", // TODO(copy:app)
  "player.plan.return.cancelled": "Pagamento annullato. Non ti è stato addebitato nulla.", // TODO(copy:app)
  "player.plan.pastDue": "Non siamo riusciti ad addebitare il rinnovo. Aggiorna il metodo di pagamento: riproviamo nei prossimi giorni. Se il pagamento non riesce torni al piano Free.", // TODO(copy:app)
  "player.plan.receipts": "Le ricevute ti arrivano per email.", // TODO(copy:app)
  "player.plan.meter.trial.eyebrow": "Prova gratuita", // TODO(copy:app)
  "player.plan.meter.trial.days": "{n} giorni rimanenti", // TODO(copy:app)
  "player.plan.meter.trial.lastDay": "Ultimo giorno di prova", // TODO(copy:app)
  "player.plan.meter.trial.aria": "Tempo di prova trascorso", // TODO(copy:app)
  "player.plan.meter.free.eyebrow": "Piano Free · utilizzo di oggi", // TODO(copy:app)
  "player.plan.meter.free.line": "{pct}% del limite di oggi · si azzera a mezzanotte", // TODO(copy:app)
  "player.plan.meter.free.reached": "Limite di oggi raggiunto · si azzera a mezzanotte", // TODO(copy:app)
  "player.plan.meter.free.aria": "Utilizzo di oggi", // TODO(copy:app)
  "player.plan.meter.link": "Vedi i piani", // TODO(copy:app)
  "player.plan.meter.pastDue": "Pagamento non riuscito", // TODO(copy:app)
  "player.plan.meter.pastDueLink": "Aggiorna il pagamento", // TODO(copy:app)
  "channels.whatsappPlan": "Compreso nel piano Completo", // TODO(copy:app)
  "channels.whatsappPlanLink": "Vedi i piani", // TODO(copy:app)
  "gestore.notifiche.title": "Notifiche", // TODO(copy:app)
  "gestore.notifiche.lede": "Verifiche, richieste di spostamento e prenotazioni della tua struttura.", // TODO(copy:app)
  "gestore.notifiche.bell-one": "Notifiche, 1 verifica in attesa", // TODO(copy:app)
  "gestore.notifiche.bell-many": "Notifiche, {n} verifiche in attesa", // TODO(copy:app)
  "gestore.notifiche.bell.moves-one": "Notifiche, 1 richiesta di spostamento in attesa", // TODO(copy:app)
  "gestore.notifiche.bell.moves-many": "Notifiche, {n} richieste di spostamento in attesa", // TODO(copy:app)
  "gestore.notifiche.bell.mixed": "Notifiche, {checks} e {moves} in attesa", // TODO(copy:app) — parti qui sotto: «2 verifiche e 1 richiesta di spostamento»
  "gestore.notifiche.bell.part-checks-one": "1 verifica", // TODO(copy:app)
  "gestore.notifiche.bell.part-checks-many": "{n} verifiche", // TODO(copy:app)
  "gestore.notifiche.bell.part-moves-one": "1 richiesta di spostamento", // TODO(copy:app)
  "gestore.notifiche.bell.part-moves-many": "{n} richieste di spostamento", // TODO(copy:app)
  "gestore.notifiche.bell.with-bookings": "{pending}, {bookings}", // TODO(copy:app) — «Notifiche, 2 verifiche in attesa, 3 nuove prenotazioni»
  "gestore.notifiche.bell.part-bookings-one": "1 nuova prenotazione", // TODO(copy:app)
  "gestore.notifiche.bell.part-bookings-many": "{n} nuove prenotazioni", // TODO(copy:app)
  "gestore.notifiche.new": "Nuova", // TODO(copy:app)
  "gestore.notifiche.count-max": "99+", // TODO(copy:app)
  "gestore.calendar.title": "Calendario", // TODO(copy:app)
  "gestore.calendar.torna-alle-notifiche": "Torna alle notifiche", // TODO(copy:app)
  "gestore.calendar.torna-al-calendario": "Torna al calendario", // TODO(copy:app)
  "gestore.calendar.verifica-disponibilita": "Verifica disponibilità", // TODO(copy:app)
  "gestore.calendar.in-questo-orario-c-e-una-prenotazione": "In questo orario c'è una prenotazione. Controlla il calendario.", // TODO(copy:app) — deciso con l'utente il 2026-12-03 (#103)
  "gestore.calendar.il-campo-e-libero": "Il campo è libero? Con il sì resta disponibile: {agentNameMid} può prenotarlo anche più avanti.", // TODO(copy:app) — #103
  "gestore.calendar.lede": "Disponibilità dei tuoi campi.", // TODO(copy:app) — #103
  "action.segna-aperto": "Segna disponibile", // TODO(copy:app) — #103
  "action.nuova-ricorrenza": "Nuova ricorrenza", // TODO(copy:app) — #112
  "action.libera-da-questa-in-poi": "Libera da questa in poi", // TODO(copy:app) — #112
  "action.rendi-disponibile-da-questa-in-poi": "Rendi disponibile da questa in poi", // TODO(copy:app) — #112
  "gestore.recurring.kind.label": "Cosa succede in questi orari?", // TODO(copy:app) — #112
  "gestore.recurring.kind.open": "Disponibile", // TODO(copy:app) — #112
  "gestore.recurring.kind.busy": "Occupazione esterna", // TODO(copy:app) — #112
  "gestore.recurring.kind.closed": "Chiusura", // TODO(copy:app) — #112
  "gestore.recurring.kind.info": "Disponibile: {agentName} può prenotare questi orari subito, senza chiederti conferma. Occupazione esterna: il campo è già impegnato e non viene proposto. Chiusura: il campo non è prenotabile.", // TODO(copy:app) — #112
  "gestore.recurring.busyNote.label": "Nota (facoltativo)", // TODO(copy:app) — #112
  "gestore.recurring.busyNote.placeholder": "Scuola calcio", // TODO(copy:app) — #112
  "gestore.recurring.reason.info": "Può comparire come motivo ai giocatori che cercano questo orario.", // TODO(copy:app) — #112
  "gestore.recurring.occ.total": "Occorrenze nel periodo", // TODO(copy:app) — #112
  "gestore.recurring.occ.perimeter": "{n} giorni · {from}–{to}", // TODO(copy:app) — #112
  "gestore.recurring.occ.perimeterOne": "1 giorno · {from}–{to}", // TODO(copy:app) — #117
  "gestore.recurring.occ.toBusy": "Occorrenze da segnare occupate", // TODO(copy:app) — #112
  "gestore.recurring.occ.toClosed": "Occorrenze da segnare chiuse", // TODO(copy:app) — #112
  "gestore.recurring.occ.allFields": "Su tutti i campi della struttura", // TODO(copy:app) — #112
  "gestore.recurring.occ.skipped": "Saltate", // TODO(copy:app) — #112
  "gestore.recurring.skip.exception": "Date escluse: {n}", // TODO(copy:app) — #112
  "gestore.recurring.skip.past": "Già passate: {n}", // TODO(copy:app) — #112
  "gestore.recurring.skip.taken": "Già occupate o chiuse: {n}", // TODO(copy:app) — #112
  "gestore.recurring.skip.held": "Spostamento in corso: {n}", // TODO(copy:app) — #112
  "gestore.recurring.skip.booked": "Con prenotazioni: {n}", // TODO(copy:app) — #112
  "gestore.recurring.bookings.title": "Prenotazioni in questi orari", // TODO(copy:app) — #112
  "gestore.recurring.bookings.label": "Cosa fai con queste prenotazioni?", // TODO(copy:app) — #112
  "gestore.recurring.bookings.skip": "Salta questi orari", // TODO(copy:app) — #112
  "gestore.recurring.bookings.cancel": "Annulla le prenotazioni", // TODO(copy:app) — #112
  "gestore.recurring.bookings.warning": "Sei sicuro? Queste prenotazioni vengono annullate e i giocatori sono avvisati. Leggono il motivo «Decisione della struttura».", // TODO(copy:app) — #112
  "gestore.recurring.bookings.warningOne": "Sei sicuro? Questa prenotazione viene annullata e il giocatore è avvisato. Legge il motivo «Decisione della struttura».", // TODO(copy:app) — #112
  "gestore.recurring.bookings.warningClosed": "Sei sicuro? Queste prenotazioni vengono annullate e i giocatori sono avvisati.", // TODO(copy:app) — #112
  "gestore.recurring.bookings.warningClosedOne": "Sei sicuro? Questa prenotazione viene annullata e il giocatore è avvisato.", // TODO(copy:app) — #112
  "gestore.recurring.noRenewSeries": "La ricorrenza non si rinnova da sola. Puoi toglierla dal dettaglio di una occorrenza.", // TODO(copy:app) — #112
  "gestore.recurring.done": "Ricorrenza salvata.", // TODO(copy:app) — #112
  "gestore.recurring.doneCancelledOne": "Ricorrenza salvata. 1 prenotazione annullata.", // TODO(copy:app) — #112
  "gestore.recurring.doneCancelled": "Ricorrenza salvata. {n} prenotazioni annullate.", // TODO(copy:app) — #112
  "gestore.recurring.none": "Nessuna occorrenza da segnare.", // TODO(copy:app) — #112
  "gestore.series.badge": "Ricorrenza", // TODO(copy:app) — #112
  "gestore.series.scope.label": "Quali occorrenze?", // TODO(copy:app) — #112
  "gestore.series.scope.one": "Solo questa", // TODO(copy:app) — #112
  "gestore.series.scope.from": "Da questa in poi", // TODO(copy:app) — #112
  "gestore.series.scope.info": "Le occorrenze già passate restano nel calendario.", // TODO(copy:app) — #112
  "gestore.series.released": "Occorrenze liberate", // TODO(copy:app) — #112
  "gestore.series.reopened": "Occorrenze di nuovo disponibili", // TODO(copy:app) — #112
  "action.conferma-apertura": "Conferma disponibilità", // TODO(copy:app) — #103
  "gestore.open.confirmBooked": "Sei sicuro? Ci sono dei campi prenotati negli orari selezionati.", // TODO(copy:app) — #103
  "gestore.open.bookable": "{agentName} può prenotare in questi orari subito, senza chiederti conferma.", // TODO(copy:app) — #103
  "gestore.open.none": "Nessun orario da segnare disponibile.", // TODO(copy:app) — #103
  "gestore.open.previewChanged": "Le prenotazioni sono cambiate. Conferma di nuovo.", // TODO(copy:app) — #103
  "gestore.open.tooMany": "Hai selezionato troppi orari. Segnali disponibili un po' per volta.", // TODO(copy:app) — #103
  "gestore.open.done": "Orari segnati disponibili", // TODO(copy:app) — #103
  "gestore.open.cancelled": "{n} prenotazioni annullate.", // TODO(copy:app) — #103
  "gestore.open.cancelledOne": "1 prenotazione annullata.", // TODO(copy:app) — #103
  "gestore.recurring.toOpen": "Ore da segnare disponibili", // TODO(copy:app) — #103
  "gestore.recurring.hoursInPerimeter": "Ore nel perimetro", // TODO(copy:app) — #123
  "gestore.recurring.excluded": "Ore escluse", // TODO(copy:app) — #103
  "gestore.recurring.excludedSub": "Già disponibili, occupate, chiuse o prenotate: nessuna modifica", // TODO(copy:app) — #103
  "gestore.recurring.noRenew": "La ricorrenza non si rinnova da sola e non si annulla in blocco.", // TODO(copy:app) — #103
  "gestore.recurring.summaryInfo": "Il riepilogo prima del salvataggio distingue gli orari da segnare disponibili e quelli esclusi.", // TODO(copy:app) — #103
  "gestore.recurring.periodTooLong": "Scegli un periodo di 400 giorni al massimo.", // TODO(copy:app) — #103
  "gestore.release.openWarning": "L'orario liberato diventa disponibile: {agentNameMid} può prenotarlo subito.", // TODO(copy:app) — #103
  "gestore.release.evento-liberato": "Evento liberato", // TODO(copy:app) — #103
  "gestore.move.oldSlot.question": "Se il giocatore accetta, cosa succede all'orario attuale? (facoltativo)", // TODO(copy:app) — #111
  "gestore.move.oldSlot.busy": "Occupato da terzi", // TODO(copy:app) — #103
  "gestore.move.oldSlot.closed": "Chiuso", // TODO(copy:app) — #103
  "gestore.move.oldSlot.open": "Torna disponibile", // TODO(copy:app) — #103
  "gestore.move.oldSlot.noteHelp": "Può comparire come motivo ai giocatori che cercano questo orario.", // TODO(copy:app) — #103
  "gestore.move.oldSlot.noteRequired": "Scrivi un motivo.", // TODO(copy:app) — #111
  "gestore.move.oldSlot.info": "Se non scegli, dopo lo spostamento l'orario attuale torna «Da verificare». Con «Torna disponibile», {agentName} potrà prenotare l'orario attuale subito dopo lo spostamento.", // TODO(copy:app) — #111
  "gestore.move.oldSlot.reasonLabel": "Motivo", // TODO(copy:app) — #111
  "gestore.move.oldSlot.busyNoteLabel": "Nota sull'orario attuale", // TODO(copy:app) — #111
  "gestore.move.oldSlot.summary": "Orario attuale, se il giocatore accetta", // TODO(copy:app) — #103
  "gestore.move.oldSlot.questionCancel": "Se il giocatore accetta o rifiuta, cosa succede all'orario attuale? (facoltativo)", // TODO(copy:app) — #111
  "gestore.move.oldSlot.infoCancel": "Se non scegli, dopo lo spostamento o l'annullamento l'orario attuale torna «Da verificare». Con «Torna disponibile», {agentName} potrà prenotare l'orario attuale subito dopo lo spostamento o l'annullamento.", // TODO(copy:app) — #111
  "gestore.move.oldSlot.summaryCancel": "Orario attuale, se il giocatore accetta o rifiuta", // TODO(copy:app) — #111
  "gestore.move.formInfoCancel": "Il nuovo orario resta bloccato finché il giocatore risponde. Se rifiuta, la prenotazione viene annullata. Se non risponde, resta com'è.", // TODO(copy:app) — #111
  "gestore.move.onDecline.label": "Se il giocatore rifiuta", // TODO(copy:app) — #111
  "gestore.move.onDecline.cancel": "La prenotazione viene annullata", // TODO(copy:app) — #111
  "gestore.move.onDecline.keep": "La prenotazione resta com'è", // TODO(copy:app) — #111
  "gestore.move.onDecline.summary": "Se il giocatore rifiuta", // TODO(copy:app) — #111
  "gestore.move.onDecline.summaryCancel": "Prenotazione annullata", // TODO(copy:app) — #111
  "gestore.move.onDecline.summaryKeep": "Resta com'è", // TODO(copy:app) — #111
  "player.move.declineCancel": "Rifiuta e annulla la prenotazione", // TODO(copy:app) — #111
  "player.move.cancelWarning": "Se rifiuti, la prenotazione viene annullata.", // TODO(copy:app) — #111
  "player.move.declinedCancelled": "Prenotazione annullata.", // TODO(copy:app) — #111

  // Pagine legali (bozza, in attesa di revisione legale)
  "legal.consent.terms": "termini", // TODO(copy:app)
  "legal.consent.privacy": "informativa privacy", // TODO(copy:app)
  "legal.draft": "Bozza in attesa di revisione legale: il testo non è definitivo.", // TODO(copy:app)
  "legal.terms.title": "Termini di servizio", // TODO(copy:app)
  "legal.terms.s1.title": "Il servizio", // TODO(copy:app)
  "legal.terms.s1.p1": "{serviceName} mette in contatto giocatori e strutture sportive.", // TODO(copy:app)
  "legal.terms.s1.p2": "Una verifica di disponibilità non riserva il campo: la prenotazione avviene solo con l’assegnazione finale.", // TODO(copy:app)
  "legal.terms.s2.title": "Obblighi dei gestori", // TODO(copy:app)
  "legal.terms.s2.p1": "Il gestore comunica subito le prenotazioni ricevute da altri canali.", // TODO(copy:app)
  "legal.terms.s2.p2": "Negli orari disponibili il gestore non accetta prenotazioni da altri canali senza aver prima registrato l'occupazione o la chiusura nel calendario.", // TODO(copy:app)
  "legal.terms.s3.title": "Account e verifiche", // TODO(copy:app)
  "legal.terms.s3.p1": "Per prenotare servono un account e le verifiche richieste (email, telefono, identità). I dati forniti devono essere veri e aggiornati.", // TODO(copy:app)
  "legal.terms.s3.p2": "Puoi chiedere l’eliminazione dell’account dall’area Account.", // TODO(copy:app)
  "legal.terms.s4.title": "Responsabilità", // TODO(copy:app)
  "legal.terms.s4.p1": "[da completare: clausole di responsabilità, dopo la revisione legale]", // TODO(copy:app)
  "legal.terms.s5.title": "Contatti", // TODO(copy:app)
  "legal.terms.s5.p1": "[da completare: titolare del servizio e contatti]", // TODO(copy:app)
  "legal.privacy.title": "Informativa privacy", // TODO(copy:app)
  "legal.privacy.s1.title": "Titolare del trattamento", // TODO(copy:app)
  "legal.privacy.s1.p1": "[da completare: titolare del trattamento e contatti]", // TODO(copy:app)
  "legal.privacy.s2.title": "Dati raccolti", // TODO(copy:app)
  "legal.privacy.s2.p1": "Nome, email e telefono; la verifica dell’identità; la posizione, solo con il tuo consenso; i messaggi scambiati {conAgent}.", // TODO(copy:app)
  "legal.privacy.s3.title": "Finalità", // TODO(copy:app)
  "legal.privacy.s3.p1": "Gestire le prenotazioni e le verifiche. [da completare: basi giuridiche]", // TODO(copy:app)
  "legal.privacy.s3.p2": "Il tuo nome e il tuo telefono arrivano alla struttura solo dopo l’assegnazione.", // TODO(copy:app)
  "legal.privacy.s4.title": "Cosa non conserviamo nei report", // TODO(copy:app)
  "legal.privacy.s4.p1": "Non conserviamo l’audio delle dettature, né il testo grezzo dei messaggi nei report di consumo: restano solo identificativi tecnici, quantità ed esiti. [da verificare: chiamate vocali con le strutture]", // TODO(copy:app)
  "legal.privacy.s9.title": "Analisi automatica delle conversazioni", // TODO(copy:app)
  "legal.privacy.s9.p1": "Le conversazioni {conAgent} sono analizzate in automatico per capire se riguardano il servizio e per scrivere un breve riassunto interno, usato per controllare i costi. L’analisi è fatta da un fornitore esterno di intelligenza artificiale, OpenAI. Il riassunto non riporta i tuoi messaggi né i tuoi dati personali.", // TODO(copy:app)
  "legal.privacy.s9.p2": "Lo stesso vale per la trascrizione delle chiamate: viene analizzata, ma non la conserviamo.", // TODO(copy:app)
  "legal.privacy.s7.title": "Destinatari dei dati", // TODO(copy:app)
  "legal.privacy.s7.p1": "[da completare: destinatari e responsabili del trattamento (fornitori di IA, telefonia, WhatsApp, Telegram, hosting Cloudflare) ed eventuali trasferimenti fuori dall’UE]", // TODO(copy:app)
  "legal.privacy.s8.title": "Cookie", // TODO(copy:app)
  "legal.privacy.s8.p1": "{serviceName} usa solo cookie tecnici propri: mantengono il tuo accesso per 30 giorni dall’ultimo utilizzo e proteggono, per pochi minuti, l’accesso con Google e la verifica dell’identità. Sono strettamente necessari al servizio, quindi non serve il tuo consenso.", // TODO(copy:app)
  "legal.privacy.s8.p2": "Nel browser restano la bozza della ricerca e pochi dati tecnici, solo nella scheda aperta e finché non la chiudi, e i file dell’app, per aprirla anche senza connessione. Non usiamo strumenti di analisi né di profilazione, né cookie di terze parti, font o contenuti esterni.", // TODO(copy:app)
  "legal.privacy.s8.p3": "{serviceName} passa per la rete di Cloudflare, il nostro fornitore di hosting: se una connessione non riesce, il tuo browser può inviargli una segnalazione tecnica dell’errore. Non è un cookie, non contiene dati del tuo account e non richiede il tuo consenso.", // TODO(copy:app)
  "legal.privacy.s5.title": "Conservazione", // TODO(copy:app)
  "legal.privacy.s5.p1": "[da completare: tempi di conservazione]", // TODO(copy:app)
  "legal.privacy.s10.title": "Richieste di adesione delle strutture", // TODO(copy:app)
  "legal.privacy.s10.p1": "Se gestisci una struttura e ci scrivi dal modulo «Richiesta di adesione» della pagina di presentazione di {serviceName}, raccogliamo il nome, il cognome, l’email e, se lo scrivi, il messaggio. Fornirli è facoltativo, ma senza non possiamo risponderti.", // TODO(copy:app)
  "legal.privacy.s10.p2": "Usiamo questi dati solo per rispondere alla tua richiesta e, se vuoi proseguire, per attivare la tua struttura. La base giuridica è l’esecuzione di misure precontrattuali adottate su tua richiesta (art. 6, par. 1, lett. b del GDPR). Non li usiamo per newsletter o altre comunicazioni promozionali.", // TODO(copy:app)
  "legal.privacy.s10.p3": "La richiesta arriva per email al titolare del trattamento: non viene salvata in un elenco né in un archivio dentro {serviceName}. L’email è spedita con Resend, il nostro fornitore di posta elettronica, che tratta i dati per nostro conto. [da completare: eventuali trasferimenti fuori dall’UE]", // TODO(copy:app)
  "legal.privacy.s10.p4": "Conserviamo la richiesta e la corrispondenza che ne segue per 12 mesi dall’ultimo contatto, poi le cancelliamo. Se la struttura aderisce, ai dati del tuo account si applica il resto di questa informativa.", // TODO(copy:app)
  "legal.privacy.s10.p5": "Il modulo non usa cookie né strumenti di analisi. Per fermare gli invii automatici o ripetuti, il server tiene in memoria per un’ora l’indirizzo IP da cui arriva la richiesta, senza salvarlo insieme alla richiesta.", // TODO(copy:app)
  "legal.privacy.s6.title": "I tuoi diritti", // TODO(copy:app)
  "legal.privacy.s6.p1": "Puoi chiedere accesso, rettifica e cancellazione dei tuoi dati. Puoi eliminare l’account dall’area Account. [da completare: contatti per esercitare i diritti e reclamo al Garante]", // TODO(copy:app)
  // Profili di preferenza strutture (Trello #97/#100)
  "profile.label": "Profilo", // TODO(copy:app)
  "profile.personal": "Preferenza personale", // TODO(copy:app)
  "profile.emptyHint": "Crea un profilo per ogni gruppo con cui giochi: ognuno ha il suo ordine e le sue esclusioni.", // TODO(copy:app)
  "profile.new": "Nuovo profilo", // TODO(copy:app)
  "profile.rename": "Rinomina", // TODO(copy:app)
  "profile.delete": "Elimina", // TODO(copy:app)
  "profile.limit": "Hai raggiunto il massimo di 20 profili.", // TODO(copy:app)
  "profile.createTitle": "Nuovo profilo", // TODO(copy:app)
  "profile.nameLabel": "Nome", // TODO(copy:app)
  "profile.namePlaceholder": "Gruppo calcetto giovedì", // TODO(copy:app)
  "profile.createNote": "Il profilo parte con l'ordine e le esclusioni della preferenza personale. Poi puoi cambiarli.", // TODO(copy:app)
  "profile.createSubmit": "Crea profilo", // TODO(copy:app)
  "profile.nameTaken": "Hai già un profilo con questo nome.", // TODO(copy:app)
  "profile.created": "Profilo creato.", // TODO(copy:app)
  "profile.renameTitle": "Rinomina profilo", // TODO(copy:app)
  "profile.renameSubmit": "Salva", // TODO(copy:app)
  "profile.renamed": "Profilo rinominato.", // TODO(copy:app)
  "profile.deleteTitle": "Eliminare il profilo?", // TODO(copy:app)
  "profile.deleteBody": "«{name}» viene eliminato con il suo ordine e le sue esclusioni. La preferenza personale non cambia.", // TODO(copy:app)
  "profile.deleteConfirm": "Elimina profilo", // TODO(copy:app)
  "profile.deleted": "Profilo eliminato.", // TODO(copy:app)
  "profile.save": "Salva profilo", // TODO(copy:app)
  "profile.personalOnlyNote": "Formato, raggio, prezzo e modalità restano quelli della preferenza personale.", // TODO(copy:app)
  "profile.unsavedTitle": "Modifiche non salvate", // TODO(copy:app)
  "profile.unsavedBody": "Hai modificato «{name}» senza salvare.", // TODO(copy:app)
  "profile.unsavedBodyPersonal": "Hai modificato la preferenza personale senza salvare.", // TODO(copy:app)
  "profile.saved": "Profilo salvato.", // TODO(copy:app)
  "profile.unsavedSave": "Salva e continua", // TODO(copy:app)
  "profile.unsavedDiscard": "Continua senza salvare", // TODO(copy:app)
  "profile.gone": "Questo profilo non esiste più.", // TODO(copy:app)
  // Tab «Calendario» del giocatore (D58)
  "player.calendar.structure": "Struttura",
  "player.calendar.label": "Calendario di {structure}",
  "player.calendar.prevWeek": "Settimana precedente",
  "player.calendar.nextWeek": "Settimana successiva",
  "player.calendar.week": "{from} – {to}",
  "player.calendar.slot.open": "{time}: disponibile",
  "player.calendar.slot.unavailable": "{time}: non disponibile",
  "player.calendar.book.title": "Vuoi prenotare?",
  "player.calendar.book.body": "{structure} · {day} · {from}–{to}. Il campo è disponibile: la prenotazione è subito confermata.",
  "player.calendar.book.confirm": "Prenota",
  "player.calendar.hidden": "{structure} non ha reso pubblico il calendario.",
  "player.calendar.noStructures": "Nessuna struttura con campi di questa tipologia.",
  "player.calendar.weekEmpty": "Nessun orario prenotabile in questa settimana.",
  "player.calendar.dayEmpty": "Nessun orario prenotabile in questo giorno.",
  "player.calendar.error.notAvailable": "Quell'orario non è più disponibile.",
  "player.calendar.error.hidden": "La struttura non mostra più il calendario.",
  "player.calendar.error.noFields": "Questa struttura non ha più campi di questa tipologia.",
  "player.calendar.replace.title": "Hai già una ricerca in corso",
  "player.calendar.replace.body": "Se continui la interrompo e mando subito la nuova richiesta.",
  "player.calendar.replace.confirm": "Interrompi e invia la nuova",
  "gestore.structure.calendarPublic": "Mostra il calendario ai giocatori",
  "gestore.structure.calendarPublicInfo": "I giocatori vedono, per ogni tipologia di campo, solo gli orari che hai segnato come Disponibile e li prenotano subito, senza conferma. Tutti gli altri appaiono non disponibili, senza nomi né dettagli. Se lo nascondi possono prenotare da te solo in chat.",
  // Manutenzione per ruolo (Trello #130)
  "maintenance.player.title": "Torniamo in campo tra poco.",
  "maintenance.player.body": "Stiamo facendo manutenzione. Le tue prenotazioni restano valide e la pagina si riapre da sola appena abbiamo finito.",
  "maintenance.gestore.title": "Portale in manutenzione.",
  "maintenance.gestore.body": "Stiamo sistemando il portale. Calendario e prenotazioni restano come li hai lasciati: la pagina si riapre da sola appena abbiamo finito.",
} as const;

/** Tutte le voci di `app` sono proposte in attesa del design. */
export const appPending = Object.keys(app) as Array<keyof typeof app>;
