// Genera web/src/copy/generated.ts da docs/figma/copy.json. Uso: node tools/web/gen-copy.cjs
const fs = require("fs");
const copy = require("../../docs/figma/copy.json");

const NS = {
  1: "player.home", 2: "chat", 3: "search.recap", 4: "search.form", 5: "search.progress",
  6: "result.auto", 7: "result.fifo", 8: "result.manual", 9: "result.simultaneous", 10: "result.none",
  11: "search.change", 12: "history", 13: "gestore.check", 14: "gestore.yes", 15: "gestore.no",
  16: "gestore.external", 17: "conflict", 18: "gestore.home", 19: "gestore.release", 20: "gestore.booking",
  21: "gestore.notify", 22: "gestore.subscription", 23: "system.dedup", 24: "account", 25: "auth",
  26: "register", 27: "gestore.structure", 28: "gestore.revoke", 29: "prefs", 30: "result.immediate",
  31: "delegation.single", 32: "delegation.multi", 33: "delegation.recurring", 34: "gestore.channels",
  35: "gestore.call", 36: "gestore.calendar",
};

// Completamenti minimi delle voci troncate (TODO(copy:<id>)).
const DONE = {
  "31:281": "Puoi parlare con Orietta. Per inviare una prenotazione completa prima le verifiche.",
  "33:280": "Venerdì 23 ottobre alle 21. Prima Sporting Club, poi Olimpia.",
  "71:1245": "Demo interattiva · risposte simulate · nessuna prenotazione reale",
  "51:489": "Venerdì 30 ottobre · 21:00–22:30 Calcetto 5 · 90 minuti · raggio 10 km",
  "51:518": "Sono esclusi i campi che hai disattivato nel profilo. I prezzi sono quelli autorizzati.",
  "51:548": "Più veloce: potrei prenotare un campo meno preferito se si libera prima.",
  "51:553": "La seconda azione è esplicita: solo così cambia il profilo.",
  "51:641": "Disponibile non significa riservato. Le schede si aggiornano mentre arrivano le risposte.",
  "33:490": "La tua ricerca è conclusa. Le altre opzioni non possono più essere prenotate.",
  "51:698": "Disponibile, non riservato. Puoi decidere ora o più tardi.",
  "51:724": "Una risposta positiva non blocca il campo. L’ordine secondo cui confermate decide chi lo ottiene.",
  "34:413": "La nuova richiesta avrà un nuovo riepilogo da autorizzare.",
  "35:363": "Puoi rispondere anche a voce. Una risposta aggiorna tutte le ricerche interessate.",
  "35:401": "Puoi ancora ricevere prenotazioni esterne: comunicami subito ogni variazione.",
  "35:546": "Registra subito la variazione per mantenere aggiornate le ricerche dei giocatori.",
  "51:782": "Campo occupato da Stefano, prenotato al telefono alle 15:20.",
  "51:791": "Registrerò la segnalazione e impedirò nuove assegnazioni su questo slot.",
  "51:880": "Sporting Club · €100 → Olimpia · €90. Stesso giorno e orario.",
  "70:557": "Simulazione multicanale · nessun messaggio o chiamata reale",
  "52:529": "Se è tutto corretto non devi fare nulla. Segnala solo variazioni.",
  "52:588": "Sporting Club · Campo 5 Venerdì 30 ottobre · 21:00–22:30",
  "52:590": "Lo slot è stato assegnato. Se nel frattempo lo hai impegnato, segnalalo subito.",
  "52:606": "Sporting Club · Campo 5 Venerdì 30 ottobre · 21:00–22:30",
  "52:608": "Lo slot è stato assegnato. Se nel frattempo lo hai impegnato, segnalalo subito.",
  "37:617": "Una sola domanda anche se più giocatori cercano lo stesso slot.",
  "38:496": "Controlla la tua email. Se il link non è più valido, richiedine un altro.",
  "38:510": "Email o password non corrette. Riprova oppure recupera l’accesso.",
  "38:548": "Accetta termini e informativa privacy per creare l’account.",
  "38:602": "Email, telefono e identità verificati. Racconta a Orietta la tua prossima partita.",
  "71:1394": "L’indirizzo è condiviso da tutti i campi della struttura.",
  "52:769": "Dopo la revoca Orietta verificherà di nuovo la disponibilità.",
  "52:853": "Un campo escluso non verrà contattato né prenotato, anche se è libero.",
  "52:877": "Questa scelta vale per le prossime ricerche. Ogni richiesta può cambiarla.",
  "52:918": "Lista globale A, B, C, D → ricerca C, D. In scelta manuale la prima preferenza effettiva è C.",
  "52:968": "Scelta manuale · I Tigli è la prima preferenza effettiva",
  "52:999": "Questo slot è affidato a Orietta. Per te è un’alternativa.",
  "52:1032": "Stati distinguibili per testo e simbolo. Seleziona uno o più slot.",
  "52:1067": "Orietta potrà prenotarlo senza chiederti conferma. Prima verificherà che sia ancora libero.",
  "52:1097": "La delega è salvata e sincronizzata. Se è ancora libero, Orietta potrà prenotarlo.",
  "53:562": "Prima di prendere prenotazioni esterne sugli slot delegati, revoca la delega.",
  "53:633": "Il riepilogo prima del salvataggio distingue slot liberi e già occupati.",
  "53:672": "Le modifiche successive riguarderanno solo occorrenze future.",
  "53:786": "Se rispondi, la comunicazione è avvenuta. Nessuna presa visione richiesta.",
  "53:820": "Raggiunto il limite, l’evento passa alla gestione prevista.",
  "54:566": "Puoi selezionare le fasce dal calendario o dettarle a Orietta.",
  "54:660": "Campo 7 · 2 slot selezionati venerdì. L’evento esterno resta escluso.",
  "54:694": "2 slot selezionati. La prenotazione esterna rimane esclusa.",
  "54:699": "Focus visibile sul comando attivo. Anche frecce e pulsanti funzionano.",
};

const brand = (s) =>
  s.replace(/Orietta/gi, "{agentName}").replace(/C[’']È CAMPO/g, "{serviceName}").replace(/C[’']è Campo/gi, "{serviceName}").replace(/digital mop/gi, "{serviceName}");

const slug = (s) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\{(\w+)\}/g, "$1")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/, "") || "x";

const idn = (id) => id.split(":").map(Number);

// UC di appartenenza di ogni nodo: la sezione «UC NN» che lo contiene nel metadata.
const idToUc = require("./uc-of-nodes.cjs")();
let uc = 0;
const items = [];
for (const [id, e] of Object.entries(copy)) {
  if (e.source === "figma-annotation") {
    const m = /^(\d\d)\s\s/.exec(e.text);
    if (m) uc = Number(m[1]);
    continue;
  }
  if (id.startsWith("56:")) continue; // frame indice
  if (/^\d\d \/ /.test(e.text)) continue; // etichette delle Tavole
  if (id === "71:1270" || id === "71:1271") continue; // wordmark mockup
  uc = idToUc[id] ?? uc;
  const truncated = e.source === "figma-truncated";
  const text = truncated ? DONE[id] : e.text;
  if (!text) throw new Error("manca completamento " + id);
  items.push({ id, text, uc, truncated });
}

const CHROME = new Set(["{serviceName}", "CON {agentName}", "↑", "Testo e dettatura · stessa conversazione", "Prenota", "Storico", "Account", "Chat", "Calendario", "GESTORE", "Scrivi a {agentName}…", "MOCKUP · DATI DEMO"]);
for (let i = items.length - 1; i >= 0; i--) if (CHROME.has(brand(items[i].text.trim()))) items.splice(i, 1);

// unione delle righe spezzate (frame Sites)
const merged = [];
for (const it of items) {
  const prev = merged[merged.length - 1];
  const sites = /^7[01]:/.test(it.id);
  if (prev && sites && prev.uc === it.uc && !prev.truncated && !it.truncated) {
    const [pa, pb] = idn(prev.lastId);
    const [a, b] = idn(it.id);
    if (pa === a && b === pb + 1) {
      if (prev.text.endsWith(" ") || (/[a-zà-ú,]$/.test(prev.text) && /^[a-zà-ú↗]/.test(it.text))) {
        prev.text = (prev.text + it.text).replace(/ {2,}/g, " ");
        prev.lastId = it.id;
        continue;
      }
    }
    if (prev.text.endsWith(it.text) && it.text.length > 3) continue; // coda duplicata
  }
  merged.push({ ...it, lastId: it.id });
}

const used = {};
const out = {};
const pending = [];
for (const it of merged) {
  const ns = NS[it.uc] || "misc";
  const key = `${ns}.${slug(brand(it.text))}`;
  const bucket = (used[ns] ||= new Map());
  let k = key;
  let n = 2;
  while (bucket.has(k) && bucket.get(k) !== it.text) k = `${key}-${n++}`;
  if (bucket.has(k)) continue; // stesso testo nello stesso scope
  bucket.set(k, it.text);
  out[k] = brand(it.text.trim());
  if (it.truncated) pending.push([k, it.id]);
}

// Voci del design che servivano solo agli strumenti demo, rimossi (il resto del testo visibile non cambia).
const REMOVED = [
  "chat.demo-interattiva-risposte-simulate-n",
  "account.esplora-il-prototipo",
  "account.registrazione",
  "account.modalita-gestore",
  "account.admin",
  "history.esiti-della-sessione-demo",
  "gestore.home.esplora-registrazione-demo",
  "gestore.home.nuova-registrazione-gestore",
  "gestore.home.passa-al-giocatore",
  "gestore.home.telefono-verificato-alla-registrazio",
  "gestore.structure.demo-usa-dati-fittizi-non-verra-invi",
  "gestore.structure.verifica-dimostrativa-nessun-invio-r",
  "gestore.home.simulazione-multicanale-nessun-messa",
  "gestore.subscription.esplora-gli-stati-demo",
  "gestore.subscription.stato-del-servizio",
  "gestore.subscription.questa-selezione-simula-gli-stati-no",
  "gestore.subscription.attiva-la-prova-demo",
  "action.usa-una-passkey", // passkey tolta dal prodotto (2026-11-06)
];

// Etichette dei pulsanti: sono i nomi delle istanze «Action / …» nell outline.
const outline = fs.readFileSync(__dirname + "/../../docs/figma/outline-29-223.txt", "utf8");
for (const m of new Set([...outline.matchAll(/^\s*I Action \/ (.+?)\s*(?:\[|$)/gm)].map((x) => x[1]))) {
  out["action." + slug(brand(m))] = brand(m);
}

// Dopo l outline, così REMOVED copre anche le etichette dei pulsanti.
for (const k of REMOVED) delete out[k];
for (let i = pending.length - 1; i >= 0; i--) if (REMOVED.includes(pending[i][0])) pending.splice(i, 1);

let ts = "// GENERATO da tools/web/gen-copy.cjs a partire da docs/figma/copy.json. Non modificare a mano.\n";
ts += "export const generated = {\n";
const pk = new Map(pending);
for (const [k, v] of Object.entries(out)) {
  ts += `  ${JSON.stringify(k)}: ${JSON.stringify(v)},${pk.has(k) ? ` // TODO(copy:${pk.get(k)})` : ""}\n`;
}
ts += "} as const;\n\n";
ts += `/** Chiavi completate a mano (voci troncate nel metadata Figma). */\nexport const generatedPending = [\n${pending.map(([k]) => `  ${JSON.stringify(k)},`).join("\n")}\n] as const;\n`;
fs.writeFileSync(__dirname + "/../../web/src/copy/generated.ts", ts);
console.log(Object.keys(out).length, "chiavi;", pending.length, "pending");
