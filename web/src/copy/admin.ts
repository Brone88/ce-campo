/**
 * Testi dell'area amministrativa (docs/06-admin.md, docs/07 §7; riferimento: mockup-site app.js).
 * Le righe riscritte rispetto al mockup seguono docs/06. Le voci marcate TODO(copy:adm) non sono
 * nel mockup (stati vuoti, errori, checklist di attivazione, report) e vanno riviste.
 */
export const adminCopy = {
  // Struttura dell'area
  "adm.area": "{serviceName} ADMIN",
  "adm.nav.structures": "Strutture",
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
  "adm.ov.report": "Report consumi",
  "adm.ov.assign": "Assegna gestore",
  "adm.ov.assignLabel": "ID utente del gestore", // TODO(copy:adm)
  "adm.ov.remove": "Rimuovi gestore", // TODO(copy:adm)
  "adm.ov.invite": "Invita gestore",
  "adm.ov.inviteEmail": "Email del gestore", // TODO(copy:adm)
  "adm.ov.inviteSend": "Invia invito", // TODO(copy:adm)
  "adm.ov.inviteSent": "Invito creato.", // TODO(copy:adm)
  "adm.ov.inviteLink": "Collegamento di registrazione", // TODO(copy:adm)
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
  "adm.av.noteTitle": "Uno slot sconosciuto resta sconosciuto",
  "adm.av.noteBody": "Anche uno slot segnalato libero può essere assegnato nel frattempo dalla struttura.",
  "adm.av.small": "Vista in sola consultazione. Nessuna azione per dichiarare arbitrariamente libero un campo.",
  "adm.av.UNKNOWN": "Sconosciuto",
  "adm.av.CHECKING": "Verifica in corso",
  "adm.av.VERIFIED_FREE": "Libero segnalato · da riconfermare",
  "adm.av.EXTERNAL_BUSY": "Occupato rilevato",
  "adm.av.CLOSED": "Chiuso",
  "adm.av.DELEGATED_FREE": "Affidato a {agentName}",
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
  "adm.rp.title": "Quanto lavora {agentName}.", // TODO(copy:adm)
  "adm.rp.lede": "Consumi per struttura e periodo, calcolati dagli eventi registrati.", // TODO(copy:adm)
  "adm.rp.filters": "Filtri del report", // TODO(copy:adm)
  "adm.rp.demo": "Demo",
  "adm.rp.real": "Reali",
  "adm.rp.period": "Periodo",
  "adm.rp.today": "Oggi",
  "adm.rp.days7": "7 giorni",
  "adm.rp.days30": "30 giorni",
  "adm.rp.range": "Intervallo",
  "adm.rp.from": "Dal",
  "adm.rp.to": "Al",
  "adm.rp.structure": "Struttura",
  "adm.rp.allStructures": "Tutte le strutture",
  "adm.rp.unattributed": "Non attribuiti",
  "adm.rp.channel": "Canale",
  "adm.rp.allChannels": "Tutti i canali",
  "adm.rp.markup": "Moltiplicatore",
  "adm.rp.type": "Tipo di operazione",
  "adm.rp.allTypes": "Tutti i tipi",
  "adm.rp.outcome": "Esito",
  "adm.rp.allOutcomes": "Tutti gli esiti",
  "adm.rp.csv": "Esporta CSV",
  "adm.rp.csvEvents": "Esporta CSV per evento",
  "adm.rp.view": "Sezioni del report", // TODO(copy:adm)
  "adm.rp.vSummary": "Riepilogo",
  "adm.rp.vOps": "Operazioni",
  "adm.rp.vUnattr": "Non attribuiti",
  "adm.rp.vQuality": "Qualità del dato",
  "adm.rp.vPrice": "Listino",
  "adm.rp.sumTitle": "Riepilogo per struttura e periodo",
  "adm.rp.colStructure": "Struttura",
  "adm.rp.colOps": "Operazioni",
  "adm.rp.colCost": "Costo",
  "adm.rp.colPrice": "Prezzo al gestore simulato",
  "adm.rp.colCredits": "Crediti",
  "adm.rp.gBooking": "Prenotazione",
  "adm.rp.gGestore": "Gestore",
  "adm.rp.gOther": "Non legate a prenotazione",
  "adm.rp.gAccount": "Account",
  "adm.rp.total": "Totale",
  "adm.rp.coverage": "Costo completo al {n}%",
  "adm.rp.barsTitle": "Costo per struttura",
  "adm.rp.barsLabel": "Costo per struttura, in euro", // TODO(copy:adm)
  "adm.rp.outcomesTitle": "Completate e non completate",
  "adm.rp.colCompleted": "Completate",
  "adm.rp.colNotCompleted": "Non completate",
  "adm.rp.colNoBooking": "Senza prenotazione",
  "adm.rp.colOpen": "Aperte",
  "adm.rp.perBookingTitle": "Costo per prenotazione conclusa",
  "adm.rp.direct": "Diretto",
  "adm.rp.full": "Pieno (simulazione)",
  "adm.rp.bookings": "Prenotazioni concluse",
  "adm.rp.fullNote": "Il costo pieno aggiunge una quota proporzionale del pool non attribuito ed è solo una simulazione.",
  "adm.rp.convTitle": "Comunicazioni non legate a prenotazioni",
  "adm.rp.convGestore": "Gestore",
  "adm.rp.convPlayer": "Giocatore",
  "adm.rp.convSystem": "Sistema",
  "adm.rp.convCostShare": "Quota di costo",
  "adm.rp.convCountShare": "Quota di operazioni",
  "adm.rp.poolTitle": "Pool non attribuito",
  "adm.rp.poolNote": "Ricerche senza esito e conversazioni libere del giocatore. Mai incluso nei totali di struttura.",
  "adm.rp.byOutcome": "Per motivo di chiusura",
  "adm.rp.count": "Numero",
  "adm.rp.opsTitle": "Operazioni",
  "adm.rp.colStarted": "Inizio",
  "adm.rp.colType": "Tipo",
  "adm.rp.colOutcome": "Esito",
  "adm.rp.colChannel": "Canale",
  "adm.rp.colData": "Dati",
  "adm.rp.colEvents": "Eventi",
  "adm.rp.noOps": "Nessuna operazione per questi filtri.", // TODO(copy:adm)
  "adm.rp.more": "Carica altre operazioni",
  "adm.rp.detail": "Dettaglio",
  "adm.rp.opBack": "← Torna al report",
  "adm.rp.opTitle": "Dettaglio operazione",
  "adm.rp.opDuration": "Durata",
  "adm.rp.opLinks": "Collegamenti",
  "adm.rp.timeline": "Timeline degli eventi",
  "adm.rp.tlAt": "Quando",
  "adm.rp.tlProvider": "Provider",
  "adm.rp.tlMetric": "Metrica",
  "adm.rp.tlQty": "Quantità",
  "adm.rp.tlPrice": "Versione di listino",
  "adm.rp.tlCost": "Costo",
  "adm.rp.missing": "Mancante",
  "adm.rp.noEvents": "Nessun evento registrato.",
  "adm.rp.qMissing": "Eventi mancanti per provider e motivo",
  "adm.rp.qProvider": "Provider",
  "adm.rp.qReason": "Motivo",
  "adm.rp.qCount": "Eventi",
  "adm.rp.qNoContext": "Eventi senza contesto",
  "adm.rp.qRecon": "Riconciliazione",
  "adm.rp.qOpsCost": "Costo delle operazioni",
  "adm.rp.qEventsCost": "Costo degli eventi",
  "adm.rp.qDiff": "Differenza",
  "adm.rp.qNone": "Nessun evento mancante.",
  "adm.rp.pVersion": "Versione",
  "adm.rp.pValidFrom": "Valida dal",
  "adm.rp.pMetric": "Metrica",
  "adm.rp.pUnit": "Unità",
  "adm.rp.pUnitPrice": "Prezzo unitario",
  "adm.rp.pMarkup": "Moltiplicatore predefinito",
  "adm.rp.pCredits": "Crediti per euro",
  "adm.rp.pTrial": "Plafond di prova",
  "adm.rp.empty": "Nessun dato per questi filtri.",
  "adm.rp.type.search": "Ricerca",
  "adm.rp.type.availability_check": "Verifica disponibilità",
  "adm.rp.type.booking_commit": "Conferma prenotazione",
  "adm.rp.type.booking_notice": "Notifica prenotazione",
  "adm.rp.type.conflict": "Problema",
  "adm.rp.type.delegation": "Delega",
  "adm.rp.type.external_event": "Evento esterno",
  "adm.rp.type.gestore_command": "Comando del gestore",
  "adm.rp.type.conversation_free": "Conversazione libera",
  "adm.rp.type.linking": "Collegamento",
  "adm.rp.type.verification": "Verifica identità",
  // TODO(copy:adm) nuova etichetta (Trello #72, fase D): la chiamata che valuta la pertinenza di una sessione
  "adm.rp.type.session_review": "Valutazione della sessione",
  "adm.rp.outcome.open": "Aperta",
  "adm.rp.outcome.completed": "Completata",
  "adm.rp.outcome.not_completed": "Non completata",
  "adm.rp.outcome.no_booking": "Senza prenotazione",
  "adm.rp.ch.pwa": "App",
  "adm.rp.ch.whatsapp": "WhatsApp",
  "adm.rp.ch.telegram": "Telegram",
  "adm.rp.ch.voice": "Voce",
  "adm.rp.ch.email": "Email",
  "adm.rp.ch.system": "Sistema",
  "adm.rp.vCycles": "Per prenotazione",
  "adm.rp.vUseCases": "Per caso d'uso",
  "adm.rp.cycleOutcome": "Esito",
  "adm.rp.cyclesTitle": "Per prenotazione",
  "adm.rp.cyclesNote": "Un ciclo è tutto quello che nasce da una ricerca. Il periodo filtra sulla data della ricerca.", // TODO(copy:adm)
  "adm.rp.noCycles": "Nessun ciclo per questi filtri.", // TODO(copy:adm)
  "adm.rp.csvCycles": "Esporta CSV per prenotazione", // TODO(copy:adm)
  "adm.rp.moreCycles": "Carica altri cicli", // TODO(copy:adm)
  "adm.rp.cSearchDate": "Data della ricerca", // TODO(copy:adm)
  "adm.rp.cFinalStructure": "Struttura finale", // TODO(copy:adm)
  "adm.rp.cTotal": "Costo totale", // TODO(copy:adm)
  "adm.rp.cOpened": "Verifiche aperte", // TODO(copy:adm)
  "adm.rp.cReused": "Verifiche riusate", // TODO(copy:adm)
  "adm.rp.cCoverage": "Copertura", // TODO(copy:adm)
  "adm.rp.cLost": "persa in arbitraggio",
  "adm.rp.cReusedCheck": "verifica riusata",
  "adm.rp.cOutOfCycle": "fuori ciclo",
  "adm.rp.cDetailTitle": "Dettaglio ciclo",
  "adm.rp.cTree": "Operazioni del ciclo", // TODO(copy:adm)
  "adm.rp.cByItem": "Eventi per voce", // TODO(copy:adm)
  "adm.rp.cReusedTitle": "Verifiche riusate", // TODO(copy:adm)
  "adm.rp.cReusedOpener": "Costo sul ciclo che l'ha aperta: {n}", // TODO(copy:adm)
  "adm.rp.cSubtotal": "Totale voce", // TODO(copy:adm)
  "adm.rp.cChannel": "Canale della verifica", // TODO(copy:adm)
  "adm.rp.ucItemTitle": "Per voce", // TODO(copy:adm)
  "adm.rp.ucOutcomeTitle": "Per esito", // TODO(copy:adm)
  "adm.rp.ucItem": "Voce", // TODO(copy:adm)
  "adm.rp.ucCycles": "Cicli", // TODO(copy:adm)
  "adm.rp.ucTotal": "Costo totale", // TODO(copy:adm)
  "adm.rp.ucAvg": "Medio per ciclo", // TODO(copy:adm)
  "adm.rp.ucMedian": "Mediano", // TODO(copy:adm)
  "adm.rp.ucMin": "Minimo", // TODO(copy:adm)
  "adm.rp.ucMax": "Massimo", // TODO(copy:adm)
  "adm.rp.ucCoverage": "Copertura", // TODO(copy:adm)
  "adm.rp.ucOutcomeAvg": "Costo medio del ciclo", // TODO(copy:adm)
  "adm.rp.ucOutcomeMedian": "Costo mediano del ciclo", // TODO(copy:adm)
  "adm.rp.ucAvgByItem": "Costo medio per voce", // TODO(copy:adm)
  "adm.rp.ucOutTitle": "Fuori ciclo",
  "adm.rp.ucLost": "Cicli con almeno un'opzione persa in arbitraggio", // TODO(copy:adm)
  "adm.rp.ucReused": "Verifiche riusate", // TODO(copy:adm)
  "adm.rp.item.request": "Richiesta e riepilogo",
  "adm.rp.item.searching": "Ricerca in corso",
  "adm.rp.item.check_unanswered": "Verifica anonima · senza risposta",
  "adm.rp.item.check_yes": "Verifica · Sì",
  "adm.rp.item.check_no": "Verifica · No e intervallo occupato",
  "adm.rp.item.fallback_call": "Telefonata di fallback",
  "adm.rp.item.confirmation": "Conferma al giocatore",
  "adm.rp.item.notice": "Avviso al gestore",
  "adm.rp.item.conflict": "Problema e alternative",
  "adm.rp.cyc.auto_first_choice": "Prenotata · prima scelta automatica",
  "adm.rp.cyc.auto_mode": "Prenotata · automatica",
  "adm.rp.cyc.manual": "Prenotata · alternativa in scelta manuale",
  "adm.rp.cyc.replaced": "Sostituita dopo un problema",
  "adm.rp.cyc.no_availability": "Nessuna disponibilità",
  "adm.rp.cyc.cancelled": "Cambiata o interrotta",
  "adm.rp.cyc.player_cancelled": "Annullata dal giocatore", // TODO(copy:adm)
  "adm.rp.cyc.in_progress": "In corso",
  "adm.rp.oc.conversation_player": "Conversazioni libere del giocatore", // TODO(copy:adm)
  "adm.rp.oc.conversation_gestore": "Conversazioni libere del gestore", // TODO(copy:adm)
  "adm.rp.oc.gestore_work": "Lavoro del gestore", // TODO(copy:adm)
  "adm.rp.oc.account": "Account", // TODO(copy:adm)
  "adm.rp.oc.other_cycles": "Operazioni di cicli non in questa vista", // TODO(copy:adm)
  "adm.rp.cyc.booked_unknown": "Prenotata · modalità sconosciuta", // TODO(copy:adm)
  "adm.rp.oc.other": "Altre operazioni", // TODO(copy:adm)
  "adm.rp.ucRecon": "Riconciliazione delle operazioni iniziate nel periodo", // TODO(copy:adm)
  "adm.rp.ucReconPeriod": "Costo degli eventi del periodo", // TODO(copy:adm)
  "adm.rp.ucReconOut": "Fuori ciclo", // TODO(copy:adm)
  "adm.rp.ucReconInView": "Operazioni dei cicli in vista iniziate nel periodo", // TODO(copy:adm)
  "adm.rp.ucReconOther": "Operazioni di cicli non in questa vista", // TODO(copy:adm)
  "adm.rp.ucReconDiff": "Differenza", // TODO(copy:adm)
  "adm.rp.ucReconWarn": "La riconciliazione non torna: la differenza è diversa da zero.", // TODO(copy:adm)
  "adm.rp.ucReconCoverage": "Eventi con costo mancante", // TODO(copy:adm)
  "adm.rp.ucReconCoverageOf": "su {n} eventi del periodo", // TODO(copy:adm)
  // Impostazioni globali (/admin/impostazioni)
  "adm.nav.settings": "Impostazioni",
  "adm.st.eyebrow": "IMPOSTAZIONI",
  "adm.st.title": "Le regole, in un posto solo.",
  "adm.st.lede": "Tempi e numero delle chiamate, limite dei messaggi, avvisi delle strutture ed eliminazione degli account. Valgono per tutto il servizio.",
  "adm.st.waitTitle": "Attesa prima di chiamare",
  "adm.st.waitInfo": "Se il telefono è il canale principale del gestore, la chiamata parte subito, senza attesa. Le chiamate rispettano sempre gli orari di contatto.",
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
  "adm.st.capTitle": "Limite dei messaggi",
  "adm.st.capInfo": "Contano i messaggi a cui {agentName} risponde con il modello, sommati su tutti i canali. Le risposte che non usano il modello non contano.",
  "adm.st.capLede": "Vale per ogni account, giocatori e gestori. Superato il limite, {agentName} avvisa una volta sola e poi non risponde, finché l'account non torna sotto il limite.",
  "adm.st.capHour": "Messaggi in un'ora",
  "adm.st.capHourHelp": "Si contano i messaggi degli ultimi 60 minuti.",
  "adm.st.capDay": "Messaggi in 24 ore",
  "adm.st.capDayHelp": "Si contano i messaggi delle ultime 24 ore, non quelli del giorno di calendario.",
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
  "adm.st.note": "I richiami, le chiamate in contemporanea e il limite dei messaggi valgono subito. Le attese, i giorni dell'eliminazione e la notifica degli avvisi valgono per le richieste e gli avvisi creati da ora in poi: le chiamate già programmate e le eliminazioni già richieste restano alla loro data.",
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
  "adm.rp.cyclesNote",
  "adm.rp.noCycles",
  "adm.rp.csvCycles",
  "adm.rp.moreCycles",
  "adm.rp.cSearchDate",
  "adm.rp.cFinalStructure",
  "adm.rp.cTotal",
  "adm.rp.cOpened",
  "adm.rp.cReused",
  "adm.rp.cCoverage",
  "adm.rp.cTree",
  "adm.rp.cByItem",
  "adm.rp.cReusedTitle",
  "adm.rp.cReusedOpener",
  "adm.rp.cSubtotal",
  "adm.rp.cChannel",
  "adm.rp.ucItemTitle",
  "adm.rp.ucOutcomeTitle",
  "adm.rp.ucItem",
  "adm.rp.ucCycles",
  "adm.rp.ucTotal",
  "adm.rp.ucAvg",
  "adm.rp.ucMedian",
  "adm.rp.ucMin",
  "adm.rp.ucMax",
  "adm.rp.ucCoverage",
  "adm.rp.ucOutcomeAvg",
  "adm.rp.ucOutcomeMedian",
  "adm.rp.ucAvgByItem",
  "adm.rp.ucLost",
  "adm.rp.ucReused",
  "adm.rp.oc.conversation_player",
  "adm.rp.oc.conversation_gestore",
  "adm.rp.oc.gestore_work",
  "adm.rp.oc.account",
  "adm.rp.oc.other",
  "adm.rp.oc.other_cycles",
  "adm.rp.ucRecon",
  "adm.rp.ucReconPeriod",
  "adm.rp.ucReconOut",
  "adm.rp.ucReconInView",
  "adm.rp.ucReconOther",
  "adm.rp.ucReconDiff",
  "adm.rp.ucReconWarn",
  "adm.rp.ucReconCoverage",
  "adm.rp.ucReconCoverageOf",
  "adm.rp.cyc.booked_unknown",
  "adm.wz.saveError",
  "adm.wz.required",
  "adm.wz.activateBlocked",
];
