# Spec video promo «C'è Campo» — 1920×1080, 30 fps, ≈51 s (Trello #134)

Sceneggiatura, impaginazione e tempi decisi da un agente Fable (2026-12-15). Tutti i dati sono di fantasia.

## Scelte rispetto alla bozza
- La domanda al telefono segue il template reale `check.fallback_call` (`server/src/channels/templates.ts`): «Hai un campo da calcio a 5 libero <slot>?». Senza la data, così il video non invecchia.
- Il gestore nomina subito il campo nella risposta: la chiamata resta corta e fedele al prompt.
- Al telefono il Joker ringrazia e saluta soltanto: la prenotazione viene confermata solo in chat, come vuole il prompt dell'agente.
- «Da chiedere» compare come pill della card del risultato, poi diventa «Verifica in corso» con «Tentativo di chiamata n. 1», infine «Prenotato».

Struttura di fantasia «Polisportiva Tre Pioppi» (Novara, 3 km), Campo B, 60 €, codice #CC-7K4M.

## A) Sceneggiatura
Il titolo di ogni passo sta in alto nel pannello di destra, come un eyebrow: «● 01 TU CHIEDI».

### S1 — Apertura
- Logo «C'è Campo».
- Hero su tre righe: «Meno / organizzazione. / Più gioco.», con la terza riga nel colore d'accento.
- Niente didascalia, niente voce.

### S2 — Richiesta — «● 01 TU CHIEDI»
- Intestazione del telefono: «C'è Campo». Segnaposto del compositore: «Scrivi al Joker…».
- Bolla del giocatore, digitata nel compositore e poi inviata: «Calcetto giovedì alle 21, vicino a Novara».
- Bolla del Joker: «Ecco cosa cerco. Controlla e parto.»
- Card di riepilogo:
  - Titolo: «Prima di partire».
  - Righe: «Giovedì · 21:00–22:00»; «Calcio a 5 · 60 minuti · raggio 10 km»; «Come vuoi prenotare?» → «Automatica».
  - Bottone primario: «Avvia ricerca disponibilità» (etichetta reale della PWA).
- Tocco sul bottone, poi bolla del Joker: «Parto. Ti aggiorno qui.»
- Didascalia 1: «Scrivi al Joker cosa ti serve, / come a un amico.»
- Didascalia 2: «Lui riassume, tu controlli e dai il via.»

### S3 — Da chiedere — «● 02 IL JOKER CERCA»
- Card del risultato: «Polisportiva Tre Pioppi»; «Novara · 3 km · Calcio a 5 · 60 €»; pill «? Da chiedere».
- Bolla del Joker: «Il calendario dei Tre Pioppi non dice se giovedì è libero. Chiamo io la struttura.»
- La pill diventa «Verifica in corso», con la riga «Tentativo di chiamata n. 1» e la barra di avanzamento.
- Didascalia: «Se il calendario non lo dice, / il Joker chiama la struttura.»

### S4 — Chiamata — «● 03 IL JOKER CHIAMA»
- Sotto il gestore, la pill della chiamata: «Il Joker · C'è Campo» con un timer che parte da «00:00».
- Didascalia durante lo squillo: «Il telefono del gestore squilla.»

| # | Chi parla | Battuta | Didascalia |
|---|---|---|---|
| M0 | Gestore | «Pronto?» | uguale alla battuta |
| J1 | Il Joker | «Buongiorno, sono il Joker, l'assistente virtuale di C'è Campo. Hai un campo da calcio a 5 libero giovedì alle 21, fino alle 22?» | a) «Buongiorno, sono il Joker, / l'assistente virtuale di C'è Campo.» b) «Hai un campo da calcio a 5 libero / giovedì alle 21, fino alle 22?» |
| M1 | Gestore | «Sì, giovedì alle 21 il Campo B è libero.» | uguale alla battuta |
| J2 | Il Joker | «Perfetto, grazie. Buona giornata.» | uguale alla battuta |
| M2 | Gestore | «A voi, arrivederci.» | uguale alla battuta |

- Testo per la sintesi vocale: «calcio a cinque», «alle ventuno», «fino alle ventidue», «Campo Bi».
- La didascalia di J1 passa da a) a b) alla pausa tra le due frasi, verso il 45% dell'audio. Il punto esatto va trovato a orecchio.
- Le didascalie delle battute hanno l'etichetta di chi parla: «IL JOKER» o «GESTORE».

### S5 — Conferma — «● 04 CAMPO PRENOTATO»
- La pill della card del risultato diventa «Prenotato» e la barra scompare.
- Bolla del Joker: «Fatto: hai il Campo B ai Tre Pioppi, giovedì alle 21.»
- Card di conferma: pill «Prenotato»; codice grande «#CC-7K4M»; «Polisportiva Tre Pioppi · Campo B»; «Giovedì · 21:00–22:00»; «Calcio a 5 · 60 €».
- Chip che arriva sul gestore: «Prenotazione effettuata · #CC-7K4M».
- Didascalia 1: «La risposta arriva in chat: campo prenotato.»
- Didascalia 2: «Anche il gestore riceve l'avviso, / con lo stesso codice.»

### S6 — Chiusura
- «Ci vediamo in campo.»
- Sotto: «Web app · WhatsApp · Telegram · Telefono».
- Logo piccolo «C'è Campo».
- Niente didascalia.

## B) Impaginazione (1920×1080)
Margini di sicurezza: 96 px ai lati, 50 px sopra e sotto.

**Telefono**
- Cornice 480×980 a x=110, y=50, raggio 56, bordo 14.
- Schermo 452×952: intestazione 76, area chat 792 (padding laterale 20, spazio 14 tra gli elementi, ancorata in basso), compositore 84.
- La chat è disegnata alla dimensione del video, non scalata dalla PWA.

**Pannello di destra**
- x=680, y=50, 1144×800, raggio 40, fondo `#e9edde`.
- Titolo del passo a x+48, y+44.

**Nodi**
- Su una riga a y=400: giocatore (860,400) ⌀200; Joker (1252,400) ⌀232; gestore (1644,400) ⌀200.
- Etichette 56 px sotto i cerchi: «Tu», «Il Joker», «Il gestore».
- Linea tratteggiata tra i nodi: 2 px, `#d4dbcb`, tratto 4/10.

**Voli**
- Archi quadratici con picco 90 px sopra la linea, da bordo a bordo dei cerchi.
- S2: giocatore→Joker, chip messaggio.
- S3: Joker→gestore, chip «?».
- Inizio S4: Joker→gestore, chip cornetta.
- S5: gestore→Joker→giocatore, chip «✓» in due tratti; poi Joker→gestore, chip dell'avviso.

**Chiamata**
- Pill della chiamata 360×72, centrata in (1644,610).
- Forma d'onda di chi parla: 5 barre centrate a y=560 sotto il nodo che parla.

**Didascalie**
- Box centrato a x=1252, nella fascia y=880–1030; larghezza adattata al testo, massimo 1080.
- Padding 18×32, raggio 20, fondo `#123c2e` al 94%, testo bianco.
- Arial bold 38 px, interlinea 1.25, al massimo 2 righe, centrate.
- Etichetta di chi parla: Arial bold 20 px, maiuscolo, spaziatura 1 px, `#d4ef7c`.

**S1 e S6**
- A tutto schermo, con telefono e pannello nascosti.
- Titoli allineati a sinistra a x=160.

## C) Token
**Colori**
- Fondo `#f6f6ef`; testo `#15352b`; testo secondario `#52665d`.
- Primario `#123c2e`; lime `#d4ef7c`; accento `#718b3e`; pannello `#e9edde`.
- Bolle: Joker `#f8faef` con bordo 1 px `#d4dbcb`; giocatore `#e9edde`.
- Card bianca con bordo `#d4dbcb`.
- Pill: «Da chiedere» `#efe9da`/`#776138`; «Verifica in corso» `#e9edde`/`#40513b`; «Prenotato» `#e3efd4`/`#3a6745`.
- Barra di avanzamento: gradiente `#80a15c`→`#3a6745`, alta 6 px.
- Riaggancio `#992626`; corpo del telefono `#15352b`.
- In S4 il pannello sfuma a `#123c2e` in 400 ms: etichette bianche, tratteggio `#3a6745`, titolo del passo lime. In S5 torna `#e9edde`.

**Tipografia (Arial)**
- Hero: 132 px, spaziatura −6, interlinea 1.04.
- Logo: 44 bold.
- Riga dei canali: 34, `#52665d`.
- Titolo del passo: 22 bold, maiuscolo, `#52665d`.
- Etichette dei nodi: 28 bold.
- Intestazione del telefono: 26 bold.
- Bolle: 24, interlinea 1.45, padding 16×20, larghezza massima 88%.
- Card: titolo 26 bold, righe 22.
- Pill: 18 bold, padding 6×14, raggio 999.
- Codice: 40 bold, spaziatura 1.
- Bottone: alto 64, raggio 32, fondo `#123c2e`, testo bianco 22 bold.

**Raggi**
- Bolle 28, con l'angolo della coda a 7: in basso a sinistra per il Joker, in basso a destra per il giocatore.
- Card 28; chip 20.

**Icone** (SVG piatte, due colori, su cerchi pieni)
- Giocatore: cerchio `#d4ef7c`; testa tonda e maglia a maniche corte con collo a V, in `#123c2e`.
- Joker: cerchio `#123c2e`; cappello da giullare a tre punte con una pallina su ogni punta, sopra un viso a mezzaluna con due occhi a puntino, in `#d4ef7c`.
- Gestore: cerchio bianco con bordo 3 px `#123c2e`; busto con colletto in `#123c2e`; badge lime ⌀64 in basso a destra con un mini campo (rettangolo, linea di metà campo, cerchio centrale).
- Telefono del gestore (S4): rettangolo arrotondato 96×168, raggio 20, `#f6f6ef`, schermo lime con una cornetta scura.
- Chip di volo: 64×44, `#d4ef7c`, con un glifo scuro (tre puntini, «?», cornetta, «✓»). Il chip dell'avviso è 420×56, bianco, testo 20 bold.

**Animazioni**
- Easing di base `cubic-bezier(0.22,1,0.36,1)`; spring con `damping 18`, `stiffness 180`.
- Comparsa di bolle e card: opacità 0→1, translateY 24→0, scala 0.96→1, in 10 frame.
- Prima di ogni bolla del Joker, 14 frame di puntini di digitazione.
- Digitazione del giocatore: un carattere ogni 1.5 frame; all'invio il testo diventa una bolla in 8 frame.
- Scorrimento della chat: 14 frame ease-in-out, a partire da 2 frame prima del nuovo elemento.
- Tocco sul bottone: punto ⌀56 al 25% di `#123c2e` che cresce da 0 a 1 e sfuma in 8 frame; il bottone scala a 0.96 e torna in 6 frame.
- Cambio della pill: dissolvenza incrociata di 8 frame con un pop a 1.08.
- Volo: 22 frame per tratto, ease-in-out, rotazione ±6° lungo l'arco e 3 scie al 30/20/10%. All'arrivo il nodo pulsa a 1.08 per 8 frame e un anello lime si allarga di ⌀+60 e sfuma in 12 frame.
- Il gestore si trasforma nel telefono in 10 frame.
- Vibrazione: ±5° e ±6 px a 20 Hz, in raffiche da 0.8 s on e 0.4 s off, due volte; due archi lime pulsano ai lati ogni 12 frame.
- Risposta: cornetta verde ⌀72 `#3a6745` con spring e rotazione da 135° a 0°; la pill della chiamata sale di 16 px e compare in 10 frame; parte il timer; torna il busto del gestore.
- Chi parla: 5 barre 8×(12–56) px, spazio 6, lime, mosse dall'ampiezza dell'audio (`visualizeAudio`) o da seni a 3–5 Hz sfasati. Anello lime da 6 px sul nodo che parla; l'altro nodo scende al 60% di opacità.
- Riaggancio: la pill diventa `#992626` con la cornetta a 135° e il testo «Chiamata terminata» per 12 frame, poi si rimpicciolisce e sfuma in 8 frame.
- Cambio di didascalia: dissolvenza di 4 frame.
- Transizioni S1→S2 e S5→S6: fade di 12 frame con uno scorrimento di 40 px.

## D) Tempi (secondi)

| Scena | Inizio | Fine | Dettaglio |
|---|---|---|---|
| S1 | 0.0 | 3.5 | righe dell'hero sfalsate di 6 frame |
| S2 | 3.5 | 12.5 | digitazione 3.8–6.0; invio e volo 6.2; bolla 7.2; riepilogo 7.8; tocco 10.3; «Parto…» 11.0. Didascalie 3.8–7.5 e 7.7–12.3 |
| S3 | 12.5 | 17.5 | card 12.8; bolla 13.8; volo «?» 15.2; pill 16.2. Didascalia 13.0–17.3 |
| S4 | 17.5 | ≈39 | vedi sotto |
| S5 | fine S4 | +7.5 | volo ✓ 0.2–1.7; pill 1.8; bolla 2.4; card 3.2; volo dell'avviso 4.8. Didascalie 0.3–4.5 e 4.7–7.3 |
| S6 | fine S5 | +4.5 | ultimi 15 frame: dissolvenza sul fondo carta |

**S4, tempi relativi**
- 0–0.6: il pannello si scurisce, il gestore diventa telefono, vola il chip della cornetta.
- 0.6–3.0: squillo e vibrazione.
- 3.0–3.4: risposta.
- 3.5: M0.
- Le battute seguono una dopo l'altra, con pause di +0.3 prima di J1, +0.4 prima di M1, +0.3 prima di J2 e +0.2 prima di M2.
- +0.2: riaggancio (0.8 s); +0.3: fine scena.
- Le durate vengono da quelle reali dei file audio.
- Ogni didascalia resta dall'inizio della sua battuta alla fine + 0.2 s.

**Volume della musica**
- 0.5 nelle scene senza voci, 0.25 durante lo squillo, 0.10 sotto le voci.
- Rampe di 300 ms in discesa e 500 ms in salita.
- Dissolvenza negli ultimi 1.5 s.

## E) Effetti sonori (prompt per i sound effects di ElevenLabs)

| Effetto | Prompt | Durata |
|---|---|---|
| vibration | "Smartphone vibrating on a wooden table, single short buzz, close mic, dry" | 0.8 s |
| ring | "Soft modern smartphone ringtone, gentle marimba notes, one loop, clean" | 2.4 s |
| pop | "Soft UI notification pop, single short bubbly blip, warm, clean" | 0.3 s |
| whoosh | "Short light airy whoosh, quick message send swish, subtle, no bass" | 0.5 s |
| answer | "Phone call pick-up click, short soft connect tone" | 0.4 s |
| hangup | "Phone call end tone, two short descending soft beeps, clean digital" | 0.6 s |
| typing | "Soft smartphone keyboard typing, light taps, steady rhythm" | 2.2 s |
| success | "Bright short positive success chime, two rising notes, soft bell" | 0.8 s |

Volume degli effetti 0.35–0.5, sempre sotto le voci.

## F) Voci
- Joker: «Matteo» `MTgv1KRJpUnc34UMGTHK`, la stessa voce del telefono.
- Gestore: uomo tra 45 e 55 anni, voce calda e un po' roca, tono colloquiale e senza fretta.
  - Ricerca nella libreria delle voci, lingua italiana: «Italian male, middle-aged, warm, husky, conversational».
  - Impostazioni: stabilità ≈0.45, stile basso, velocità 1.0.
  - Filtro telefonico leggero sul solo gestore (passa-banda 300–3400 Hz, mix 60%), se si riesce a farlo.

## Musica
«Soccer Football» di The_Mountain, https://pixabay.com/it/music/intro-outro-soccer-football-562625/ (Licenza per i contenuti di Pixabay: uso commerciale gratuito, senza obbligo di citare l'autore; vietato distribuire il file da solo, per questo `public/music/` è fuori da git). Registrato con Content ID: su YouTube può arrivare un claim, da contestare con la licenza. Per un nuovo render scaricarlo in `video/public/music/soccer-football.mp3`.
