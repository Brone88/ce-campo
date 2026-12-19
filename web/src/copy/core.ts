/**
 * Chiavi semantiche usate dai componenti condivisi. I valori sono il testo dell'app.
 * `{agentName}` (e le sue forme `{agentNameMid}`, `{alAgent}`, `{delAgent}`, `{conAgent}`, `{agentO}`) e `{serviceName}` si interpolano a runtime da GET /api/config.
 */
export const core = {
  // Intestazione (UC01 «Intestazione»). Il design scrive il wordmark in minuscolo:
  // la resa è affidata a text-transform nel CSS.
  "app.title": "{serviceName}",
  "app.wordmark": "{serviceName}",
  "header.gestore": "GESTORE",

  // Navigazione mobile persistente
  "nav.player.book": "Prenota",
  "nav.player.history": "Storico",
  "nav.player.account": "Account",
  "nav.player.modeLabel": "Modalità di prenotazione",
  "nav.player.modeChat": "Chat",
  "nav.player.modeForm": "Calendario",
  "nav.gestore.chat": "Chat",
  "nav.gestore.calendar": "Calendario",
  "nav.gestore.account": "Account",

  // Composer
  "composer.placeholder": "Scrivi {alAgent}…",
  "composer.placeholderInfo": "Chiedi informazioni {alAgent}…",
  "composer.sendLabel": "Scrivi {alAgent}", // etichetta accessibile del pulsante di invio
  "composer.mic": "Detta {alAgent}", // etichetta accessibile del pulsante microfono (Trello #158)
  "composer.micStop": "Ferma la dettatura", // lo stesso pulsante mentre registra

  // Modalità prenotazione (UC03, UC29)
  "mode.title": "Come vuoi prenotare?",
  "mode.auto": "Automatica",
  "mode.manual": "Scelta manuale",
  "mode.autoHelp":
    "Prenoto automaticamente la prima preferenza della ricerca. Per le alternative prenoto solo quando confermi.",

  // Stati della card Risultato (docs/01 «Componenti e stati»).
  // Le etichette di stato non sono nel metadata dei symbol 29:252–29:276.
  "result.status.pending": "Verifica in corso", // TODO(copy:29:252)
  "result.status.available": "Disponibile, non riservato", // TODO(copy:29:256)
  "result.status.booked": "Prenotato", // TODO(copy:29:260)
  "result.status.chosen": "Scelto", // opzione della ricerca da cui è nata la prenotazione (riga di riferimento)
  "result.status.unavailable": "Non disponibile", // TODO(copy:29:264)
  "result.status.lost": "Assegnato ad altri", // TODO(copy:29:268)
  "result.status.external": "Occupazione esterna", // TODO(copy:29:272)
  "result.status.conflict": "Problema segnalato", // TODO(copy:29:276)
  "result.status.declined": "Rifiutato", // TODO(copy:app)
  "result.status.noAnswer": "Nessuna risposta dalla struttura", // TODO(copy:app)

  // Calendario: legenda a 7 stati (UC18 / UC36)
  "calendar.legend.unknown": "… Da verificare",
  "calendar.legend.open": "✓ Disponibile",
  "calendar.legend.service": "● {serviceName}",
  "calendar.legend.external": "↗ Esterno",
  "calendar.legend.move": "⇄ Spostamento in attesa",
  "calendar.legend.closed": "× Chiuso",
  "calendar.legend.conflict": "! Problema",
  "calendar.selectedDays": "{n} giorni interi selezionati", // TODO(copy:app)
  "calendar.selectedDaysOne": "1 giorno intero selezionato", // TODO(copy:app)
  "calendar.dayToggle": "{day}: tutto il giorno", // TODO(copy:app) etichetta accessibile dell'intestazione di colonna
  "calendar.label": "Calendario della struttura",
  "calendar.hours": "Ore",
  "calendar.selection.label": "Selezione", // TODO(copy:app) — #123
  "calendar.selection.run": "{day} · {from}–{to}", // TODO(copy:app) — #123
  "calendar.selection.duration": "Selezione: {duration}", // TODO(copy:app) — #123
  "calendar.duration.h": "{h} h", // TODO(copy:app) — #123
  "calendar.duration.min": "{m} min", // TODO(copy:app) — #123
  "calendar.duration.hMin": "{h} h {m} min", // TODO(copy:app) — #123

  // Dialog / Toast
  "ui.closeLabel": "Chiudi", // etichetta accessibile
  "ui.infoLabel": "Informazioni", // TODO(copy:core): testo proposto
  "ui.dismiss": "Chiudi", // etichetta accessibile

  // Stati di caricamento della configurazione (non presenti nel design)
  "app.loading": "Caricamento…", // TODO(copy:app.loading)
  "app.loadError": "Impossibile caricare la configurazione.", // TODO(copy:app.loadError)

  // Pagine segnaposto: titoli delle route che non hanno un frame dedicato
  "page.soon": "In arrivo", // TODO(copy:page.soon)

  // Admin: titoli delle route (vedi docs/06-admin.md)
  "admin.login": "Accesso amministratore", // TODO(copy:admin)
  "admin.structures": "Gestione strutture", // TODO(copy:admin)
  "admin.structure": "Scheda struttura", // TODO(copy:admin)
  "admin.newStructure": "Nuova struttura", // TODO(copy:admin)
  "admin.report": "Report consumi", // TODO(copy:admin)
} as const;

/** Chiavi `core` il cui testo è una proposta in attesa del design. */
export const corePending = [
  "result.status.pending",
  "result.status.available",
  "result.status.booked",
  "result.status.unavailable",
  "result.status.lost",
  "result.status.external",
  "result.status.conflict",
  "result.status.declined",
  "result.status.noAnswer",
  "calendar.selectedDays",
  "calendar.selectedDaysOne",
  "calendar.dayToggle",
  "calendar.selection.label",
  "calendar.selection.run",
  "calendar.selection.duration",
  "calendar.duration.h",
  "calendar.duration.min",
  "calendar.duration.hMin",
  "app.loading",
  "app.loadError",
  "page.soon",
  "admin.login",
  "admin.structures",
  "admin.structure",
  "admin.newStructure",
  "admin.report",
] as const;
