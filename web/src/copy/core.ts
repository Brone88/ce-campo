/**
 * Chiavi semantiche usate dai componenti condivisi. I valori sono il testo del design
 * (docs/figma/copy.json, outline-29-223.txt); `{agentName}` e `{serviceName}` si
 * interpolano a runtime da GET /api/config.
 */
export const core = {
  // Intestazione (UC01 «Intestazione»). Il design scrive il wordmark in minuscolo e
  // «CON …» in maiuscolo: la resa è affidata a text-transform nel CSS.
  "app.title": "{serviceName}",
  "app.wordmark": "{serviceName}",
  "app.withAgent": "CON {agentName}",
  "header.gestore": "GESTORE",

  // Navigazione mobile persistente
  "nav.player.book": "Prenota",
  "nav.player.history": "Storico",
  "nav.player.account": "Account",
  "nav.gestore.chat": "Chat",
  "nav.gestore.calendar": "Calendario",
  "nav.gestore.account": "Account",

  // Composer
  "composer.placeholder": "Scrivi a {agentName}…",
  "composer.placeholderInfo": "Chiedi informazioni a {agentName}…",
  "composer.send": "↑",
  "composer.note": "Testo e dettatura · stessa conversazione",
  "composer.mic": "Detta a {agentName}", // etichetta accessibile del pulsante microfono
  "composer.sendLabel": "Scrivi a {agentName}", // etichetta accessibile del pulsante ↑

  // Modalità prenotazione (UC03, UC29)
  "mode.title": "Come vuoi prenotare?",
  "mode.auto": "Automatica",
  "mode.manual": "Scelta manuale",
  "mode.autoHelp":
    "Prenoto automaticamente la prima preferenza della ricerca. Per le alternative prenoto solo quando confermi.",

  // Stati della card Risultato (docs/01 «Componenti e stati nel Figma»).
  // Le etichette di stato non sono nel metadata dei symbol 29:252–29:276.
  "result.status.pending": "Verifica in corso", // TODO(copy:29:252)
  "result.status.available": "Disponibile, non riservato", // TODO(copy:29:256)
  "result.status.booked": "Prenotato", // TODO(copy:29:260)
  "result.status.unavailable": "Non disponibile", // TODO(copy:29:264)
  "result.status.lost": "Assegnato ad altri", // TODO(copy:29:268)
  "result.status.external": "Occupazione esterna", // TODO(copy:29:272)
  "result.status.conflict": "Conflitto", // TODO(copy:29:276)

  // Calendario: legenda a 7 stati (UC18 / UC36)
  "calendar.legend.unknown": "… Da verificare",
  "calendar.legend.verified": "✓ Verificato",
  "calendar.legend.delegated": "✦ Affidato a {agentName}",
  "calendar.legend.service": "● {serviceName}",
  "calendar.legend.external": "↗ Esterno",
  "calendar.legend.closed": "× Chiuso",
  "calendar.legend.conflict": "! Conflitto",
  "calendar.view.day": "Giorno",
  "calendar.view.week": "Settimana",
  "calendar.selected": "{n} slot selezionati",
  "calendar.hint": "Seleziona uno o più slot. Puoi anche descrivere una fascia nella chat.",
  "calendar.label": "Calendario della struttura",
  "calendar.hours": "Ore",
  "calendar.selectedGlyph": "☑",

  // Dialog / Toast
  "ui.close": "×",
  "ui.closeLabel": "Chiudi", // etichetta accessibile
  "ui.dismiss": "Chiudi", // etichetta accessibile

  // Stati di caricamento della configurazione (non presenti nel design)
  "app.loading": "Caricamento…", // TODO(copy:app.loading)
  "app.loadError": "Impossibile caricare la configurazione.", // TODO(copy:app.loadError)

  // Pagine segnaposto: titoli delle route che non hanno un frame dedicato
  "page.soon": "In arrivo", // TODO(copy:page.soon)

  // Admin: titoli delle route (frame non presenti nel Figma «Flusso 2026»; vedi docs/06-admin.md)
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
  "app.loading",
  "app.loadError",
  "page.soon",
  "admin.login",
  "admin.structures",
  "admin.structure",
  "admin.newStructure",
  "admin.report",
] as const;
