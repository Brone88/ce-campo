/**
 * Testi dell'area amministrativa (docs/06-admin.md, docs/07 §7; riferimento: mockup-site app.js).
 * Le righe riscritte rispetto al mockup seguono docs/06. Le voci marcate TODO(copy:adm) non sono
 * nel mockup (stati vuoti, errori, checklist di attivazione, report) e vanno riviste.
 */
export const adminCopy = {
  // Struttura dell'area
  "adm.area": "{serviceName} ADMIN",
  "adm.nav.structures": "Strutture",
  "adm.nav.players": "Giocatori",
  "adm.nav.report": "Report consumi",
  "adm.nav.logout": "Esci",
  "adm.nav.label": "Navigazione amministrazione",
  "adm.loading": "Caricamento…",
  "adm.loadError": "Impossibile caricare i dati.",
  "adm.retry": "Riprova",
  "adm.forbidden": "Area riservata.",
  "adm.forbiddenBody": "Questo account non ha accesso all'amministrazione.",
  "adm.toLogin": "Vai all'accesso",
  "adm.cancel": "Annulla",
  "adm.edit": "Modifica",
  "adm.open": "Apri ↗",
  "adm.none": "—",
  "adm.prev": "← Indietro",
  "adm.next": "Continua →",
  "adm.pagePrev": "Pagina precedente",
  "adm.pageNext": "Pagina successiva",

  // Accesso (4.1)
  "adm.login.eyebrow": "AREA RISERVATA",
  "adm.login.title": "Accesso amministratore",
  "adm.login.lede": "Un accesso separato dall'account utente.",
  "adm.login.email": "Email",
  "adm.login.emailPlaceholder": "admin@example.com",
  "adm.login.password": "Password",
  "adm.login.continue": "Continua",
  "adm.login.mfaTitle": "Secondo fattore",
  "adm.login.code": "Codice",
  "adm.login.codeHint": "6 cifre",
  "adm.login.submit": "Accedi alla UI Admin",
  "adm.login.small": "Non è prevista registrazione pubblica degli amministratori.",
  "adm.login.notConfigured": "L'amministrazione non è configurata. L'accesso è rifiutato finché non sono impostate le credenziali e il secondo fattore.", // TODO(copy:adm)
  "adm.login.errInvalid": "Email o password non corrette.", // TODO(copy:adm)
  "adm.login.errCode": "Codice errato.", // TODO(copy:adm)
  "adm.login.errExpired": "Sessione di accesso scaduta. Ricomincia.", // TODO(copy:adm)
  "adm.login.errLocked": "Troppi tentativi. Riprova più tardi.", // TODO(copy:adm)
  "adm.login.errGeneric": "Accesso non riuscito.", // TODO(copy:adm)

  // Elenco (4.2)
  "adm.list.eyebrow": "AMMINISTRAZIONE {serviceName}",
  "adm.list.title": "Le strutture, ben organizzate.",
  "adm.list.lede": "Anagrafiche e regole operative a disposizione del tuo agente.",
  "adm.list.new": "+ Nuova struttura",
  "adm.list.statTotal": "Strutture censite",
  "adm.list.statTotalUnit": "in totale",
  "adm.list.footActive": "{n} attive",
  "adm.list.footActiveOne": "{n} attiva",
  "adm.list.footSuspended": "{n} sospese",
  "adm.list.footSuspendedOne": "{n} sospesa",
  "adm.list.footDraft": "{n} bozze",
  "adm.list.footDraftOne": "{n} bozza",
  "adm.list.statFields": "Campi configurati",
  "adm.list.statFieldsUnit": "campi",
  "adm.list.statFieldsFoot": "Calcio a {types}",
  "adm.list.statTodo": "Da completare",
  "adm.list.statTodoUnit": "struttura",
  "adm.list.statTodoUnitPlural": "strutture",
  "adm.list.statTodoNone": "Niente da completare", // TODO(copy:adm)
  "adm.list.search": "Cerca per nome, comune o indirizzo…",
  "adm.list.searchLabel": "Cerca struttura",
  "adm.list.filterLabel": "Filtra per stato",
  "adm.list.allStates": "Tutti gli stati",
  "adm.list.colName": "Struttura",
  "adm.list.colPlace": "Comune / indirizzo",
  "adm.list.colFields": "Campi",
  "adm.list.colTypes": "Tipologie",
  "adm.list.colState": "Stato",
  "adm.list.colActions": "Azioni",
  "adm.list.empty": "Nessuna struttura corrisponde ai filtri.",
  "adm.list.noteTitle": "Una struttura attiva non significa un campo libero",
  "adm.list.noteBody": "L'agente verifica la disponibilità. Le anagrafiche definiscono offerta e regole di contatto, non l'inventario delle strutture.",

  // Stati
  "adm.status.active": "Attiva",
  "adm.status.suspended": "Sospesa",
  "adm.status.draft": "Bozza",
  "adm.status.archived": "Archiviata",
  "adm.service.setup": "Configurazione", // TODO(copy:adm)
  "adm.service.trial": "Prova", // TODO(copy:adm)
  "adm.service.ending": "In scadenza", // TODO(copy:adm)
  "adm.service.active": "Attivo", // TODO(copy:adm)
  "adm.service.expired": "Scaduto", // TODO(copy:adm)

  // Scheda (4.3)
  "adm.detail.eyebrow": "STRUTTURA / {city}",
  "adm.detail.notFound": "Struttura non trovata.", // TODO(copy:adm)
  "adm.tab.label": "Sezioni della struttura", // TODO(copy:adm)
  "adm.tab.panoramica": "Panoramica",
  "adm.tab.anagrafica": "Anagrafica",
  "adm.tab.campi": "Campi",
  "adm.tab.contatti": "Contatti",
  "adm.tab.reperibilita": "Reperibilità",
  "adm.tab.disdette": "Disdette",
  "adm.tab.disponibilita": "Disponibilità",

  // Panoramica
  "adm.ov.title": "Configurazione operativa",
  "adm.ov.fields": "Campi attivi",
  "adm.ov.contact": "Contatto prioritario",
  "adm.ov.contactPhone": "Telefonata",
  "adm.ov.nextWindow": "Prossima fascia utile",
  "adm.ov.cancel": "Preavviso disdetta gratuita",
  "adm.ov.cancelValue": "{n} ore",
  "adm.ov.geo": "Posizione geografica",
  "adm.ov.geoOk": "Verificata",
  "adm.ov.geoKo": "Non verificata",
  "adm.ov.manager": "Gestore",
  "adm.ov.noManager": "Nessun gestore assegnato",
  "adm.ov.service": "Stato del servizio",
  "adm.ov.readyTitle": "Pronta per le nuove richieste",
  "adm.ov.readyBody": "Campi, prezzi, recapiti, autorizzazioni e preavviso sono configurati. Le prenotazioni esistenti mantengono le condizioni originali.",
  "adm.ov.missingTitle": "Configurazione incompleta", // TODO(copy:adm)
  "adm.ov.statusTitle": "Stato della struttura",
  "adm.ov.statusBody": "Sospendere esclude la struttura dalle nuove ricerche. Lo storico e le prenotazioni già confermate restano gestibili.",
  "adm.ov.suspend": "Sospendi",
  "adm.ov.reactivate": "Riattiva",
  "adm.ov.archive": "Archivia",
  "adm.ov.activate": "Attiva struttura",
  "adm.ov.delete": "Elimina struttura e gestore", // TODO(copy:adm)
  "adm.ov.confirmDelete": "Eliminare struttura e gestore?", // TODO(copy:adm)
  "adm.ov.deleteBody": "Verranno eliminati la struttura, i suoi campi, il gestore e tutto lo storico collegato, comprese le prenotazioni passate. L'operazione non si può annullare.", // TODO(copy:adm)
  "adm.ov.deleteBlocked": "Impossibile eliminare: ci sono {n} prenotazioni future attive. Annullale o attendi che siano concluse.", // TODO(copy:adm)
  "adm.ov.assign": "Assegna gestore",
  "adm.ov.assignLabel": "ID utente del gestore", // TODO(copy:adm)
  "adm.ov.remove": "Rimuovi gestore", // TODO(copy:adm)
  "adm.ov.invite": "Invita gestore",
  "adm.ov.inviteEmail": "Email del gestore", // TODO(copy:adm)
  "adm.ov.inviteSend": "Invia invito", // TODO(copy:adm)
  "adm.ov.inviteSent": "Invito creato.", // TODO(copy:adm)
  "adm.ov.inviteLink": "Collegamento di registrazione", // TODO(copy:adm)
  "adm.ov.sub.title": "Abbonamento", // TODO(copy:adm)
  "adm.ov.sub.status": "Stato", // TODO(copy:adm)
  "adm.ov.sub.status.active": "Attivo", // TODO(copy:adm)
  "adm.ov.sub.status.trialing": "Attivo", // TODO(copy:adm)
  "adm.ov.sub.status.past_due": "Pagamento non riuscito", // TODO(copy:adm)
  "adm.ov.sub.status.canceled": "Terminato", // TODO(copy:adm)
  "adm.ov.sub.status.unpaid": "Terminato", // TODO(copy:adm)
  "adm.ov.sub.status.incomplete": "In attesa del pagamento", // TODO(copy:adm)
  "adm.ov.sub.status.incomplete_expired": "Non completato", // TODO(copy:adm)
  "adm.ov.sub.status.paused": "In pausa", // TODO(copy:adm)
  "adm.ov.sub.trialEnd": "Fine prova", // TODO(copy:adm)
  "adm.ov.sub.renewal": "Prossimo rinnovo", // TODO(copy:adm)
  "adm.ov.sub.price": "Prezzo", // TODO(copy:adm)
  "adm.ov.sub.cancel": "Disdetta", // TODO(copy:adm)
  "adm.ov.sub.cancelOn": "Termina il {date}", // TODO(copy:adm)
  "adm.ov.sub.cancelNo": "No", // TODO(copy:adm)
  "adm.ov.sub.payment": "Ultimo pagamento", // TODO(copy:adm)
  "adm.ov.sub.paymentOk": "Riuscito", // TODO(copy:adm)
  "adm.ov.sub.paymentKo": "Non riuscito", // TODO(copy:adm)
  "adm.ov.sub.customer": "Cliente Stripe", // TODO(copy:adm)
  "adm.ov.sub.empty": "Nessun abbonamento.", // TODO(copy:adm)
  "adm.ov.serviceLabel": "Stato del servizio del gestore", // TODO(copy:adm)
  "adm.ov.confirmSuspend": "Sospendere la struttura?",
  "adm.ov.confirmReactivate": "Riattivare la struttura?",
  "adm.ov.confirmArchive": "Archiviare la struttura?",
  "adm.ov.confirmBody": "Le prenotazioni storiche e gli impegni già confermati restano consultabili.",
  "adm.ov.confirmAction": "Conferma stato {name}",
  "adm.ov.stateUpdated": "Stato aggiornato",

  // Checklist di attivazione (5.3)
  "adm.check.address": "Nome e indirizzo completi (via, comune, CAP)", // TODO(copy:adm)
  "adm.check.coordinates": "Coordinate mancanti: nessuna distanza viene calcolata.", // TODO(copy:adm)
  "adm.check.fields": "Almeno un campo attivo con tipologia, ambiente e prezzo", // TODO(copy:adm)
  "adm.check.phone": "Telefono del gestore verificato", // TODO(copy:adm)
  "adm.check.preferred_channel": "Canale di contatto verificato", // TODO(copy:adm)
  "adm.check.call_windows": "Almeno una fascia di chiamata per il telefono", // TODO(copy:adm)
  "adm.check.cancellation_window": "Preavviso di disdetta gratuita impostato", // TODO(copy:adm)
  "adm.check.blocking": "Da completare prima dell'attivazione", // TODO(copy:adm)
  "adm.check.warnings": "Avvisi", // TODO(copy:adm)
  "adm.check.ok": "Controlli completati",

  // Anagrafica
  "adm.reg.title": "Dati della struttura",
  "adm.reg.name": "Nome",
  "adm.reg.street": "Indirizzo",
  "adm.reg.number": "Civico",
  "adm.reg.zip": "CAP",
  "adm.reg.country": "Paese",
  "adm.reg.tz": "Fuso orario",
  "adm.reg.notes": "Note operative interne",
  "adm.reg.notesHint": "Le note interne non vengono mostrate nell'area utente.",
  "adm.reg.save": "Salva modifiche",
  "adm.reg.saved": "Modifiche salvate.", // TODO(copy:adm)
  "adm.reg.conflict": "La struttura è stata modificata da qualcun altro. Ricarica la scheda.", // TODO(copy:adm)
  "adm.reg.nameTaken": "Esiste già una struttura con questo nome.", // TODO(copy:adm)
  "adm.reg.invalid": "Controlla i dati inseriti.", // TODO(copy:adm)

  // Campi
  "adm.fld.title": "I campi della struttura",
  "adm.fld.add": "+ Aggiungi campo",
  "adm.fld.colName": "Nome",
  "adm.fld.colType": "Tipologia",
  "adm.fld.colEnv": "Ambiente",
  "adm.fld.colPrice": "Prezzo / 90 min",
  "adm.fld.colState": "Stato",
  "adm.fld.type": "Calcio a {n}",
  "adm.fld.indoor": "Indoor",
  "adm.fld.outdoor": "Outdoor",
  "adm.fld.indoorSub": "Al coperto",
  "adm.fld.outdoorSub": "All'aperto",
  "adm.fld.env": "Ambiente del campo",
  "adm.fld.note": "Ambiente e prezzo appartengono al singolo campo. Le richieste inviate conservano i propri dati.",
  "adm.fld.addTitle": "Aggiungi campo",
  "adm.fld.editTitle": "Modifica {name}",
  "adm.fld.name": "Nome",
  "adm.fld.typeLabel": "Tipologia",
  "adm.fld.price": "Prezzo per 90 minuti (€)",
  "adm.fld.state": "Stato",
  "adm.fld.stActive": "Attivo",
  "adm.fld.stUnavailable": "Temporaneamente non utilizzabile",
  "adm.fld.stDisabled": "Disattivato",
  "adm.fld.saveField": "Salva campo",
  "adm.fld.saved": "Campo salvato.",
  "adm.fld.taken": "Esiste già un campo con questo nome.", // TODO(copy:adm)
  "adm.fld.empty": "Nessun campo configurato.", // TODO(copy:adm)
  "adm.fld.preferred": "Campo preferito per il calcio a {n}", // TODO(copy:adm)
  "adm.fld.preferredHint": "I giocatori vedono la foto di questo campo per il calcio a {n}. Uno solo per tipologia: sostituisce il precedente.", // TODO(copy:adm)
  "adm.fld.preferredBadge": "Preferito", // TODO(copy:adm)

  // Contatti (6.3)
  "adm.ct.title": "Canali di contatto",
  "adm.ct.whatsapp": "WhatsApp",
  "adm.ct.telegram": "Telegram",
  "adm.ct.email": "Email",
  "adm.ct.phone": "Telefono",
  "adm.ct.enabled": "Abilitato",
  "adm.ct.verified": "Verificato",
  "adm.ct.toVerify": "Da verificare",
  "adm.ct.main": "Canale principale",
  "adm.ct.fallback": "Fallback · verificato",
  "adm.ct.fallbackToVerify": "Fallback · da verificare", // TODO(copy:adm)
  "adm.ct.link": "Collega e verifica",
  "adm.ct.relink": "Verifica di nuovo",
  "adm.ct.makeMain": "Usa come principale",
  "adm.ct.note": "Un canale deve essere autorizzato, verificato e supportato per essere utilizzato. Il telefono viene chiamato solo se una verifica resta senza risposta, nelle fasce consentite.",
  "adm.ct.noManager": "Nessun gestore assegnato: i canali si collegano dopo l'invito.", // TODO(copy:adm)
  "adm.ct.dryRun": "Contatti simulati: l'admin non invia messaggi reali.", // TODO(copy:adm)
  "adm.ct.linkStarted": "Collegamento avviato: la verifica la completa il gestore.", // TODO(copy:adm)
  "adm.ct.code": "Codice", // TODO(copy:adm)
  "adm.ct.mainSaved": "Canale principale aggiornato.", // TODO(copy:adm)
  "adm.ct.none": "Non collegato", // TODO(copy:adm)

  // Reperibilità (6.4)
  "adm.cw.title": "Orari di contatto",
  "adm.cw.badge": "EUROPE/ROME",
  "adm.cw.start": "Inizio fascia {name}",
  "adm.cw.end": "Fine fascia {name}",
  "adm.cw.addRange": "+ Fascia",
  "adm.cw.removeRange": "Rimuovi fascia", // TODO(copy:adm)
  "adm.cw.copyMonday": "Copia lunedì sui feriali",
  "adm.cw.addException": "+ Eccezione per data",
  "adm.cw.exTitle": "Eccezione di reperibilità",
  "adm.cw.exDate": "Data",
  "adm.cw.exType": "Tipo",
  "adm.cw.exClosed": "Chiusura straordinaria",
  "adm.cw.exOpen": "Apertura straordinaria", // TODO(copy:adm)
  "adm.cw.exNote": "Nota interna",
  "adm.cw.exSave": "Salva eccezione",
  "adm.cw.removeException": "Rimuovi eccezione", // TODO(copy:adm)
  "adm.cw.save": "Salva orari",
  "adm.cw.saved": "Orari salvati.", // TODO(copy:adm)
  "adm.cw.note": "Sono orari di contatto, non orari di apertura o disponibilità di gioco. Un giorno disabilitato non consente contatti.",
  "adm.cw.noteFallback": "Queste fasce riguardano solo le chiamate di fallback al gestore. Gli aggiornamenti sul canale principale continuano ad arrivare.",
  "adm.cw.errDays": "Scegli almeno un giorno.",
  "adm.cw.errHours": "Controlla gli orari: la fine deve seguire l'inizio e le fasce non devono sovrapporsi.",
  "adm.cw.channel": "Canale da configurare",
  "adm.cw.channelPhone": "Telefonata",
  "adm.day.1": "lunedì",
  "adm.day.2": "martedì",
  "adm.day.3": "mercoledì",
  "adm.day.4": "giovedì",
  "adm.day.5": "venerdì",
  "adm.day.6": "sabato",
  "adm.day.7": "domenica",
  "adm.dayShort.1": "Lun",
  "adm.dayShort.2": "Mar",
  "adm.dayShort.3": "Mer",
  "adm.dayShort.4": "Gio",
  "adm.dayShort.5": "Ven",
  "adm.dayShort.6": "Sab",
  "adm.dayShort.7": "Dom",

  // Disdette
  "adm.cn.title": "Preavviso per disdetta gratuita",
  "adm.cn.lede": "Una sola condizione per tutti i campi della struttura.",
  "adm.cn.hours": "Preavviso minimo (ore)",
  "adm.cn.example": "Con {n} ore di preavviso, una partita sabato alle 21:00 può essere disdetta gratuitamente fino a {until}, incluso.",
  "adm.cn.until": "{name} alle {when}",
  "adm.cn.save": "Salva preavviso",
  "adm.cn.saved": "Preavviso salvato.", // TODO(copy:adm)
  "adm.cn.note": "Le condizioni già associate a una prenotazione restano invariate. Le politiche dei crediti sono gestite centralmente.",

  // Disponibilità (8)
  "adm.av.eyebrow": "CALENDARIO INTERNO",
  "adm.av.title": "Quello che sappiamo dei campi.",
  "adm.av.lede": "Disponibilità rilevate, non inventario sincronizzato con le strutture.",
  "adm.av.date": "Data disponibilità",
  "adm.av.empty": "Nessuna osservazione per questa data. Disponibilità sconosciuta.",
  "adm.av.fieldLabel": "{name} · a {n}",
  "adm.av.grid": "Disponibilità rilevate per campo e finestra", // TODO(copy:adm)
  "adm.av.latest": "Ultime osservazioni",
  "adm.av.colResource": "Risorsa",
  "adm.av.colSource": "Fonte",
  "adm.av.colLast": "Ultima verifica",
  "adm.av.colData": "Dato ricevuto",
  "adm.av.colSlot": "Finestra", // TODO(copy:adm)
  "adm.av.colVersion": "Versione", // TODO(copy:adm)
  "adm.av.colBooking": "Prenotazione", // TODO(copy:adm)
  "adm.av.detail": "Dettaglio delle finestre", // TODO(copy:adm)
  "adm.av.noteTitle": "Un orario sconosciuto resta sconosciuto",
  "adm.av.noteBody": "Anche un orario segnalato libero può essere assegnato nel frattempo dalla struttura.",
  "adm.av.small": "Vista in sola consultazione. Nessuna azione per dichiarare arbitrariamente libero un campo.",
  "adm.av.UNKNOWN": "Sconosciuto",
  "adm.av.CHECKING": "Verifica in corso",
  "adm.av.VERIFIED_FREE": "Disponibile",
  "adm.av.EXTERNAL_BUSY": "Occupato rilevato",
  "adm.av.MOVE_PENDING": "Spostamento in attesa", // TODO(copy:adm)
  "adm.av.CLOSED": "Chiuso",
  "adm.av.BOOKED": "Prenotato {serviceName}",
  "adm.av.CONFLICT_REPORTED": "Problema segnalato",
  "adm.av.sourceBooking": "Prenotazione", // TODO(copy:adm)
  "adm.av.sourceExternal": "Evento esterno", // TODO(copy:adm)

  // Wizard (4.4)
  "adm.wz.eyebrow": "NUOVA STRUTTURA",
  "adm.wz.title": "Una nuova possibilità di gioco.",
  "adm.wz.lede": "Configura la struttura in cinque passaggi.",
  "adm.wz.stepsLabel": "Passaggi della configurazione", // TODO(copy:adm)
  "adm.wz.step1": "Anagrafica",
  "adm.wz.step2": "Campi",
  "adm.wz.step3": "Reperibilità",
  "adm.wz.step4": "Disdette",
  "adm.wz.step5": "Riepilogo",
  "adm.wz.stepOf": "{n} / 5",
  "adm.wz.name": "Nome struttura",
  "adm.wz.address": "Indirizzo",
  "adm.wz.civico": "Civico",
  "adm.wz.zip": "CAP",
  "adm.wz.firstField": "Nome primo campo",
  "adm.wz.nextField": "Nome del campo", // TODO(copy:adm)
  "adm.wz.defaultField": "Campo {n}",
  "adm.wz.addField": "+ Aggiungi un altro campo", // TODO(copy:adm)
  "adm.wz.removeField": "Rimuovi campo", // TODO(copy:adm)
  "adm.wz.windowIntro": "Fascia feriale del canale prioritario. Potrai aggiungere altre fasce ed eccezioni nella scheda.",
  "adm.wz.from": "Dalle",
  "adm.wz.to": "Alle",
  "adm.wz.windowNote": "Sabato e domenica: non contattare. Fuso Europe/Rome.",
  "adm.wz.cancelHours": "Preavviso minimo per disdetta gratuita (ore)",
  "adm.wz.cancelNote": "Applicato a tutti i campi. Nessuna penale economica viene configurata nella scheda.",
  "adm.wz.sumConfig": "Configurazione",
  "adm.wz.sumValue": "Valore",
  "adm.wz.sumStructure": "Struttura",
  "adm.wz.sumAddress": "Indirizzo",
  "adm.wz.sumCity": "Comune",
  "adm.wz.sumZip": "CAP",
  "adm.wz.sumField": "Campo",
  "adm.wz.sumType": "Tipologia",
  "adm.wz.sumEnv": "Ambiente",
  "adm.wz.sumPrice": "Prezzo 90 min (€)",
  "adm.wz.sumFrom": "Dalle",
  "adm.wz.sumTo": "Alle",
  "adm.wz.sumNotice": "Preavviso (ore)",
  "adm.wz.leaveTitle": "Uscire senza salvare?",
  "adm.wz.leaveBody": "I dati inseriti per questa struttura andranno persi. Puoi restare nel wizard per completare la registrazione.",
  "adm.wz.leaveStay": "Continua la registrazione",
  "adm.wz.leaveGo": "Esci senza salvare",
  "adm.wz.inviteEyebrow": "INVITO GESTORE",
  "adm.wz.inviteTitle": "Invito preparato",
  "adm.wz.inviteFor": "{name} · {email}",
  "adm.wz.inviteBody": "Abbiamo inviato il link di registrazione a questo indirizzo.",
  "adm.wz.inviteBack": "Torna alle strutture",
  "adm.wz.activationNote": "La struttura si attiva quando il gestore verifica il telefono.",
  "adm.wz.activateBlocked": "Requisiti di attivazione mancanti.", // TODO(copy:adm)
  "adm.wz.saveError": "Salvataggio non riuscito.", // TODO(copy:adm)
  "adm.wz.required": "Campo obbligatorio.", // TODO(copy:adm)

  // Report (07 §7)
  "adm.rp.eyebrow": "REPORT CONSUMI", // TODO(copy:adm)
  "adm.rp.title": "Le sessioni {conAgent}.", // TODO(copy:adm)
  "adm.rp.lede": "Ogni riga è una sessione, con stato e prezzo presunto. Aprila per vedere messaggi e minuti.", // TODO(copy:adm)
  "adm.rp.filters": "Filtri del report", // TODO(copy:adm)
  "adm.rp.period": "Periodo",
  "adm.rp.today": "Oggi",
  "adm.rp.days7": "7 giorni",
  "adm.rp.days30": "30 giorni",
  "adm.rp.range": "Intervallo",
  "adm.rp.from": "Dal",
  "adm.rp.to": "Al",
  "adm.rp.channel": "Canale",
  "adm.rp.allChannels": "Tutti i canali",
  "adm.rp.vPrice": "Listino",
  "adm.rp.qProvider": "Provider",
  "adm.rp.pVersion": "Versione",
  "adm.rp.pValidFrom": "Valida dal",
  "adm.rp.pMetric": "Metrica",
  "adm.rp.pUnit": "Unità",
  "adm.rp.pUnitPrice": "Prezzo unitario",
  "adm.rp.pMarkup": "Moltiplicatore predefinito",
  "adm.rp.pCredits": "Crediti per euro",
  "adm.rp.pTrial": "Plafond di prova",
  "adm.rp.ch.pwa": "App",
  "adm.rp.ch.whatsapp": "WhatsApp",
  "adm.rp.ch.telegram": "Telegram",
  // Sessioni del report (Trello #72, fase E)
  "adm.rp.ses.tabsLabel": "Pertinenza delle sessioni", // TODO(copy:adm)
  "adm.rp.ses.tabRelevant": "Sessioni pertinenti", // TODO(copy:adm)
  "adm.rp.ses.tabOfftopic": "Sessioni non pertinenti", // TODO(copy:adm)
  "adm.rp.ses.priceLink": "Listino prezzi", // TODO(copy:adm)
  "adm.rp.ses.state": "Stato", // TODO(copy:adm)
  "adm.rp.ses.allStates": "Tutti gli stati", // TODO(copy:adm)
  "adm.rp.ses.state.blocked": "Bloccata", // TODO(copy:adm)
  "adm.rp.ses.state.active": "In corso", // TODO(copy:adm)
  "adm.rp.ses.state.closed": "Chiusa", // TODO(copy:adm)
  "adm.rp.ses.role.player": "Giocatore", // TODO(copy:adm)
  "adm.rp.ses.role.gestore": "Gestore", // TODO(copy:adm)
  "adm.rp.ses.ch.voice": "Telefono", // TODO(copy:adm)
  "adm.rp.ses.count": "{n} sessioni", // TODO(copy:adm)
  "adm.rp.ses.countOne": "1 sessione", // TODO(copy:adm)
  "adm.rp.ses.total": "prezzo presunto totale {amount}", // TODO(copy:adm)
  "adm.rp.ses.updated": "Costi aggiornati il {date}", // TODO(copy:adm)
  "adm.rp.ses.price": "Prezzo presunto", // TODO(copy:adm)
  "adm.rp.ses.partial": "Parziale", // TODO(copy:adm)
  "adm.rp.ses.partialHint": "Alcuni costi non sono ancora disponibili: il prezzo può salire.", // TODO(copy:adm)
  "adm.rp.ses.pending": "In valutazione", // TODO(copy:adm)
  "adm.rp.ses.msgIn": "Messaggi ricevuti", // TODO(copy:adm)
  "adm.rp.ses.msgOut": "Messaggi inviati", // TODO(copy:adm)
  "adm.rp.ses.minutes": "Minuti di conversazione", // TODO(copy:adm)
  "adm.rp.ses.noValue": "—", // TODO(copy:adm)
  "adm.rp.ses.details": "Dettagli", // TODO(copy:adm)
  "adm.rp.ses.more": "Mostra altre sessioni", // TODO(copy:adm)
  "adm.rp.ses.emptyRelevant": "Nessuna sessione pertinente nel periodo scelto.", // TODO(copy:adm)
  "adm.rp.ses.emptyOfftopic": "Nessuna sessione non pertinente nel periodo scelto.", // TODO(copy:adm)
  "adm.rp.ses.dlg.eyebrow": "SESSIONE DEL {date}", // TODO(copy:adm)
  "adm.rp.ses.dlg.title.blocked": "Perché questa sessione è bloccata", // TODO(copy:adm)
  "adm.rp.ses.dlg.title.active": "Perché questa sessione è in corso", // TODO(copy:adm)
  "adm.rp.ses.dlg.title.closed": "Perché questa sessione è chiusa", // TODO(copy:adm)
  "adm.rp.ses.dlg.foot": "Spiegazione generata automaticamente. Il testo dei messaggi non è mostrato.", // TODO(copy:adm)
  "adm.rp.ses.dlg.fallbackFoot": "Spiegazione ricavata dai dati della sessione. Il testo dei messaggi non è mostrato.", // TODO(copy:adm)
  "adm.rp.ses.dlg.loading": "Recupero la spiegazione…", // TODO(copy:adm)
  "adm.rp.ses.dlg.error": "Non riesco a recuperare la spiegazione.", // TODO(copy:adm)
  "adm.rp.ses.dlg.close": "Chiudi", // TODO(copy:adm)
  "adm.rp.ses.fb.rate_limit_hour": "L'utente ha superato il limite orario di messaggi: {agentNameMid} ha smesso di rispondere.", // TODO(copy:adm)
  "adm.rp.ses.fb.rate_limit_day": "L'utente ha superato il limite giornaliero di messaggi: {agentNameMid} ha smesso di rispondere.", // TODO(copy:adm)
  "adm.rp.ses.fb.agent_error": "{agentName} non è riuscit{agentO} a rispondere per un errore tecnico.", // TODO(copy:adm)
  "adm.rp.ses.fb.voice_start_failed": "La chiamata è stata chiusa perché l'assistente vocale non è partito.", // TODO(copy:adm)
  "adm.rp.ses.fb.voice_max_duration": "La chiamata ha raggiunto la durata massima ed è stata chiusa.", // TODO(copy:adm)
  "adm.rp.ses.fb.plan_daily_cap": "Il giocatore ha raggiunto il limite giornaliero del piano Free: {agentNameMid} risponde solo per chiudere una prenotazione già avviata.", // TODO(copy:adm)
  "adm.rp.ses.fb.active": "La sessione è in corso: si chiude dopo {min} minuti senza messaggi.", // TODO(copy:adm)
  "adm.rp.ses.fb.active_voice": "La chiamata è in corso.", // TODO(copy:adm)
  "adm.rp.ses.fb.closed_idle": "La sessione si è chiusa dopo {min} minuti senza messaggi.", // TODO(copy:adm)
  "adm.rp.ses.fb.closed_reset": "La sessione si è chiusa perché l'utente ha iniziato una nuova chat.", // TODO(copy:adm)
  "adm.rp.ses.fb.closed_hangup": "La chiamata è terminata.", // TODO(copy:adm)
  "adm.rp.ses.fb.closed_cleanup": "La sessione si è chiusa con la pulizia automatica dei messaggi.", // TODO(copy:adm)
  "adm.rp.ses.unmatched": "{n} costi Telnyx non ancora abbinati", // TODO(copy:adm)
  "adm.rp.ses.unmatchedOne": "1 costo Telnyx non ancora abbinato", // TODO(copy:adm)
  // Giocatori (/admin/giocatori, Trello #115)
  "adm.pl.eyebrow": "GIOCATORI",
  "adm.pl.title": "Piani dei giocatori.",
  "adm.pl.lede": "Cerca un giocatore per vedere il suo piano o cambiarlo a mano.",
  "adm.pl.searchLabel": "Cerca giocatore",
  "adm.pl.search": "Cerca per nome, email o telefono…",
  "adm.pl.colPlayer": "Giocatore",
  "adm.pl.colContacts": "Contatti",
  "adm.pl.colPlan": "Piano",
  "adm.pl.colTrialEnd": "Fine prova",
  "adm.pl.colChange": "Cambia piano",
  "adm.pl.plan.trial": "In prova",
  "adm.pl.plan.free": "Free",
  "adm.pl.plan.paid": "Completo",
  "adm.pl.planOf": "Piano di {name}",
  "adm.pl.saved": "Piano aggiornato.",
  "adm.pl.empty": "Nessun giocatore corrisponde alla ricerca.",
  "adm.pl.noTrial": "—",
  // Report per struttura (Trello #115)
  "adm.rp.st.tab": "Per struttura",
  "adm.rp.st.colStructure": "Struttura",
  "adm.rp.st.colBookings": "Prenotazioni",
  "adm.rp.st.colAi": "Costo AI giocatori",
  "adm.rp.st.colMessages": "WhatsApp · messaggi",
  "adm.rp.st.colTemplates": "WhatsApp · template",
  "adm.rp.st.colTotal": "Totale",
  "adm.rp.st.templatesTip": "Messaggi inviati fuori dalla finestra di 24 ore.",
  "adm.rp.st.unattributed": "Non attribuito",
  "adm.rp.st.unattributedTip": "Ricerche che non sono finite in una prenotazione.",
  "adm.rp.st.empty": "Nessun costo nel periodo.",
  "adm.rp.st.partial": "Alcuni costi non sono ancora disponibili: i totali possono salire.",
  // Impostazioni globali (/admin/impostazioni)
  "adm.nav.settings": "Impostazioni",
  "adm.st.eyebrow": "IMPOSTAZIONI",
  "adm.st.title": "Le regole, in un posto solo.",
  "adm.st.lede": "Tempi e numero delle chiamate, protezione dagli abusi, avvisi delle strutture ed eliminazione degli account. Valgono per tutto il servizio.",
  "adm.st.maintTitle": "Manutenzione",
  "adm.st.maintInfo": "Giocatori e gestori si mettono in manutenzione separatamente. Le notifiche in uscita continuano a partire.",
  "adm.st.maintPlayer": "Manutenzione per i giocatori",
  "adm.st.maintPlayerHelp": "I giocatori vedono la pagina di manutenzione al posto dell'app, anche sulla registrazione. WhatsApp e Telegram rispondono con un testo fisso.",
  "adm.st.maintGestore": "Manutenzione per i gestori",
  "adm.st.maintGestoreHelp": "I gestori vedono la pagina di manutenzione al posto del portale, anche sulla registrazione. WhatsApp e Telegram rispondono con un testo fisso; chi chiama sente un breve messaggio e la chiamata si chiude.",
  "adm.st.maintPlayerWarn": "Con la manutenzione attiva i giocatori non possono cercare né prenotare.",
  "adm.st.maintGestoreWarn": "Con la manutenzione attiva i gestori non possono rispondere alle verifiche né aggiornare il calendario.",
  "adm.st.planTitle": "Piani e prove",
  "adm.st.planInfo": "Prezzi mensili IVA inclusa. Un prezzo nuovo vale per i nuovi abbonati subito e per chi è già abbonato dal rinnovo successivo, con un avviso.",
  "adm.st.planPlayerPrice": "Prezzo del piano Completo (€ al mese)",
  "adm.st.planPlayerPriceHelp": "Piano a pagamento dei giocatori.",
  "adm.st.planGestorePrice": "Prezzo dell'abbonamento gestore (€ al mese)",
  "adm.st.planGestorePriceHelp": "Un solo piano per struttura.",
  "adm.st.planPlayerTrial": "Giorni di prova dei giocatori",
  "adm.st.planPlayerTrialHelp": "Vale per le prove che iniziano da ora.",
  "adm.st.planGestoreTrial": "Giorni di prova dei gestori",
  "adm.st.planGestoreTrialHelp": "Vale per le prove che iniziano da ora.",
  "adm.st.planFreeTokens": "Token al giorno nel piano Free",
  "adm.st.planFreeTokensHelp": "Si azzera a mezzanotte, ora italiana. Superato il limite {agentNameMid} risponde solo per chiudere una prenotazione già avviata. La protezione dagli abusi, più sotto, vale a parte e per tutti.",
  "adm.st.waitTitle": "Attesa prima di chiamare",
  "adm.st.waitInfo": "Se il telefono è il canale principale del gestore, la chiamata parte subito, senza attesa. Le chiamate rispettano sempre gli orari di contatto.",
  "adm.st.pushAck": "Attesa della conferma della push (secondi)",
  "adm.st.pushAckHelp": "Vale per le verifiche di disponibilità e per le richieste di spostamento: il messaggio WhatsApp o Telegram al gestore parte solo se nessun suo dispositivo conferma la push entro questo tempo. Con 0 parte insieme alla push.",
  "adm.st.replyWait": "Attesa della risposta scritta (minuti)",
  "adm.st.replyWaitHelp": "Vale per le verifiche di disponibilità e per le richieste di spostamento: al gestore, e al giocatore quando lo spostamento lo propone la struttura.",
  "adm.st.fieldWait": "Attesa della scelta del campo (minuti)",
  "adm.st.fieldWaitHelp": "Dopo un «sì» senza campo, il tempo prima della chiamata che chiede quale campo è libero.",
  "adm.st.retryTitle": "Richiami senza risposta",
  "adm.st.retryInfo": "Si richiama solo se nessuno risponde. Finiti i richiami, il caso passa all'operatività.",
  "adm.st.retryInterval": "Intervallo tra le chiamate (minuti)",
  "adm.st.retryIntervalHelp": "Il tempo tra un tentativo e il successivo quando nessuno risponde.",
  "adm.st.retries": "Richiami dopo la prima chiamata",
  "adm.st.retriesHelp": "Con {n} richiami i tentativi per ogni domanda sono al massimo {total}. La chiamata che chiede quale campo è libero, dopo un «sì» senza campo, conta a parte. Con 0 non si richiama.",
  "adm.st.lineTitle": "Chiamate in contemporanea",
  "adm.st.lineInfo": "Una chiamata in più non va persa: aspetta e riparte da sola. L'attesa non conta come richiamo.",
  "adm.st.lineLede": "Una ricerca può chiedere a più strutture insieme. Se le chiamate da fare sono più del limite, quelle in più aspettano che se ne liberi una.",
  "adm.st.concurrent": "Massimo di chiamate in contemporanea",
  "adm.st.concurrentHelp": "Quante chiamate possono essere in corso nello stesso momento. Al salvataggio il limite viene impostato anche sulla linea telefonica.",
  "adm.st.busyDefer": "Attesa quando le chiamate sono al massimo (secondi)",
  "adm.st.busyDeferHelp": "Il tempo prima di riprovare una chiamata che non è potuta partire perché le altre erano ancora in corso. Dopo 15 attese di fila si passa ai richiami senza risposta.",
  "adm.st.capTitle": "Protezione dagli abusi",
  "adm.st.capInfo": "Non è il limite del piano Free: quello conta i token ed è solo per i giocatori Free. Questo conta i messaggi e vale anche per chi è in prova o ha il piano Completo, che non ha un limite di token.",
  "adm.st.capLede": "Ferma script, messaggi a raffica e conversazioni che girano a vuoto, prima che diventino un costo. Vale per ogni account, giocatori e gestori, con qualsiasi piano. Contano solo i messaggi a cui {agentNameMid} risponde con il modello, sommati su tutti i canali. Superato il limite, {agentNameMid} avvisa una volta sola e poi non risponde, finché l'account non torna sotto il limite.",
  "adm.st.capHour": "Messaggi in un'ora",
  "adm.st.capHourHelp": "Si contano i messaggi degli ultimi 60 minuti. Ferma le raffiche.",
  "adm.st.capDay": "Messaggi in 24 ore",
  "adm.st.capDayHelp": "Si contano i messaggi delle ultime 24 ore, non quelli del giorno di calendario. Vale anche per un giocatore Free che ha finito i token e sta chiudendo una prenotazione.",
  "adm.st.noticeTitle": "Avvisi delle strutture",
  "adm.st.noticeInfo": "Gli avvisi attivi si vedono sempre nelle ricerche e nella prenotazione. Questa impostazione decide solo chi riceve la notifica.",
  "adm.st.noticeDays": "Notifica dei nuovi avvisi (giorni)",
  "adm.st.noticeDaysHelp": "Quando una struttura pubblica un avviso, ricevono push e WhatsApp i giocatori con una partita che inizia entro questi giorni. Con 0 non si avvisa nessuno.",
  "adm.st.delTitle": "Eliminazione account",
  "adm.st.delInfo": "Alla richiesta l'utente viene disconnesso da tutti i dispositivi. Se accede di nuovo prima della scadenza, la richiesta è annullata.",
  "adm.st.delDays": "Attesa prima dell'eliminazione (giorni)",
  "adm.st.delDaysHelp": "I giorni tra la richiesta dell'utente e l'eliminazione definitiva. Con 0 l'account è eliminato subito.",
  "adm.st.costTitle": "Costi in dollari", // TODO(copy:adm)
  "adm.st.costInfo": "Telnyx fattura in dollari. Il cambio serve a esprimere in euro i prezzi e i costi reali dei report.", // TODO(copy:adm)
  "adm.st.usdEur": "Cambio USD → EUR", // TODO(copy:adm)
  "adm.st.usdEurHelp": "Quanti euro vale un dollaro. Il nuovo cambio vale per i costi riconciliati dal prossimo aggiornamento orario: quelli già riconciliati restano al cambio di allora.", // TODO(copy:adm)
  "adm.st.default": "Predefinito: {n}.",
  "adm.st.range": "Inserisci un numero intero tra {min} e {max}.",
  "adm.st.rangeDecimal": "Inserisci un numero tra {min} e {max}, con la virgola per i decimali.", // TODO(copy:adm)
  "adm.st.note": "I richiami, le chiamate in contemporanea e la protezione dagli abusi valgono subito. Le attese, i giorni dell'eliminazione e la notifica degli avvisi valgono per le richieste e gli avvisi creati da ora in poi: le chiamate già programmate e le eliminazioni già richieste restano alla loro data. La manutenzione vale subito.",
  "adm.st.save": "Salva impostazioni",
  "adm.st.saved": "Impostazioni salvate.",
  "adm.st.conflict": "Le impostazioni sono state modificate da qualcun altro. Ricarica la pagina.",
  "adm.st.lineRejected": "Non è stato possibile impostare il nuovo limite di chiamate sulla linea telefonica. Nessuna impostazione è stata salvata.",
  "adm.st.invalid": "Controlla i valori inseriti.",
} as const;

export type AdminCopyKey = keyof typeof adminCopy;

/** Voci di cui il mockup non scrive il testo (marcate TODO(copy:adm) nel sorgente). */
export const adminPending: readonly AdminCopyKey[] = [
  "adm.login.notConfigured",
  "adm.login.errInvalid",
  "adm.login.errCode",
  "adm.login.errExpired",
  "adm.login.errLocked",
  "adm.login.errGeneric",
  "adm.check.address",
  "adm.check.coordinates",
  "adm.check.fields",
  "adm.check.phone",
  "adm.check.preferred_channel",
  "adm.check.call_windows",
  "adm.check.cancellation_window",
  "adm.check.blocking",
  "adm.check.warnings",
  "adm.rp.eyebrow",
  "adm.rp.title",
  "adm.rp.lede",
  "adm.rp.filters",
  "adm.wz.saveError",
  "adm.wz.required",
  "adm.wz.activateBlocked",
  "adm.rp.ses.tabsLabel",
  "adm.rp.ses.tabRelevant",
  "adm.rp.ses.tabOfftopic",
  "adm.rp.ses.priceLink",
  "adm.rp.ses.state",
  "adm.rp.ses.allStates",
  "adm.rp.ses.state.blocked",
  "adm.rp.ses.state.active",
  "adm.rp.ses.state.closed",
  "adm.rp.ses.role.player",
  "adm.rp.ses.role.gestore",
  "adm.rp.ses.ch.voice",
  "adm.rp.ses.count",
  "adm.rp.ses.countOne",
  "adm.rp.ses.total",
  "adm.rp.ses.updated",
  "adm.rp.ses.price",
  "adm.rp.ses.partial",
  "adm.rp.ses.partialHint",
  "adm.rp.ses.pending",
  "adm.rp.ses.msgIn",
  "adm.rp.ses.msgOut",
  "adm.rp.ses.minutes",
  "adm.rp.ses.noValue",
  "adm.rp.ses.details",
  "adm.rp.ses.more",
  "adm.rp.ses.emptyRelevant",
  "adm.rp.ses.emptyOfftopic",
  "adm.rp.ses.dlg.eyebrow",
  "adm.rp.ses.dlg.title.blocked",
  "adm.rp.ses.dlg.title.active",
  "adm.rp.ses.dlg.title.closed",
  "adm.rp.ses.dlg.foot",
  "adm.rp.ses.dlg.fallbackFoot",
  "adm.rp.ses.dlg.loading",
  "adm.rp.ses.dlg.error",
  "adm.rp.ses.dlg.close",
  "adm.rp.ses.fb.rate_limit_hour",
  "adm.rp.ses.fb.rate_limit_day",
  "adm.rp.ses.fb.agent_error",
  "adm.rp.ses.fb.voice_start_failed",
  "adm.rp.ses.fb.voice_max_duration",
  "adm.rp.ses.fb.plan_daily_cap",
  "adm.rp.ses.fb.active",
  "adm.rp.ses.fb.active_voice",
  "adm.rp.ses.fb.closed_idle",
  "adm.rp.ses.fb.closed_reset",
  "adm.rp.ses.fb.closed_hangup",
  "adm.rp.ses.fb.closed_cleanup",
  "adm.rp.ses.unmatched",
  "adm.rp.ses.unmatchedOne",
];
