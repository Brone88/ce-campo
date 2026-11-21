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

  // UC01
  "home.greeting": "Ciao {name}, giochiamo?", // TODO(copy:app): nome dinamico al posto di «Luca»

  // Chat
  "chat.loadError": "Impossibile caricare la conversazione.", // TODO(copy:app)
  "chat.sendError": "Messaggio non inviato. Riprova.", // TODO(copy:app)
  "chat.thinking": "{agentName} sta scrivendo…", // TODO(copy:app)
  "dictation.recording": "Sto ascoltando… tocca di nuovo il microfono per terminare.", // TODO(copy:app)
  "dictation.transcribing": "Sto trascrivendo…", // TODO(copy:app)
  "dictation.denied": "Microfono non disponibile. Controlla i permessi del browser.", // TODO(copy:app)
  "dictation.unsupported": "La dettatura non è supportata da questo browser.", // TODO(copy:app)
  "dictation.failed": "Trascrizione non riuscita. Riprova.", // TODO(copy:app)

  "chat.newChat": "Nuova chat", // TODO(copy:app)
  "chat.newChatTitle": "Cancellare la conversazione e ricominciare?", // TODO(copy:app)
  "chat.newChatBody": "I messaggi di questa conversazione verranno eliminati.", // TODO(copy:app)
  "chat.newChatCancel": "Annulla", // TODO(copy:app)
  "chat.newChatError": "Impossibile ricominciare la chat. Riprova.", // TODO(copy:app)
  "chat.newChatConfirm": "Conferma", // TODO(copy:app)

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
  "form.maxPrice": "Prezzo massimo (€)", // TODO(copy:app)
  "form.noFields": "Nessun campo ammesso con questi filtri.", // TODO(copy:app)
  "form.invalidDate": "Scegli una data e un’ora future.", // TODO(copy:app)

  // Righe per struttura (ricerca, riepilogo, preferenze): testi che il design non scrive
  "structure.fields.one": "1 campo", // TODO(copy:app)
  "structure.fields.many": "{n} campi", // TODO(copy:app)
  "prefs.structureExcludedNote": "Una struttura esclusa non verrà contattata né prenotata, anche se è libera.", // TODO(copy:app): le preferenze sono per struttura
  "search.form.autoBooking": "Prenotazione automatica", // TODO(copy:app)
  "search.recap.start": "Avvia ricerca disponibilità", // TODO(copy:app)
  "search.recap.excludedStructuresNote": "Sono escluse le strutture che hai disattivato. I prezzi sono quelli autorizzati.", // TODO(copy:app): le preferenze sono per struttura
  // Lista delle strutture per singola ricerca (Trello #77): testi approvati dall'utente il 20/11
  "search.structures.title": "Strutture", // TODO(copy:app)
  "search.structures.excluded": "Esclusa", // TODO(copy:app)
  "search.structures.noneSelected": "Seleziona almeno una struttura per avviare la ricerca.", // TODO(copy:app)
  "search.structures.hint": "Scegli con la spunta le strutture da contattare e mettile in ordine.", // TODO(copy:app)
  "structures.moveUp": "Sposta su {name}", // TODO(copy:app)
  "structures.moveDown": "Sposta giù {name}", // TODO(copy:app)
  "structures.moved": "{name}: posizione {n} di {total}", // TODO(copy:app)
  "prefs.structureIncluded": "Inclusa", // TODO(copy:app)
  "prefs.structureExcluded": "Esclusa", // TODO(copy:app)
  "prefs.structureMeta": "{types} · {state}", // TODO(copy:app)
  "prefs.structureMetaKm": "{types} · {state} · {km} km", // TODO(copy:app)

  // Riepilogo (UC03)
  "recap.summary": "{when} · Calcetto {n} · {min} minuti · raggio {km} km", // TODO(copy:app)

  // Ricerca in corso
  "progress.meta": "{mode} · {when}", // TODO(copy:app)
  "progress.stopped": "Questa ricerca non può più generare prenotazioni.", // TODO(copy:app)
  "progress.notAvailable": "Il campo non è più disponibile.", // TODO(copy:app)
  "search.progress.noAvailability": "Nessuna disponibilità",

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
  "position.radiusLabel": "Raggio massimo",
  "position.radiusValue": "{n} km",
  "position.radiusMin": "0 km", // il frame scrive «1 km»: l'intervallo resta 0-48 (D11)
  "position.radiusMax": "48 km", // il frame scrive «100 km»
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
  "channels.whatsappCode": "Invia questo codice a {agentName} su WhatsApp: {code}", // TODO(copy:app)
  "channels.openWhatsapp": "Apri WhatsApp", // TODO(copy:app)
  "channels.unavailable": "Non disponibile", // TODO(copy:app)
  // Gestore: calendario e deleghe (UC18, UC31–UC33, UC28)
  "gestore.today": "Oggi", // TODO(copy:app): nel design «‹ Oggi ›» è un'unica stringa
  "gestore.prevLabel": "Precedente", // TODO(copy:app)
  "gestore.nextLabel": "Successivo", // TODO(copy:app)
  "gestore.noFields": "Nessun campo configurato per questa struttura.", // TODO(copy:app)
  "gestore.slotLine": "{when} · {state}", // TODO(copy:app)
  "gestore.excluded.delegated": "Già affidato · escluso", // TODO(copy:app)
  "gestore.excluded.closed": "Chiuso · escluso", // TODO(copy:app)
  "gestore.excluded.past": "Passato · escluso", // TODO(copy:app)
  "gestore.excluded.other": "Escluso", // TODO(copy:app)
  "gestore.slots": "{n} slot", // TODO(copy:app)
  "gestore.delegation.active": "Deleghe attive", // TODO(copy:app)
  "gestore.delegation.single": "Delega singola", // TODO(copy:app)
  "gestore.delegation.multiple": "Delega multipla", // TODO(copy:app)
  "gestore.delegation.recurring": "Delega ricorrente", // TODO(copy:app)
  "gestore.delegation.failed": "Nessuno slot può essere affidato.", // TODO(copy:app)
  "gestore.external.title": "Registra occupazione esterna", // TODO(copy:app): titolo del dialog = testo del comando
  "delegation.from": "Dal", // TODO(copy:app)
  "delegation.to": "Al", // TODO(copy:app)
  "delegation.addException": "Aggiungi eccezione", // TODO(copy:app)
  "delegation.removeException": "Rimuovi", // TODO(copy:app)
  "delegation.excludeDate": "Escludi {when}", // TODO(copy:app)
  "delegation.perimeter": "{n} giorni · slot da 90 minuti", // TODO(copy:app)

  // Gestore: chat e servizio
  "gestore.daysLeft": "{n} giorni rimanenti", // TODO(copy:app)
  "gestore.trial.eyebrow": "{state} · {agentName}", // TODO(copy:app)
  "gestore.trial.daysLeft": "{n} giorni rimanenti · esempio", // TODO(copy:app)
  "gestore.trial.progress": "Tempo di prova trascorso", // TODO(copy:app)
  "gestore.checks.failed": "Risposta non registrata. Riprova.", // TODO(copy:app)
  "gestore.checks.whichField": "Quale campo è libero?", // TODO(copy:app)
  "gestore.checks.confirmField": "Conferma", // TODO(copy:app)
  "gestore.checks.fieldTaken": "Quel campo non è più disponibile.", // TODO(copy:app)
  "gestore.checks.stale": "La verifica è già stata chiusa.", // TODO(copy:app)

  // Gestore: prenotazione ed evento
  "gestore.booking.phoneAuthorized": "{phone} · dati autorizzati", // TODO(copy:app)
  "gestore.booking.assignedAt": "Assegnazione registrata alle {time}", // TODO(copy:app)
  "gestore.booking.notFound": "Prenotazione non trovata.", // TODO(copy:app)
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
  "gestore.booking.cancelledAfterReport": "Annullata dopo la tua segnalazione: {reason}", // TODO(copy:app)
  "gestore.booking.cancelledReplaced": "Sostituita con un'altra struttura", // TODO(copy:app)
  "gestore.booking.cancelledByPlayer": "Annullata dal giocatore", // TODO(copy:app)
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
  "player.notes.title": "Comunicazioni dalla struttura", // TODO(copy:app)

  // Gestore: struttura e campi
  "gestore.structure.noGeocode": "Senza geocodifica la struttura non entra nei filtri per distanza.", // TODO(copy:app)
  "gestore.structure.saved": "Dati salvati.", // TODO(copy:app)
  "gestore.structure.nameTaken": "Esiste già una struttura con questo nome.", // TODO(copy:app)
  "gestore.fields.versus": "{n} vs {n}",
  "gestore.fields.versusLong": "{n} contro {n}", // TODO(copy:app)
  "gestore.fields.meta": "Calcio a {n} · {env} · {surface}", // TODO(copy:app)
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
  "gestore.notifiche.title": "Notifiche", // TODO(copy:app)
  "gestore.notifiche.lede": "Verifiche e prenotazioni della tua struttura.", // TODO(copy:app)
  "gestore.calendar.title": "Calendario", // TODO(copy:app)
  "gestore.calendar.torna-alle-notifiche": "Torna alle notifiche", // TODO(copy:app)
  "gestore.calendar.verifica-disponibilita": "Verifica disponibilità", // TODO(copy:app)
  "gestore.calendar.il-campo-e-libero": "Il campo è libero? Il sì non lo riserva.", // TODO(copy:app)
  "gestore.calendar.prenotazione-confermata": "Prenotazione confermata · {name}", // TODO(copy:app)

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
  "legal.terms.s2.p2": "Sugli slot delegati non accetta prenotazioni senza aver prima aggiornato il calendario.", // TODO(copy:app)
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
  "legal.privacy.s2.p1": "Nome, email e telefono; la verifica dell’identità; la posizione, solo con il tuo consenso; i messaggi scambiati con {agentName}.", // TODO(copy:app)
  "legal.privacy.s3.title": "Finalità", // TODO(copy:app)
  "legal.privacy.s3.p1": "Gestire le prenotazioni e le verifiche. [da completare: basi giuridiche]", // TODO(copy:app)
  "legal.privacy.s3.p2": "Il tuo nome e il tuo telefono arrivano alla struttura solo dopo l’assegnazione.", // TODO(copy:app)
  "legal.privacy.s4.title": "Cosa non conserviamo nei report", // TODO(copy:app)
  "legal.privacy.s4.p1": "Non conserviamo l’audio delle dettature, né il testo grezzo dei messaggi nei report di consumo: restano solo identificativi tecnici, quantità ed esiti. [da verificare: chiamate vocali con le strutture]", // TODO(copy:app)
  "legal.privacy.s7.title": "Destinatari dei dati", // TODO(copy:app)
  "legal.privacy.s7.p1": "[da completare: destinatari e responsabili del trattamento (fornitori di IA, telefonia, WhatsApp, Telegram) ed eventuali trasferimenti fuori dall’UE]", // TODO(copy:app)
  "legal.privacy.s5.title": "Conservazione", // TODO(copy:app)
  "legal.privacy.s5.p1": "[da completare: tempi di conservazione]", // TODO(copy:app)
  "legal.privacy.s6.title": "I tuoi diritti", // TODO(copy:app)
  "legal.privacy.s6.p1": "Puoi chiedere accesso, rettifica e cancellazione dei tuoi dati. Puoi eliminare l’account dall’area Account. [da completare: contatti per esercitare i diritti e reclamo al Garante]", // TODO(copy:app)
} as const;

/** Tutte le voci di `app` sono proposte in attesa del design. */
export const appPending = Object.keys(app) as Array<keyof typeof app>;
