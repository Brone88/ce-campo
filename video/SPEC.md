# Due video (Trello #138): Gestore e Giocatore

> Questa sezione prevale su tutto il resto del file. Il video unico «v4 Chi delega» qui sotto è **storico** (la composizione `Promo` non esiste più). Sceneggiature: SCENEGGIATURA-gestore (con «Revisione registro») e SCENEGGIATURA-giocatore (Fable, decisioni dell'utente in testa a ciascuna). Tutti i dati sono di fantasia. Nessun testo a video dice che le richieste sono anonime.

## Struttura del codice
- Un progetto, due composizioni in `Root.tsx`: `PromoGiocatore` (≈ 80 s, `cecampo-promo.mp4/.jpg`) e `PromoGestore` (≈ 124 s, `cecampo-gestori.mp4/.jpg`), 1920×1080, 30 fps, durata da `calculateMetadata` (durate vere delle voci).
- `src/script-common.ts`: formato, `VOICES`, `LINES` (con la nuova `J2p`), `SFX` (con il nuovo `pen`), testi dell'app comuni, tipi di scena. `src/script-giocatore.ts` e `src/script-gestore.ts`: testi e tempi propri di ciascun video (nessun testo né tempo nei componenti).
- Pezzi condivisi in `components/`: `Opening`, `Closing`, `Caption` (posizione parametrica), `StepTitles`, `Flight` (mappa dei nodi parametrica), `Actors`, `Overlays` (`ScenePill`, `MoneyRain`), `SpeakingBars`, `PhoneFrame` (scala). Specifici: `giocatore/` (Stage, Call) e `gestore/` (Stage, LedgerPanel, GestoreScreen).
- Voci: solo `J2p` nuova («Perfetto, allora lo prenoto. Buona giornata.», Matteo, eleven_v4_turbo). Effetti: solo `pen` nuovo. Musica: stessa traccia (gitignored) con dissoluzione finale di 2 s.

## Giocatore (≈ 80 s)
- Gestore, Notifiche (Trello #141): le prenotazioni di C'è Campo mostrano **il nome del giocatore** davanti al sottotitolo, «Nome Cognome · 7 gennaio · 21:00–22:30» (`withName` in `NotificationsList.tsx`); nomi di fantasia in `TEXT.notif.rows`. Gli schermi del gestore non sono più «senza nomi» nelle prenotazioni; le verifiche di disponibilità restano senza nome del giocatore.
- **S5w «05 ANCHE DA WHATSAPP» (Trello #144)**, 15,7 s fra S5 e la chiusura (`S5W_AT` / `tl.wa` in `script-giocatore.ts`; nessun tempo prima di `S5.to` cambia, la locandina è il fotogramma 1740: carta di conferma con codice e orario e didascalia intera). Il telefono passa dalla chat dell'app alla schermata **Canali** (`app-ui/ChannelsScreen.tsx`, componenti veri della PWA con testi da `TEXT.channelsScreen`; card WhatsApp «Collegato · ✓ Canale principale» evidenziata, con il glifo WhatsApp accanto al titolo della card (scostamento: la PWA vera non lo ha; serve al riconoscimento); lede «Scegli il tuo canale principale per gli aggiornamenti.»; badge WhatsApp sul disco «Tu», in alto a sinistra perché i voli arrivano da destra), poi entra una **chat in stile WhatsApp** (`giocatore/WaChat.tsx`, colori `WA` in `theme.ts`, solo il glifo `ChannelGlyph`, nessun marchio): «Calcetto martedì alle 20?», riepilogo «Prima di partire» in testo, «Sì», «Sto verificando…», «Campo prenotato! #CC-9T2R…». La conversazione scorre allineando il bordo alto a un elemento (nessuna bolla tagliata). Sul pannello: volo `wa` da «Tu» al Joker, tre voli piccoli (muti) ai gestori, «✓» Tre Pioppi → Joker → «Tu». Didascalie `cw1`–`cw3`. Suoni esistenti (`pop`, `whoosh`, `typing`, `message`, `tap`, `success`), i voli `small` non hanno `whoosh`. Barra di stato del telefono estratta in `StatusBar` (`app-ui/Home.tsx`).
Stessa impaginazione del video di prima (telefono a sinistra, pannello a destra) ridotta al solo flusso della prenotazione. Tempi in `script-giocatore.ts`: S1 0–3,5; S1b –12; S2 –28; S3 –36 (gestori compaiono a S3+0,5, richieste a +2,0, «Richiesta ricevuta» all'arrivo, tocco della Roggia a +5,4: «Occupato» + «✕», titolo «03 I GESTORI RISPONDONO», card della Roggia «Non disponibile» a +6,3); S4 chiamata già iniziata (timer da 00:07, solo J1b, M1, J2p); S5 8 s («04 PRENOTATO»); S6 4,5 s. Le pill di stato stanno a destra del disco del gestore (x 1560). Niente registro, niente ricorrenza, niente pioggia.
Scostamenti: `flightNo` parte a tapNo+0,1 e «Non disponibile» a +6,3 (la sceneggiatura dice 0:33,4 e 0:34,2); didascalie tre decimi sotto regola lasciate come approvate; l'etichetta «Tre Pioppi» è 12 px più in basso per non toccare il telefono.

## Gestore (≈ 124 s, Trello #139-#140)
- **S0 «Il vecchio modo»** (3,5–≈27,3 s, #140) a tutto schermo, e solo lì (`LedgerPanel`: pannello crema x 60–1860, y 24–886). Tempi derivati dalle durate vere di P0 e A0 (`ledger` in `script-gestore.ts`). Sequenza: cornice vuota col **registro chiuso** (`ClosedBook`: copertina rigida in tela scura, costa con filetti dorati, taglio delle pagine, elastico, etichetta «REGISTRO / PRENOTAZIONI» (senza anno, testo in `TEXT.ledger.book`), penna sul piatto, 300×236 px); squilla un telefono (`ring`, alone che pulsa); il giocatore parla (**P0** «Pronto? C'è campo giovedì alle 21?», voce «Lorenzo - Youthful, Expressive & Inspiring», `DTGwzA4YLrWB1FAT6Uas`, «cecampo-promo-giocatore»; didascalia GIOCATORE); passi di corsa (`run`, 2,0 s); L'Airone entra **di corsa da fuori cornice** (da sinistra, 1,8 s, rimbalzi dei passi, dissolvenza e scala), poi resta fermo ~3 s col **fiatone** (`pant` 3,0 s, tagliato prima della voce: nessun fiatone sotto una battuta; torace che si alza e abbassa, bocca che si apre e chiude, sudore con un solo ciclo da 0,9 s); poi risponde a voce senza fiato (**A0** «Ehm… aspetta che ci guardo.», tts «[out of breath] Ehm… aspetta che ci guardo.», voce «Marco - Friendly, Calm and Warm», `GcAgjAjkhWsmUd4GlPiv`, «cecampo-promo-airone», 2,93 s; didascalia L'AIRONE «Aspetta che ci guardo.»; trascrizione STT «[sospira] Aspetta che ci guardo.»: il tag non viene pronunciato); il registro si apre (la copertina si chiude su sé stessa, il libro aperto si allarga) e sfoglia (`pen`) mormorando due volte (**A1** «Mmmm…» 1,23 s e **A2** «Mmm… vediamo…» 2,19 s, stessa voce, senza didascalia, bocca che si muove, musica a 0,3); arrivano altre tre richieste e sotto ciascun messaggio, una alla volta, la **risposta de L'Airone** (fumetto verdino più piccolo: «Un attimo che controllo.», «Non sono in sede al momento.», «Aspetta che guardo sul registro.», «Ti faccio sapere.», suono `message` 0,18); «N giocatori in attesa» sotto i presenti (y 712); dopo l'attesa due giocatori si girano e se ne vanno, L'Airone diventa triste; dissolvenza di 0,6 s. Poi non torna più (niente S4e, niente colonna a sinistra, niente sguardo finale). Musica a 0,2 da squillo a fine A0.
- Scena principale (S1b→S5): telefono della Roggia (x 96, scala 0,9), colonna del Joker larga 864 px (x 528–1392, Joker in (960,330)), telefono dei Tre Pioppi (x 1392). Sopra il Joker, sempre, il flusso «Richieste dei giocatori» (`Requests` in `Stage.tsx`): corsia sinistra (Roggia: date varie, bianche, con «…», «✓», «✕») e destra (Tre Pioppi: sempre giovedì 21:00, lime «✓» = prenotato senza chiedere), tre pillole per corsia; la prima richiesta (gio 7) entra al centro e si sdoppia; i giovedì del montaggio non hanno voli ma un impulso lungo la linea Joker → Tre Pioppi (`pulses`). Tabella `requests` in `script-gestore.ts`. Tempi: `s2(x)` per S1b/S2, `o5(x)` = `o(x − 5)` per S5 (S4e tolta).
- Schermi veri dentro un **iframe da 390×821 px** (`app-ui/Viewport.tsx`): le media query della PWA (da 1024 px, barra laterale del gestore) leggono la larghezza dell'iframe, non quella del video. Gli stili si copiano nell'iframe; il contenuto è un portale React. Calendario con `zoom: 0,9` per far stare 18:00–22:30 sopra il campo di testo (la sceneggiatura segnalava ≈ 760 px su 821).
- Importati da `web/src`: `Screen`, `AppHeader variant="gestore"`, `Bell` (con numero), `BottomNav variant="gestore"`, `Composer`, `CalendarCells` (con `CalendarLegend`), `SelectionBar`, `ActionButton`, `FieldBox/FieldInput`, `Row`, `Icon`, `formatMonthDay`, classi di `Gestore/Page/Dialog/Toast.module.css`. **Replicati** (hook/query/`<dialog>`): guscio del dialog «Verifica disponibilità» con i passi `ask` e `busy` di `CheckAnswer`, toast, barra della settimana e griglia di `Calendar.tsx`, pagina `Notifiche` (`NotificationsList`); schermate di chiamata generiche.
- Tempi: tutto dopo la chiamata è `o(x)` = fine chiamata + (x − 62,0) della sceneggiatura; con le voci vere la chiamata finisce a ≈ 62,0 s e il totale del gestore è ≈ 124 s (S0 ≈ 24 s). Eventi del calendario in tabelle (`roggiaEv`, `pioppiEv`, `dialogs`, `toasts`, `tags`, `queue`, `bell*`) in `script-gestore.ts`.
- Cartellini di cella dentro lo schermo, sopra la cella, con punta; «Senza chiedere» come pill sopra il cartellino. Il cambio di settimana è netto (nessuna dissolvenza incrociata). Il «dito» è un cerchio semitrasparente.
- Ritocchi #139 (revisione): didascalia «GIOCATORE» per P0; il telefono si vede già dallo squillo; tempi di S0 derivati dalla durata vera di P0 (`runAt` = fine voce + 0,25 s); musica abbassata a 0,2 su squillo e voce; fruscio delle pagine limitato a S0; conteggio «N giocatori in attesa» sincronizzato con i fumetti e centrato sotto i presenti; il dialog della Roggia sparisce di netto (nessuna dissolvenza sopra il calendario); Notifiche mostra le ultime tre prenotazioni (11, 18, 25 feb); la pillola «gio 7» dei Tre Pioppi esce prima della prima lime; `pop` come flag di `ReqDef`.
- Scostamenti: avvisi di prenotazione dei Tre Pioppi solo nell'app (accettato); `zoom` 0,9; cambio settimana senza dissolvenza; in S0 il primo giocatore è al telefono; i due giocatori che se ne vanno non hanno scritta (lo dice la didascalia); il gruppo non scivola di 40 px; la locandina è il fotogramma 2671 (≈ 89,0 s: stesso istante, gio 14 lime; S0 dura ≈ 23,6 s).
- Ritocchi finali (#138): con la barra della selezione la griglia scorre in su (150 px in 0,4 s) e l'intero intervallo fino alle 22:30 resta sopra la barra; i cartellini di «Dom 10» e «Mar 12» stanno **sotto** il blocco (`below`, `rows`) e dentro la griglia (mai sulla colonna «Ore»); toast sotto la barra della settimana (copre solo la legenda) e finito prima che si apra il dialog successivo; titolo del dialog con spazi non separabili; fumetto del secondo giocatore a 190 px; «Risposte date» fuori dall'attenuazione (leggibile sul fondo scuro); Notifiche mostra al massimo `TEXT.notif.fit` (3) righe intere; occupazioni «↗» dei Tre Pioppi ripetute sulle 8 settimane; sguardo de L'Airone alle 104,3 s (testa girata a destra, alzata, tenuta fino alla fine di S5); geometria misurata rispetto al contenitore dell'app (indipendente dalla pillola); `pen` una sola volta; costanti temporali (`roggiaFlipTap`, `music`, `noAsk`, `roggiaNoAsk`) in `script-gestore.ts`.
- Locandina del gestore: fotogramma 2671 (≈ 89,0 s: giovedì 14 prenotato da solo, «Senza chiedere», «+2 partite», didascalia intera). Il calendario mostra una sola settimana per volta, quindi non esiste un fotogramma con più giovedì pieni. Script: `npm run render:gestore`, `npm run still:gestore`.


---

# (storico) Spec video promo «C'è Campo» — v4 «Chi delega» (Trello #137), 1920×1080, 30 fps, ≈140 s

> **Questa sezione prevale su tutto il resto del file.** Le sezioni sotto (v2, delta «Il giovedì lo gestisce il Joker», calendario, «Ritmo») restano come storico e come descrizione dei componenti non toccati; dove una riga è superata c'è la nota «(sostituito dalla v4)». Sceneggiatura di partenza: «SCENEGGIATURA-delega» (Fable), con le decisioni dell'utente sotto. Tutti i dati sono di fantasia.

## v4 — Idea
Il confronto è sempre «rispondere ogni volta» contro «averlo detto una volta», mai un canale contro un altro. Oggi nessuno ha delegato: il Joker chiede a tre strutture, ognuna sul canale che ha scelto; la Roggia (WhatsApp) dice no, l'Airone (Telegram) ha letto ma sfoglia il registro, i Tre Pioppi (telefono) dicono sì e delegano i giovedì. Nei giovedì dopo ai Tre Pioppi le prenotazioni arrivano da sole; alle altre due strutture le richieste continuano ad arrivare una per volta; la Roggia risponde a ognuna (e prende partite), l'Airone resta indietro. Nel finale la Roggia delega su WhatsApp.

## v4 — Decisioni dell'utente sui punti aperti
1. Resta «04 IL GESTORE DELEGA» (linguaggio da promo; a schermo il meccanismo è sempre «Disponibile»).
2. Resta il finale S5g con la Roggia che delega su WhatsApp, didascalia «Basta dirlo al Joker una volta, / sul canale che preferisci.». Flusso scritto vero (`server/src/agent/commands.ts proposeOpen`, `copy.ts openCopy`): il gestore scrive «Il martedì alle 20 pensaci tu, fino a fine marzo.»; il Joker risponde con la scheda «Campo 1» e la riga `ruleLine` «mar · 20:00–21:30 · dal 12 gen al 31 mar 2027» (la riga «Ore da segnare disponibili», «Esclusi», «La ricorrenza non si rinnova da sola» e l'info «può prenotare… senza chiederti conferma» sono omesse per spazio), bottoni «Conferma disponibilità» / «Annulla»; il gestore conferma con un «Sì» scritto (il server accetta anche il tocco sul bottone). Poi il chip «Ogni mar · 20:00–21:30 · fino al 31/3» e il viso sorridente.
3. **Scostamento dalla sceneggiatura (punto 4):** durante il montaggio il Joker **telefona davvero** all'Airone (fallback reale) ma il gestore **rifiuta** la chiamata perché sommerso di notifiche. Squillo ~1 s, poi «Chiamata rifiutata» tenuta 2,1 s, senza voce, in una finestra in cui non cambia nessun altro contatore (la chiamata sta dopo l'ultima prenotazione e prima della pioggia).
4. Resta il «+2 partite» della Roggia.
5. Accettati: «Senza chiedere» (pillola e didascalia, al posto di «Senza chiamare», con un ✓ al posto della cornetta barrata); via il trombone `wah` (resta il fruscio delle pagine; l'effetto non è più in `SFX`); «3 richieste in attesa» al posto di «Partita persa»; primo sì solo «+1 partita» con viso neutro e senza pioggia; titoli dei passi «01 DICI LA PARTITA», «02 IL JOKER CHIEDE AI CAMPI», «03 I GESTORI RISPONDONO», «04 IL GESTORE DELEGA», «05 I GIOVEDÌ DOPO»; spariti «IL PRIMO SÌ VINCE» e «chi risponde per primo si prende la partita». Nessuna voce rigenerata (`LINES`, `LINE_ORDER`, `GAPS` invariati).

## v4 — Scene (S1, S1b, S2, S6 invariate)
- **S3 (02 → 03).** Come prima (tre card «Verifica in corso», voli insieme, messaggio sulle card di WhatsApp e Telegram, squillo ai Tre Pioppi). Didascalie: «Il Joker chiede a tre strutture insieme: / ognuno riceve la richiesta dove preferisce.» e «La Roggia risponde con un tocco: occupato.». Il titolo passa a «03 I GESTORI RISPONDONO» al tocco della Roggia (`s3.tapNo`). L'Airone: a `s3.read` il puntino «non letto» diventa il tag scuro **«Letto»** (occhio + testo) sull'angolo della card; con il libro mastro compare, sul bordo basso della card, la pill **«Controlla sul registro»** (`s3.registryTag`). Il tag «Letto» sfuma quando la card dell'Airone si spegne (`airUnavail`); la pill resta fino a `montageFrom`.
- **S4.** Il titolo cambia a «04 IL GESTORE DELEGA» all'inizio di M1b (`line.M1b.start`), anche sul pannello scuro. I titoli sono tutti in `StepTitles` (`tl.steps`), lime sul pannello scuro.
- **S5a.** Tre Pioppi «Prenotato», Airone «Non disponibile» (card spenta), conferma in chat, avviso al gestore; sale **«+1 partita»** (`plusFrom`). Viso **neutro**, niente pioggia, `success` a 0.3. Didascalia unica «Tre Pioppi ha detto sì: il campo è prenotato. / A te la conferma in chat, al gestore l'avviso.».
- **S5b (05 I GIOVEDÌ DOPO).** Calendario dei nove giovedì e prima prenotazione spiegata come prima, con didascalie «Il Campo B ora è disponibile ogni giovedì.», «Un altro giocatore chiede il giovedì dopo.», «Il campo è disponibile: il Joker prenota subito, / senza chiedere niente al gestore.». Telefono e «Tu» al 60% fino alla fine di S5; le righe della Roggia e dell'Airone restano ferme e attenuate (55%) fino a `othersFrom`. Il primo sorriso del gestore è all'arrivo dell'avviso della prima prenotazione automatica (`exNotice`), insieme a «+2 partite». La pillola «Senza chiedere» sfuma a `othersFrom`.
- **S5c (`othersFrom`).** Le righe tornano piene. Alla **Roggia** arriva una nuova richiesta (volo `wa` a scala 0.7), card con bollino «1»; lui tocca «Sì, libero» e la «✓» torna al Joker; **«+1 partita»** (pill lime, 18 px) a sinistra del nodo e **«Risposte date: 1»** sopra il nodo. All'**Airone** arriva una richiesta (bollino «1», nessun tocco, passo del registro). Didascalia «Alle altre strutture, intanto, / ogni richiesta aspetta una risposta.».
- **S5d.** Tre cose insieme. *Tre Pioppi*: sette prenotazioni sempre più veloci (`landings`), cartellino da «+3» a «+9 partite», sorriso che cresce. *La Roggia*: richieste ogni ~2 s (`PARALLEL_AT.roggia`): sì, no, sì, e una quarta (martedì 12 gennaio) che resta da toccare; contatori «+2 partite» e «Risposte date: 3». *L'Airone*: richieste in pila (bollino 2, 3; bordi dei messaggi sotto la card). La **chiamata rifiutata** è un momento a sé dopo l'ultima prenotazione (`PARALLEL_AT.call`, 34.5–38.3): volo cornetta piccolo, poi nella fascia a sinistra del nodo il banner 262×72 «Il Joker / C'è Campo» (testo 22 px) con rosso e verde che vibra, tre notifiche neutre (punto grigio + barrette, nessun glifo di canale) che si accumulano sotto e un conteggio rosso sull'angolo del banner (non sul badge del canale) da 3 a 9; tocco sul rosso, il banner diventa rosso «Chiamata rifiutata» (21 px) e resta 2,1 s prima di sfumare. Nessuna didascalia in quel tratto. Sudore ogni 0.6 s nella finestra. Didascalia «Ai Tre Pioppi le prenotazioni arrivano da sole, / un giovedì dopo l'altro.» (fino a poco dopo l'ultima prenotazione).
- **S5e (dopo la chiamata).** Pioggia di 3 s solo sui Tre Pioppi, «+9 partite», sorriso al massimo; poi (`fadeEnd`) torna `smile1`. La Roggia resta serena a schermo con «+2 partite». Didascalia «Chi affida il calendario al Joker / non deve più rispondere a ogni richiesta.».
- **S5f.** Il viso dell'Airone diventa triste, la card (bollino «3») si spegne, etichetta **«3 richieste in attesa»**, pagine più lente. Didascalia «Sul registro di carta, intanto, / le richieste restano in attesa.».
- **S5g.** La card della Roggia diventa la chat WhatsApp descritta sopra (messaggio → scheda con «Conferma disponibilità» → «Sì»); «Risposte date» sparisce, compare il chip verde su due righe a sinistra del nodo (x 1023–1245, y 98–150) e la Roggia sorride (`smile2`). Il chip, il calendario e il cartellino «+9 partite» dei Tre Pioppi restano fino alla fine.

## v4 — Layout aggiunto (rispetta l'avvertenza della sceneggiatura sulla riga della Roggia)
- Card delle richieste: come `MsgCard` (x 1436, 348 px, centrata sulla riga) con riga «Quando» datata (formato `formatSlot` completo, può andare su due righe: card alta ~248 px); le card di richiesta dell'Airone sono centrate su y 708 per non toccare il calendario (ultima riga y 514–568). La nuova card sostituisce la precedente (dissolvenza di 2 frame sotto la nuova).
- **Cartellino «+N partite» dei Tre Pioppi: ora in (1330, 586) sotto la sua etichetta** (prima stava sotto «La Roggia» e si confondeva con la nuova etichetta della Roggia); pioggia invariata (x 1236–1426, y 368–534).
- La Roggia: «+N partite» centrato in (1172, 186), «Risposte date: n» in (1330, 96), chip della ricorrenza a (1023, 98) 222×52; niente sotto la card (il chip dei Tre Pioppi è a y 336–380).
- Airone: nodo a y 690 (era 700), libro in (1330, 752), etichetta a y 800 (bottom ≈ 825, anche da triste); banner della chiamata 262×72 in (1114, 706), notifiche 262×24 a y 752/781/810, conteggio rosso ⌀36 sull'angolo alto a destra del banner; «3 richieste in attesa» in (1130, 762). Le caselle del calendario nascono sul posto (scala + dissolvenza, ogni 4 frame) e i voli veloci degli avatar curvano verso il basso (non toccano «Altri giocatori»).
- «Controlla sul registro»: pill centrata in (1610, 818), 13 px sotto i bottoni della card dell'Airone.

## v4 — Tempi (offset da T = inizio S5; tutto in `S5_AT`, `PARALLEL_AT`, `buildTimeline`)
`checkOut` 0.5 · `booked` 2.1 · `airUnavail` 3.4 · `joker4` 4.6 · `confirm` 6.4 · `noticeFlight` 7.4 (avviso a +FLIGHT_S) · `plusFrom` 8.6 · `montageFrom` 9.5 · `exAvatar` 13.7 · `exAsk` 15.5 · `exFly` 17.4 · `landings[0]` 20.0 · `exNoCall` 21.5 · `exMirrorEnd` 22.4 · `othersFrom` 24.0 · `landings[1..7]` 29.6 / 30.8 / 31.8 / 32.6 / 33.25 / 33.75 / 34.15 · `rainFrom/rainTo` 38.7 / 41.7 · `sad` 43.9 · `waitingLabel` 44.1 · `recMsg` 48.6 · `recPropose` 49.9 · `recYes` 51.2 · `recChip` 51.6 · `length` 54.6. Richieste Roggia (partenza del volo): 24.1 (sì, venerdì 8 gen), 28.7 (no, sabato 9), 30.7 (sì, giovedì 14 gen 19:00), 32.9 (in sospeso, martedì 12 gen); tocco ~1.3 s dopo l'arrivo; Airone 26.7, 29.1, 30.2; chiamata: volo 34.5, tocco sul rosso 36.2, fine 38.3. Totale ≈ 139,7 s (S5 54.6 s, S4 ≈ 41 s).
- Didascalie: ognuna resta almeno ~2 s + 0.04 s a carattere (regola «Ritmo»); `c5a` T+2.6 → `montageFrom`−0.4; `c5m1` da `montageFrom`+0.6 (3.8 s); `c5m2` agganciata a `exAvatar`, `c5m3` da `exAvatar`+5.1 a `othersFrom`; `c5n` da `othersFrom`+0.3 (4.6 s); `c5m4` da `landings[1]`−0.4 a `landings[7]`+0.8; `c5f` da `rainFrom` a `sad`−0.3; `c5c` da `sad`−0.1 a `recMsg`−0.2 (4.6 s); `c5g` da `recMsg`+0.2 a fine S5−0.4.
- Suoni: `message` 0.25 alle richieste parallele e ai messaggi di S5g, `tap` 0.3 ai tocchi della Roggia e al rifiuto, `vibration` 0.2 alla chiamata all'Airone (la seconda tagliata al rifiuto), **`decline`** (nuovo, «Phone call declined, short two-tone busy beep, clean digital», 0.6 s) a 0.35 al rifiuto; `success` a 0.3; niente `whoosh` sui voli piccoli. Fruscio: pieno (0.32) in S5f, 0.2 in S5g (`recMsg`), poi 0.32 in S6. Musica 0.4 da `montageFrom` a `rainFrom` come prima.
- Nuovi componenti: `components/Requests.tsx` (`RequestCards`, `RoggiaTags`, `RejectedCall`, `WaDelegation`), `ScenePill` e `MsgCard` esteso (`Overlays.tsx`), `StepTitles` (`StepTitle.tsx`); `FlightDef.small`; `TEXT.requests`, `TEXT.roggiaRec`, `TEXT.tags.{read,ledger,replies,waiting}`, `TEXT.call.rejected`.

---

# (storico) Spec video promo «C'è Campo» v2 + ricorrenza — 1920×1080, 30 fps, ≈81 s (Trello #134/#135)

> Nota: la sezione «Ricorrenza e montaggio» prevale sulle righe v2 precedenti (J2, durata della pioggia, dissolvenza di «+1 partita»).
> Ritocchi dopo la revisione visiva: testo del chip «Ogni gio · 21:00–22:30 · fino al 31/3»; seconda riga dell'avviso a 15 px; contatore «+N partite» a 18 px; etichette dei nodi bianche sul pannello scuro; chat del telefono allineata su bordi di elemento (nessuna bolla tagliata).

Sostituisce la v1 (una sola struttura). Sceneggiatura, impaginazione e tempi decisi da un agente Fable (2026-12-15). Tutti i dati sono di fantasia.

## Cosa cambia rispetto alla v1
- **Tre gestori** al posto di uno, ognuno sul suo canale: WhatsApp (risponde «No, occupato»), telefono (risponde sì e si prende la partita), Telegram (non risponde).
- **Apertura dell'app** dalla schermata home del telefono, con l'icona vera (scena S1b).
- **Tre card risultato** nel telefono, con gli stati che cambiano insieme alla scena di destra.
- **Momento «gioco tra i campi»**: avviso al vincitore, sorriso, pioggia di monete; il gestore che non ha risposto diventa triste.
- **Libro mastro** di carta sotto il gestore di Telegram: lo sfoglia per tutta la durata; il fruscio delle pagine resta fino alla fine del video.
- **Durata della partita 90 minuti** (21:00–22:30), come nel prodotto: va rigenerata la sola battuta J1b.
- La pill «Da chiedere» sparisce: sulle card risultato non esiste.
- La didascalia «Il telefono del gestore squilla.» e la bolla «Il calendario dei Tre Pioppi…» spariscono.

## Fatti del prodotto a cui il video resta fedele
- La ricerca chiede a tutte le strutture scelte **in parallelo**, con una verifica **anonima** sul canale del gestore; con la prenotazione automatica prenota il primo «sì» utile (`docs/01-flusso-prenotazione.md` §4–5).
- Etichette delle card risultato (`web/src/copy/core.ts`, `app.ts`): «Verifica in corso», «Prenotato», «Non disponibile». Righe di avanzamento: «Invio della richiesta alla struttura…», «Messaggio inviato · in attesa di risposta», «Tentativo di chiamata n. {n}».
- Alla prenotazione le altre opzioni in attesa della stessa ricerca diventano `unavailable` (`server/src/domain/arbitration.ts`): la card della struttura che non ha risposto mostra **«Non disponibile»**, non «Nessuna risposta dalla struttura» (che vale solo per una verifica scaduta dopo le chiamate).
- Al gestore che non ha risposto **non arriva alcun messaggio**: «Partita persa» era un'etichetta della scena del video (v4: sostituita da «3 richieste in attesa»), mai disegnata come interfaccia dell'app o della chat.
- Messaggio di verifica (`check.request` in `server/src/channels/templates.ts`): «Nuova richiesta di prenotazione per <Struttura>.» / «Campo: <formato>» / «Quando: <slot>» / «Hai un campo libero?», bottoni «Sì, libero» e «No, occupato». Lo slot esce da `formatSlot`: «giovedì alle 21:00 (fino alle 22:30)»; il video omette volutamente la data (solo «giovedì alle 21:00 (fino alle 22:30)»).
- Manifest della PWA (`server/src/app.ts`): `background_color #f6f6ef`, `theme_color #123c2e`. Icona vera: `web/public/icons/icon-512.png`.
- Le tre richieste partono insieme: nessuna didascalia parla di tempi di attesa.

## Strutture di fantasia

| Pref. | Struttura | Etichetta in scena | Canale | Esito | Riga nel riepilogo |
|---|---|---|---|---|---|
| 01 | Polisportiva Tre Pioppi | «Tre Pioppi» | telefono | sì, vince (Campo B, € 60, #CC-7K4M) | «Prima preferenza effettiva · 2 campi · € 60» |
| 02 | Centro Sportivo La Roggia | «La Roggia» | WhatsApp | «No, occupato» | «1 campo · € 55» |
| 03 | Campi dell'Airone | «L'Airone» | Telegram | nessuna risposta | «3 campi · € 65» |

## A) Sceneggiatura
Il titolo di ogni passo sta in alto nel pannello di destra, come un eyebrow: «● 01 DICI LA PARTITA», «● 02 IL JOKER CHIEDE AI CAMPI», «● 03 IL JOKER CHIAMA», «● 04 IL PRIMO SÌ VINCE» (sostituito dalla v4: 03 I GESTORI RISPONDONO, 04 IL GESTORE DELEGA, 05 I GIOVEDÌ DOPO).

### S1 — Apertura
- Logo «C'è Campo».
- Hero su tre righe: «Meno / organizzazione. / Più gioco.», con la terza riga nel colore d'accento.
- Niente didascalia, niente voce.

### S1b — Apri l'app
- Compaiono telefono e pannello; il telefono mostra una schermata home generica. Nessun eyebrow.
- Un tocco sull'icona vera di C'è Campo (etichetta «C'è Campo»).
- L'icona si ingrandisce fino a riempire lo schermo; splash della PWA: fondo `#f6f6ef`, icona 128 px al centro, «C'è Campo» sotto.
- Dissolvenza sulla chat vera, nello stato iniziale.
- Didascalia: «C'è Campo: per organizzare il calcetto.»

### S2 — Richiesta — «● 01 DICI LA PARTITA»
- Schermo del telefono: la PWA vera (intestazione «c'è campo», Nuova chat, campanella, schede Chat/Calendario, barra Prenota/Storico/Account, compositore «Scrivi al Joker…»).
- Bolla del giocatore, digitata nel compositore e poi inviata: «Calcetto giovedì alle 21, vicino a Novara».
- Indicatore «Il Joker sta scrivendo…», poi bolla del Joker: «Ecco cosa cerco. Controlla e parto.»
- Riepilogo (widget vero `search_confirm`):
  - Titolo: «Prima di partire».
  - Sottotitolo: «Giovedì · 21:00–22:30 · Calcetto 5 · 90 minuti».
  - Tre righe struttura 01/02/03 con il visual «5 vs 5», tutte con la spunta, con le righe della tabella sopra.
  - Casella «Prenotazione automatica» attiva.
  - Bottone: «Avvia ricerca disponibilità».
- Tocco sul bottone, poi bolla del Joker: «Parto: chiedo a tutte e tre. Ti aggiorno qui.»
- Didascalia 1: «Scrivi al Joker / quando e come vuoi giocare.»
- Didascalia 2: «Lui propone i campi: controlli e dai il via.»

### S3 — Tre richieste insieme — «● 02 IL JOKER CHIEDE AI CAMPI» (didascalie e «Letto»/«Controlla sul registro»: v4)
Telefono:
- Tre card risultato vere, in ordine di preferenza: nome della struttura, «Calcetto 5», eyebrow «Verifica in corso», riga «Invio della richiesta alla struttura…» con la barra.
- All'arrivo dei voli: Tre Pioppi «Tentativo di chiamata n. 1»; La Roggia e L'Airone «Messaggio inviato · in attesa di risposta».
- Dopo il «no» su WhatsApp: La Roggia diventa «Non disponibile» (card grigia, senza barra).

Scena:
- Dal Joker partono insieme tre chip: glifo WhatsApp verso La Roggia, glifo Telegram verso L'Airone, cornetta verso Tre Pioppi.
- Accanto ai gestori di WhatsApp e Telegram compare la card del messaggio:
  - Testata: icona del canale, «WhatsApp» o «Telegram», «Il Joker · C'è Campo».
  - Testo: «Nuova richiesta di prenotazione per Centro Sportivo La Roggia.» (oppure «…per Campi dell'Airone.») / «Campo: Calcetto 5» / «Quando: giovedì alle 21:00 (fino alle 22:30)» / «Hai un campo libero?»
  - Bottoni: «Sì, libero» e «No, occupato».
- Il gestore dei Tre Pioppi diventa il telefono che squilla.
- Sul gestore dell'Airone il messaggio resta non letto (puntino che pulsa). Davanti a lui compare il **libro mastro**: abbassa gli occhi e comincia a sfogliarlo.
- Il gestore della Roggia tocca «No, occupato»: il bottone si riempie, l'altro sbiadisce, un chip «✕» torna al Joker. Il suo viso resta neutro.

Didascalie:
1. «Il Joker chiede a tre strutture insieme: / su WhatsApp, su Telegram e al telefono.»
2. «La Roggia risponde su WhatsApp: occupato.»

### S4 — Chiamata — «● 03 IL JOKER CHIAMA»
- La scena comincia alla risposta. Sotto la riga dei Tre Pioppi, la pill della chiamata: «Il Joker · C'è Campo» con un timer che parte da «00:00».
- Le righe della Roggia e dell'Airone si attenuano. Il gestore dell'Airone continua a sfogliare; ogni tanto una goccia di sudore.

| # | Chi parla | Battuta | Didascalia |
|---|---|---|---|
| M0 | Gestore | «Pronto?» | uguale alla battuta |
| J1a | Il Joker | «Buongiorno, sono il Joker, l'assistente virtuale di C'è Campo.» | «Buongiorno, sono il Joker, / l'assistente virtuale di C'è Campo.» |
| J1b | Il Joker | «Hai un campo da calcio a 5 libero giovedì alle 21, fino alle 22:30?» | «Hai un campo da calcio a 5 libero / giovedì alle 21, fino alle 22:30?» |
| M1 | Gestore | «Sì, giovedì alle 21 il Campo B è libero.» | uguale alla battuta |
| J2 | Il Joker | «Perfetto, grazie. Buona giornata.» | uguale alla battuta |
| M2 | Gestore | «A voi, arrivederci.» | uguale alla battuta |

- Testo per la sintesi vocale: «calcio a cinque», «alle ventuno», «fino alle ventidue e trenta», «Campo Bi».
- Le didascalie delle battute hanno l'etichetta di chi parla: «IL JOKER» o «GESTORE».
- Al telefono il Joker ringrazia e saluta soltanto: la prenotazione si conferma in chat.

### S5 — Il primo sì vince — «● 04 IL PRIMO SÌ VINCE» (sostituito dalla v4: niente festa al primo sì, niente «Partita persa», niente «chi risponde per primo»)
Telefono:
- La card dei Tre Pioppi diventa «Prenotato», con «Campo B» e «€ 60».
- Sei frame dopo la card dell'Airone diventa «Non disponibile».
- Bolla del Joker: «Fatto: hai il Campo B ai Tre Pioppi, giovedì alle 21.»
- Card di conferma: eyebrow «PRENOTATO»; «Polisportiva Tre Pioppi · Campo B»; «Giovedì · 21:00–22:30»; «#CC-7K4M · € 60».

Scena:
- Chip «✓» dal vincitore al Joker e poi al giocatore.
- Al vincitore arriva la card dell'avviso: «Prenotazione effettuata» / «Campo B · giovedì 21:00 · #CC-7K4M». Nessun dato del giocatore.
- Il vincitore sorride, per circa 2,2 s gli piovono addosso monete e banconote, sale il chip «+1 partita». Nessuna cifra sulla pioggia: il pagamento non passa dall'app e il prezzo è già sulla card.
- Poi il gestore dell'Airone: la card del messaggio si spegne, il viso diventa triste, compare l'etichetta «Partita persa». Non chiude il libro: continua a sfogliare, più piano.

Didascalie:
1. «Il primo sì prenota il campo: / la conferma arriva subito in chat.»
2. «Il gestore riceve l'avviso con il codice: / chi risponde per primo si prende la partita.»
3. «Chi cerca ancora sul registro, stavolta arriva tardi.»

### S6 — Chiusura
- «Ci vediamo in campo.»
- Sotto: «Web app · WhatsApp · Telegram · Telefono».
- Logo piccolo «C'è Campo».
- Niente didascalia. Il fruscio delle pagine continua, senza libro in scena.

## B) Impaginazione (1920×1080)
Margini di sicurezza: 96 px ai lati, 50 px sopra e sotto.

**Telefono**
- Cornice 480×980 a x=110, y=50, raggio 56, bordo 14.
- Schermo 452×952: la PWA vera a 360 px CSS, scalata di 452/360.
- In S3 la chat scorre finché le tre card risultato riempiono l'area visibile (la bolla del Joker può uscire in alto).
- In S5 i due cambi di stato avvengono con le tre card visibili, prima che entrino bolla e card di conferma.

**Schermata home (S1b), nello schermo 452×952**
- Sfondo: gradiente verticale `#dfe6d3` → `#c9d4bb`.
- Barra di stato: «18:42», glifi generici di segnale e batteria in `#15352b`.
- Griglia 4 colonne × 3 righe: icone 84×84 con raggio 20, margine laterale 28, spazio 20, passo delle righe 128, prima riga a y=120.
- 11 segnaposto: fondi piatti `#b9c4ae`, `#cfd6c4`, `#a9b6a0`, `#d9d2bf`, `#c2cbd0`, ognuno con un glifo geometrico bianco (cerchio, anello, due barre, triangolo, 2×2 punti) e una barretta 44×8 `#b9c4ae` al posto dell'etichetta. Nessun marchio vero.
- C'è Campo: riga 3, colonna 2, `icon-512.png` a 84×84 (da copiare in `video/public/`), etichetta «C'è Campo» 15 px `#15352b`.
- Dock: barra 396×108 con raggio 32, bianco al 55%, a 30 px dal fondo, con 4 segnaposto.

**Pannello di destra**
- x=680, y=50, 1144×800, raggio 40, fondo `#e9edde`.
- Titolo del passo a x+48, y+44.

**Nodi** — `NodeId`: `player | joker | mWa | mCall | mTg`; chi parla come `gestore` è `mCall`.

| Nodo | Centro | ⌀ | Etichetta |
|---|---|---|---|
| player | (790, 450) | 140 | «Tu», 26 bold, 12 px sotto il cerchio |
| joker | (1010, 450) | 180 | «Il Joker», 26 bold, 12 px sotto il cerchio |
| mWa | (1330, 200) | 150 | «La Roggia», 22 bold, 12 px sotto il cerchio |
| mCall | (1330, 450) | 150 | «Tre Pioppi», 22 bold, 12 px sotto il cerchio |
| mTg | (1330, 700) | 150 | «L'Airone», 22 bold, bordo superiore a y=806 (sotto il libro) |

- Linee tratteggiate (2 px, `#d4dbcb`, tratto 4/10): giocatore–Joker in orizzontale; tre linee dal centro del Joker al centro di ogni gestore, dietro i dischi.
- Il vincitore sta nella riga di mezzo: linea dritta con il Joker e spazio per la pioggia.

**Badge del canale** (al posto del badge lime con il mini campo)
- Disco ⌀48, centro a (+53, −53) dal centro del nodo, in alto a destra; fondo bianco, anello 3 px nel colore corrente del pannello.
- WhatsApp e Telegram: il tracciato di Simple Icons (`simple-icons`, `siWhatsapp` e `siTelegram`, viewBox 24), non modificato, 30 px, nei colori `#25D366` e `#26A5E4`.
- Telefono: disco lime con la cornetta `Handset` 26 px in `#123c2e`.
- `video/` è fuori dal workspace pnpm: aggiungere `simple-icons` a `video/package.json`, oppure copiare i due tracciati in `Actors.tsx` con un commento su fonte e versione.
- Nessun logotipo. La licenza CC0 copre gli SVG, non i marchi: l'uso è nominativo, e S6 nomina già i canali.

**Spazio card** — uno per riga di gestore, a destra: x=1436, larghezza 348, centrato in verticale sulla riga.
- Card del messaggio (mWa, mTg): bianca, raggio 20, bordo 1 px `#d4dbcb`, padding 16, alta circa 228.
  - Testata alta 28: glifo del canale 22 px nel suo colore; nome del canale 16 bold `#52665d`; «Il Joker · C'è Campo» 14 `#52665d`.
  - Testo: Arial 17, interlinea 1.35, `#15352b`, cinque righe (la prima frase va su due).
  - Bottoni affiancati 152×40, spazio 12, raggio 20, bordo 1.5 px `#123c2e`, testo 16 bold `#123c2e`.
  - Puntino «non letto»: ⌀14 lime con anello bianco 2 px, sull'angolo in alto a destra (−5, −5).
  - Non imita l'interfaccia di nessuna delle due app.
- Riga mCall: pill della chiamata 348×64 centrata in (1610, 424). In S5 la card dell'avviso: 348×92, bianca, raggio 20, eyebrow «C'È CAMPO» 14 bold `#52665d`, «Prenotazione effettuata» 22 bold, «Campo B · giovedì 21:00 · #CC-7K4M» 17.
- Il telefono che squilla (96×168) è centrato su mCall.

**Libro mastro**
- 132×76, centrato in (1330, 762), davanti alla parte bassa del disco di mTg, come un libro sul bancone. Occupa x 1264–1396, y 724–800.
- Nessuna collisione: la card del messaggio comincia a x=1436 e il badge è in alto a destra.
- Goccia di sudore 12×18, nel punto (146, 50) del viewBox 200 del nodo.

**Chi parla**
- Barre del Joker centrate in (1010, 640); barre del gestore in (1610, 496), sotto la pill della chiamata.

**Voli**
- Archi quadratici con picco 60 px, da bordo a bordo dei cerchi.
- S2: giocatore→Joker, chip messaggio.
- S3: Joker→mWa chip «wa», Joker→mTg chip «tg», Joker→mCall chip cornetta, sfalsati di 4 frame; poi mWa→Joker chip «✕».
- S5: mCall→Joker→giocatore, chip «✓» in due tratti; poi Joker→mCall, chip dell'avviso.
- `FlightKind`: `msg | wa | tg | call | no | check | notice`.

**Sovrapposizioni di S5**
- «+1 partita»: pill lime, 20 bold `#123c2e`, padding 8×18, sale da (1330, 400) a (1330, 345).
- Pioggia: area di ritaglio x 1240–1420, y 315–575, con sfumatura di 30 px sopra e sotto, davanti al nodo.
- «Partita persa»: pill centrata in (1610, 700) sopra la card spenta; fondo `#e4e8dc`, bordo 1 px `#d4dbcb`, testo 20 bold `#52665d`, padding 8×18.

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
- I colori di bolle, card e stati nel telefono vengono dai componenti veri della PWA.
- Riaggancio `#992626`; corpo del telefono `#15352b`; verde della risposta `#3a6745`.
- Canali: WhatsApp `#25D366`; Telegram `#26A5E4`.
- Moneta: fondo `#f0c24b`, bordo 2 px `#c9962a`, «€» `#7a5a12`.
- Banconota: fondo `#8fb66b`, bordo 2 px `#3a6745`, disco interno `#e3efd4`, «€» `#3a6745`.
- Stato triste: disco `#e4e8dc`, etichetta del nodo `#7d8a82`.
- Libro mastro: copertina `#776138`; pagine `#fbf8ee`; pagina a metà giro `#e9e2cf`; righe `#d4dbcb`; riga del margine `#c9962a`; tratti di scrittura `#52665d`.
- In S4 il pannello sfuma a `#123c2e` in 400 ms: etichette bianche, tratteggio `#3a6745`, titolo del passo lime. In S5 torna `#e9edde`.

**Tipografia (Arial)**
- Hero: 132 px, spaziatura −6, interlinea 1.04.
- Logo: 44 bold.
- Riga dei canali: 34, `#52665d`.
- Titolo del passo: 22 bold, maiuscolo, `#52665d`.
- Etichette dei nodi: 26 bold (giocatore, Joker), 22 bold (gestori).

**Icone** (SVG piatte, su cerchi pieni)
- Giocatore e Joker: come in `video/src/components/Actors.tsx`.
- Gestore v2: `ManagerIcon({ size, mood })`, viewBox 200, `mood: "neutral" | "busy" | "smile" | "sad"`.
  - Disco bianco r 97 con bordo 3 px `#123c2e`.
  - Testa: cerchio r 46 in (100, 84), `#123c2e`.
  - Spalle: `M30 200 Q30 140 100 132 Q170 140 170 200 Z`, `#123c2e`.
  - Cordino lime `M80 138 L100 166 L120 138` da 4 px, con un fischietto lime r 9 in (100, 172). Niente badge del campo.
  - Viso in bianco sulla testa scura (il contrario del Joker, scuro su lime).
  - Gli id dei `clipPath` devono essere unici: le istanze sono tre.

| Espressione | Occhi | Bocca (tratto 5, estremi tondi) |
|---|---|---|
| neutral | punti r 5 in (84, 80) e (116, 80) | `M88 104 L112 104` |
| busy | punti r 5 in (84, 87) e (116, 87) | `M88 104 L112 104` |
| smile | archi `M77 82 Q84 73 91 82` e `M109 82 Q116 73 123 82`, tratto 5 | `M84 100 Q100 118 116 100` |
| sad | punti r 5 in (84, 84) e (116, 84); sopracciglia `M74 70 L92 76` e `M126 70 L108 76`, tratto 4 | `M88 110 Q100 99 112 110` |

- Libro mastro:
  - Copertina: rettangolo 132×76, raggio 6.
  - Due pagine 60×66, rientrate di 4 px, angoli esterni con raggio 3.
  - Cinque righe per pagina, 1.5 px, a 10 px l'una dall'altra.
  - Una riga verticale di margine per pagina, 1.5 px, a 8 px dal bordo esterno.
  - Dorso: 2 px al centro.
  - Tre o quattro trattini scuri da 2 px su alcune righe, come voci scritte a mano; i due lati della pagina che gira hanno trattini diversi.
- Telefono del gestore (S4): rettangolo arrotondato 96×168, raggio 20, `#f6f6ef`, schermo lime con una cornetta scura.
- Chip di volo: 64×44. Lime con glifo scuro per messaggio, cornetta, «✕», «✓»; bianchi con il glifo del canale a 26 px per «wa» e «tg».

**Animazioni**
- Easing di base `cubic-bezier(0.22,1,0.36,1)`; spring con `damping 18`, `stiffness 180`.
- Comparsa di card e sovrapposizioni in scena: opacità 0→1, translateY 24→0, scala 0.96→1, in 10 frame.
- Digitazione del giocatore: un carattere ogni 1.5 frame.
- Tocco: punto ⌀56 al 25% di `#123c2e` che cresce da 0 a 1 e sfuma in 8 frame; l'elemento toccato scala a 0.96 e torna in 6 frame.
- Avvio dell'app: icona da 0.92 a 1 in 6 frame; ingrandimento dal riquadro dell'icona allo schermo intero in 15 frame mentre la home sfuma; splash fermo 21 frame; dissolvenza di 12 frame sulla chat.
- Volo: 22 frame per tratto, ease-in-out, rotazione ±6° lungo l'arco e 3 scie al 30/20/10%. All'arrivo il nodo pulsa a 1.08 per 8 frame e un anello lime si allarga di ⌀+60 e sfuma in 12 frame.
- Puntino «non letto»: pulsa da 1 a 1.3 ogni 36 frame.
- Tocco su «No, occupato»: il bottone si riempie di `#123c2e` con testo bianco in 4 frame; «Sì, libero» va al 35%; la card va all'85% e il puntino sparisce.
- Il gestore si trasforma nel telefono in 10 frame.
- Vibrazione: ±5° e ±6 px a 20 Hz, in raffiche da 0.8 s on e 0.4 s off; due archi lime pulsano ai lati ogni 12 frame.
- Risposta: cornetta verde ⌀72 `#3a6745` con spring e rotazione da 135° a 0°; la pill della chiamata sale di 16 px e compare in 10 frame; parte il timer; torna il busto del gestore.
- Chi parla: 5 barre 8×(12–56) px, spazio 6, lime, mosse dall'ampiezza dell'audio. Anello lime da 6 px sul nodo che parla.
- Attenuazione in S4: righe mWa e mTg (nodo, etichetta, card) al 35%; giocatore al 60%. Il libro mastro resta al 60%. Tutto torna al 100% in 12 frame all'inizio di S5.
- Riaggancio: la pill diventa `#992626` con la cornetta a 135° e il testo «Chiamata terminata» per 12 frame, poi si rimpicciolisce e sfuma in 8 frame.
- Cambio di espressione: dissolvenza di 6 frame, con un pop a 1.2 per il sorriso e una contrazione a 0.94 per la tristezza.
- Pioggia: 14 elementi, 9 monete ⌀26 e 5 banconote 44×24 con raggio 4.
  - Partenza a x casuale (seme fisso) tra 1250 e 1410, distribuita su 1.3 s.
  - Ognuno cade di 260 px in 27 frame, ease-in (t²).
  - Le monete ruotano con `scaleX = cos(6πt)`; le banconote oscillano di ±25° e derivano di ±14 px.
  - Durata totale 2.2 s. Nessun mucchio, nessun rimbalzo.
- «+1 partita»: spring, fermo 1.8 s, sfuma in 8 frame.
- Giro di pagina: la pagina destra gira sul dorso (`transform-origin` sul dorso), `scaleX` 1 → 0 → −1 in 12 frame con l'easing di base; `skewY` 0 → −8° → 0; il fondo passa per `#e9e2cf` a metà giro. Poi la pagina torna sotto il mazzo, senza salto visibile.
  - Intervalli tra i giri in ciclo: 0.9, 1.1, 0.8, 1.2 s. Da quando il gestore è triste: 1.3 s fissi.
- Goccia di sudore: bianca con bordo 2 px `#123c2e`; compare, scende di 10 px e sfuma in 18 frame; si ripete ogni 2.4 s dall'inizio di S4.
- Stato triste (nodo e libro insieme): `filter: saturate(0.3)`, opacità 0.8, translateY +8 in 12 frame; testa ruotata di −6° attorno a (100, 130); disco `#e4e8dc`; etichetta `#7d8a82`.
- Sconfitta: card del messaggio al 40% e puntino spento in 8 frame; 3 frame dopo la tristezza; 9 frame dopo l'etichetta «Partita persa».
- Cambio di didascalia: dissolvenza di 4 frame.
- Transizioni S1→S1b e S5→S6: fade di 12 frame con uno scorrimento di 40 px.

## D) Tempi (secondi)

| Scena | Inizio | Fine | Dettaglio |
|---|---|---|---|
| S1 | 0.0 | 3.5 | righe dell'hero sfalsate di 6 frame |
| S1b | 3.5 | 6.7 | comparsa 3.5–3.9; tocco 4.4; ingrandimento 4.6–5.1; splash fino a 5.8; chat entro 6.2. Didascalia 3.9–6.5 |
| S2 | 6.7 | 15.7 | digitazione 7.0–9.2; invio e volo 9.4; bolla 10.4; riepilogo 11.0; tocco 13.5; «Parto…» 14.2. Didascalie 7.0–10.7 e 10.9–15.5 |
| S3 | 15.7 | 21.6 | vedi sotto. Didascalie 16.2–19.5 e 19.7–21.5 |
| S4 | 21.6 | ≈42.1 | vedi sotto |
| S5 | T ≈ 42.1 | T+12.0 | vedi sotto |
| S6 | T+12.0 | T+16.5 | ultimi 15 frame: dissolvenza sul fondo carta |

Totale: circa 58.6 s.

**S3, tempi assoluti**

| Quando | Cosa |
|---|---|
| 16.0 | le tre card risultato |
| 17.40 / 17.53 / 17.67 | voli verso mWa, mTg, mCall |
| 18.1 | il gestore dei Tre Pioppi diventa telefono |
| 18.15 / 18.28 | card del messaggio su WhatsApp e su Telegram |
| 18.3 | cambiano le righe di avanzamento nel telefono |
| 18.4–21.6 | squillo e vibrazione (raffiche a 18.4, 19.6, 20.8) |
| 19.0 | compare il libro mastro, viso `busy`, parte il fruscio |
| 19.4 | primo giro di pagina, poi il ciclo 0.9 / 1.1 / 0.8 / 1.2 s |
| 19.8 | tocco su «No, occupato» |
| 20.1 | volo «✕» verso il Joker |
| 20.9 | La Roggia «Non disponibile» nel telefono |

**S4, tempi relativi (a = 21.6)**
- 0–0.4: il pannello si scurisce, le altre righe si attenuano, risposta.
- a+0.5: M0.
- Le battute seguono una dopo l'altra, con pause di +0.3 prima di J1a, +0.25 prima di J1b, +0.4 prima di M1, +0.3 prima di J2 e +0.2 prima di M2.
- +0.2: riaggancio (0.8 s); +0.3: fine scena.
- Le durate vengono da quelle reali dei file audio. Durata di riserva di J1b: 4.0.
- Ogni didascalia resta dall'inizio della sua battuta alla fine + 0.2 s; quella di J1a fino all'inizio di J1b.
- Per tutta la scena: giri di pagina e goccia di sudore ogni 2.4 s.

**S5, tempi relativi a T**

| Quando | Cosa |
|---|---|
| +0.2 | volo «✓» mCall→Joker |
| +0.93 | volo «✓» Joker→giocatore |
| +1.7 | Tre Pioppi «Prenotato» |
| +1.9 | L'Airone «Non disponibile» |
| +2.3 | bolla del Joker |
| +3.1 | card di conferma |
| +3.6 | volo dell'avviso |
| +4.33 | card dell'avviso e sorriso |
| +4.5 – +6.7 | pioggia di monete |
| +4.8 – +6.9 | «+1 partita» |
| +7.2 | la card del messaggio di Telegram si spegne |
| +7.3 | viso triste; i giri di pagina passano a 1.3 s |
| +7.6 | etichetta «Partita persa» |

Didascalie di S5: +0.3–4.2, +4.4–7.0, +7.2–11.5. La scena sfuma negli ultimi 12 frame.

**Volume della musica**
- 0.5 nelle scene senza voci; 0.25 da 18.4 alla risposta; 0.10 sotto le voci; di nuovo 0.5 in S5.
- Rampe di 300 ms in discesa e 500 ms in salita.
- Dissolvenza negli ultimi 1.5 s.

**Volume del fruscio delle pagine** (rampe come la musica; funzione `pagesVolume(t, tl)` accanto a `musicVolume`)

| Tratto | Volume | Perché |
|---|---|---|
| 19.0 → 19.3 | 0 → 0.30 | entra durante lo squillo |
| 19.3 → inizio di M0 | 0.30 | si sente sopra la musica a 0.25 |
| inizio di M0 → riaggancio | 0.10 | sotto le voci, come la musica |
| riaggancio → T+4.5 | 0.22 | |
| T+4.5 → T+6.7 | 0.12 | lascia spazio alle monete |
| T+6.7 → T+7.3 | 0.22 | |
| T+7.3 → T+8.5 | 0.20 | sotto il «wah» |
| T+8.5 → T+12.0 | 0.32 | il momento triste, ben udibile |
| S6 | 0.35 | sopra il titolo di chiusura |
| ultimi 0.6 s | 0.35 → 0 | la musica sfuma in 1.5 s: le pagine sono l'ultima cosa che si sente |

## E) Effetti sonori (prompt per i sound effects di ElevenLabs)

| Effetto | Prompt | Durata | Dove |
|---|---|---|---|
| vibration | "Smartphone vibrating on a wooden table, single short buzz, close mic, dry" | 0.8 s | 18.4, 19.6, 20.8 |
| ring | "Soft modern smartphone ringtone, gentle marimba notes, one loop, clean" | 2.4 s | 18.4 e 20.8; la seconda tagliata alla risposta con 0.1 s di sfumatura |
| pop | "Soft UI notification pop, single short bubbly blip, warm, clean" | 0.5 s | bolle, riepilogo, le tre card risultato (una volta, a 16.0), card di conferma |
| whoosh | "Short light airy whoosh, quick message send swish, subtle, no bass" | 0.5 s | ogni volo; ingrandimento dell'app a 4.6 |
| answer | "Phone call pick-up click, short soft connect tone" | 0.5 s | 21.6 |
| hangup | "Phone call end tone, two short descending soft beeps, clean digital" | 0.6 s | al riaggancio |
| typing | "Soft smartphone keyboard typing, light taps, steady rhythm" | 2.2 s | 7.0 |
| success | "Bright short positive success chime, two rising notes, soft bell" | 0.8 s | T+1.7 |
| message (nuovo) | "Soft two-note chat message notification ding, gentle, clean, short" | 0.5 s | 18.15 e 18.28 |
| tap (nuovo) | "Single soft touchscreen tap click, dry, very short" | 0.5 s | 4.4 (icona), 13.5 (bottone del riepilogo), 19.8 (bottone su WhatsApp) |
| coins (nuovo) | "Handful of coins falling and jingling on a table, bright, light, short cascade, clean" | 1.8 s | T+4.5 |
| wah (nuovo; rimosso nella v4, file cancellato) | "Short soft sad trombone, two descending wah-wah notes, muted brass, gentle, comedic but not harsh" | 1.2 s | T+7.3 |
| pages (nuovo) | "Turning pages of an old paper ledger book, slow dry page flips about one per second, quiet room, close mic, no music, seamless loop" | 6 s, in loop | da 19.0 alla fine del video |

- Volume degli effetti 0.35–0.5, sempre sotto le voci; «wah» a 0.3; «pages» segue la sua tabella.
- Nessun suono quando La Roggia e L'Airone diventano «Non disponibile».
- Il loop di «pages» non è sincronizzato con i giri di pagina a video: va bene, i giri sono irregolari.
- Se l'API rifiuta una durata sotto il suo minimo, generare l'effetto più lungo e tagliarlo.

## F) Voci
- Joker: «Matteo» `MTgv1KRJpUnc34UMGTHK`, la stessa voce del telefono.
- Gestore dei Tre Pioppi: «Renato – Mature» `0OxKAvfCcULTNevEF86T` (nell'account «cecampo-promo-gestore»), impostazioni come in `script.ts`.
- Va rigenerata **solo J1b**, con il nuovo testo. M0, J1a, M1, J2 e M2 restano quelle della v1.
- I gestori di WhatsApp e Telegram non hanno voce.
- Filtro telefonico leggero sul solo gestore (passa-banda 300–3400 Hz, mix 60%), se si riesce a farlo.

## Musica
«Soccer Football» di The_Mountain, https://pixabay.com/it/music/intro-outro-soccer-football-562625/ (Licenza per i contenuti di Pixabay: uso commerciale gratuito, senza obbligo di citare l'autore; vietato distribuire il file da solo, per questo `public/music/` è fuori da git). Registrato con Content ID: su YouTube può arrivare un claim, da contestare con la licenza. Per un nuovo render scaricarlo in `video/public/music/soccer-football.mp3`.

## Note per `script.ts`
- `TEXT.captions`: `open`, `c1`, `c2`, `c3a`, `c3b`, `c5a`, `c5b`, `c5c`; via `c3` e `ring`.
- `TEXT.steps`: i quattro eyebrow nuovi.
- `TEXT.nodes`: `player`, `joker`, `mWa`, `mCall`, `mTg`.
- `TEXT.results`: tre risultati; `TEXT.summary`: tre righe struttura e il sottotitolo a 90 minuti.
- `TEXT.check`: le quattro righe del messaggio e i due bottoni, per struttura.
- `TEXT.tags`: `{ win: "+1 partita", lost: "Partita persa" }`.
- `TEXT.noticeCard`: `["Prenotazione effettuata", "Campo B · giovedì 21:00 · #CC-7K4M"]`.
- `LINES.J1b`: testo, tts e didascalia nuovi.
- `buildTimeline`: scena `S1b`; tutti i tempi assoluti della v1 da S2 in poi slittano di +3.2; blocco `ledger: { show: 19.0, firstFlip: 19.4, sadAt: S5.from + 7.3 }`.

---

# Realizzazione: scostamenti dalla spec (Remotion, `video/`)
- Telefono: la PWA vera a 360 px CSS scalata di 452/360 (`src/app-ui/`, componenti di `web/src`); home e splash in `src/app-ui/Home.tsx`. Le tre card risultato hanno fasi proprie (`SearchCard` in `PhoneScreen.tsx`), altezze misurate con sonde nascoste e card che si accorcia in 12 frame all'esito finale.
- Il simple-icons non è una dipendenza: i due tracciati (v16.41.0, CC0) sono copiati in `Actors.tsx` con commento di fonte.
- Durate reali delle voci (ElevenLabs): M0 1.07, J1a 3.53, J1b 4.96, M1 4.18, M1b 5.75, J1c 5.98, M1c 1.44, J2 2.53, M2 2.09 s (M1b e J1c più lunghe delle durate di riserva): S4 dura ≈35.7 s, il totale è ≈81.3 s (spec: 77.6).
- `booking`: l'API richiede almeno 0.5 s; generato a 0.5 s e tagliato a 0.4 s con `cut`. Il ring del secondo squillo è tagliato alla risposta con 0.1 s di sfumatura.
- Montaggio: la griglia degli avatar usa le posizioni come centri; il chip della ricorrenza ha testo a 16 px (a 17 non stava nei 348 px); la card dell'avviso del montaggio ha la riga 2 a 16 px.
- Gestore dei Tre Pioppi: i livelli di sorriso sono `smile1…smile4` (`smile` = alias di `smile1`).
- Non realizzato: il filtro telefonico sulla voce del gestore.
- Tempi del montaggio (`S5_AT.landings`) e delle battute sono in `script.ts`: per nuovi beat si inseriscono lì (`LINE_ORDER`, `GAPS`, `S5_AT`).

---

# DELTA: «Il giovedì lo gestisce il Joker» (ricorrenza + montaggio), integrato


Si applica sopra `SPEC-v2.md`. Dove non è detto altro, la v2 resta valida. Tutti i dati sono di fantasia.

## Idea
Nella chiamata il gestore dei Tre Pioppi, dopo il «sì», affida al Joker lo stesso orario per i giovedì successivi. In S5, prima della pioggia di monete, si vedono altri giocatori prenotare quei giovedì: le prenotazioni arrivano da sole, sempre più in fretta, e il sorriso del gestore si allarga. Il gestore dell'Airone intanto sfoglia il registro con il passo di sempre.

## Fatti del prodotto (da aggiungere all'elenco della v2)
- Il meccanismo vero è «Segna disponibile» con **ricorrenza settimanale** (`preview_open_slots` kind `recurring`, poi `open_slots`): serve una fine del periodo, perché la ricorrenza non si rinnova da sola. Per questo il gestore dice «fino a fine marzo» e il Joker rilegge «fino al 31 marzo».
- Il Joker rilegge sempre la proposta e aspetta un «sì» esplicito prima di salvare: nel video dice «Segnato» solo dopo il «Sì, confermo.».
- Uno slot «Disponibile» è prenotabile subito dal Joker, senza chiedere al gestore: nel montaggio non ci sono né squilli né messaggi di verifica, solo l'avviso a prenotazione fatta.
- Il Joker dice «disponibile», mai «aperto».
- **Scostamento dichiarato**: oggi l'assistente telefonico la ricorrenza la registra solo per iscritto. Il video la mostra a voce per decisione dell'utente; una card di prodotto la aggiungerà. Da ricordare nella card Trello.
- Gli avvisi del montaggio non mostrano dati dei giocatori: solo campo, data, ora e codice.

## 1) S4 — battute nuove

Ordine: M0, J1a, J1b, M1, **M1b, J1c, M1c, J2 (testo nuovo)**, M2 (invariata).

| # | Chi parla | Battuta (testo a video) | Testo per la sintesi vocale | Didascalia |
|---|---|---|---|---|
| M1 | Gestore | «Sì, giovedì alle 21 il Campo B è libero.» | invariato | invariata |
| M1b | Gestore | «Già che ci siamo: il giovedì a quest'ora pensaci tu, fino a fine marzo.» | «Già che ci siamo: il giovedì a quest'ora pensaci tu, fino a fine marzo.» | «Già che ci siamo: il giovedì a quest'ora / pensaci tu, fino a fine marzo.» |
| J1c | Il Joker | «Campo B disponibile ogni giovedì, dalle 21 alle 22:30, fino al 31 marzo. Confermi?» | «Campo Bi disponibile ogni giovedì, dalle ventuno alle ventidue e trenta, fino al trentuno marzo. Confermi?» | «Campo B disponibile ogni giovedì, / dalle 21 alle 22:30, fino al 31 marzo. Confermi?» |
| M1c | Gestore | «Sì, confermo.» | «Sì, confermo.» | uguale alla battuta |
| J2 | Il Joker | «Segnato. Da adesso ci penso io. Buona giornata.» | «Segnato. Da adesso ci penso io. Buona giornata.» | «Segnato. Da adesso ci penso io. / Buona giornata.» |
| M2 | Gestore | «A voi, arrivederci.» | invariato | invariata |

- Pause: +0.3 prima di M1b (stesso parlante di M1: deve sembrare un ripensamento, non una frase unica), +0.3 prima di J1c, +0.3 prima di M1c, +0.3 prima di J2, +0.2 prima di M2.
- Durate di riserva: M1b 3.6, J1c 5.5, M1c 0.9, J2 2.8.
- Voci da generare: **M1b, J1c, M1c, J2** (oltre a J1b, già prevista dalla v2). M0, J1a, M1 e M2 restano i file della v1.
- La riga della v2 «Al telefono il Joker ringrazia e saluta soltanto: la prenotazione si conferma in chat» resta vera per la prenotazione del giocatore; al telefono si aggiunge solo la ricorrenza.

**In scena durante le battute nuove — chip della ricorrenza**
- Chip 348×44 centrato in (1610, 358), cioè sopra la pill della chiamata (distanza 12 px), raggio 22.
- Contenuto: glifo «ripeti» (due frecce in cerchio) 20 px + testo «Ogni giovedì · 21:00–22:30 · fino al 31 mar», Arial 17 bold.
- Stato «proposta», dall'inizio di J1c: fondo bianco, bordo tratteggiato 1.5 px lime, testo `#15352b`. Comparsa standard (10 frame).
- Stato «salvata», all'inizio di J2 (non a M1c: prima il Joker conferma): fondo lime, bordo pieno, il glifo diventa «✓» `#123c2e`, pop a 1.08 in 8 frame, suono `pop`.
- Il chip **resta in S5** fino alla fine della pioggia: è il motivo per cui le prenotazioni arrivano da sole. Sfuma con il contatore.

## 2) S5 — montaggio «I giovedì dopo» (la parte su pioggia, tristezza dell'Airone, contatore «+1» al primo sì e «Partita persa» è sostituita dalla v4; calendario e prenotazioni accelerate restano)

S5 si divide in tre tempi: il primo sì (come nella v2, senza pioggia), il montaggio, la pioggia; poi il gestore dell'Airone.

**Eyebrow**: a T+7.2 il titolo del passo cambia da «● 04 IL PRIMO SÌ VINCE» a **«● 05 I GIOVEDÌ DOPO»** (dissolvenza di 6 frame).

**Telefono**: resta fermo sulla card di conferma del giocatore, senza tagli. Quelle prenotazioni sono di altre persone: nell'app di questo giocatore non comparirebbero. Da T+7.2 telefono e nodo «Tu» vanno al 60% (12 frame) e tornano al 100% a T+15.2.

**Altri giocatori**
- Otto avatar piccoli, ⌀56, senza nome: la sagoma dell'icona del giocatore in `#123c2e` su dischi piatti a rotazione `#cfd6c4`, `#b9c4ae`, `#c2cbd0`, `#d9d2bf`, bordo 2 px `#d4dbcb`.
- Griglia 4×2 in basso a sinistra nel pannello: x = 740, 808, 876, 944; y = 652 (prima riga) e 728 (seconda). Ordine di comparsa: riga per riga, da sinistra.
- Etichetta unica sopra la griglia: «Altri giocatori», Arial 18 bold `#52665d`, centrata in (842, 604). Compare con il primo avatar.
- Ogni avatar compare 30 frame prima del proprio arrivo (pop 0→1 in 6 frame) e resta in scena al 70% dopo il volo.

**Voli del montaggio** (nuovo `FlightKind`: `auto`)
- Due tratti da 12 frame ciascuno: avatar→Joker (chip messaggio a scala 0.7), poi Joker→mCall (chip avviso a scala 0.7). Picco dell'arco 40 px, una sola scia.
- Il Joker pulsa a 1.05 a ogni passaggio. Nessuna cornetta, nessuna pill di chiamata, nessuna card di verifica: il gestore non viene interpellato.
- Con gli intervalli più corti i voli si sovrappongono: va bene, è l'effetto voluto.

**Arrivi (L1…L8), relativi a T** — intervalli in frame 27, 21, 16, 13, 10, 8, 6 (0.9 / 0.7 / 0.53 / 0.43 / 0.33 / 0.27 / 0.2 s; 3.37 s in tutto)

| Arrivo | T+ | Riga 2 della card dell'avviso | Contatore | Sorriso |
|---|---|---|---|---|
| (primo sì) | 4.33 | «Campo B · giovedì 21:00 · #CC-7K4M» | «+1 partita» (da +4.6) | smile1 |
| L1 | 8.40 | «Campo B · gio 7 gen 21:00 · #CC-2R8P» | «+2 partite» | smile1 |
| L2 | 9.30 | «Campo B · gio 14 gen 21:00 · #CC-9T3X» | «+3 partite» | **smile2** |
| L3 | 10.00 | «Campo B · gio 21 gen 21:00 · #CC-5H6D» | «+4 partite» | smile2 |
| L4 | 10.53 | «Campo B · gio 28 gen 21:00 · #CC-4W7N» | «+5 partite» | smile2 |
| L5 | 10.97 | «Campo B · gio 4 feb 21:00 · #CC-8B2Q» | «+6 partite» | **smile3** |
| L6 | 11.30 | «Campo B · gio 11 feb 21:00 · #CC-3F9L» | «+7 partite» | smile3 |
| L7 | 11.57 | «Campo B · gio 18 feb 21:00 · #CC-6J5V» | «+8 partite» | smile3 |
| L8 | 11.77 | «Campo B · gio 25 feb 21:00 · #CC-7Y2C» | «+9 partite» | **smile4** |

(Le date sono giovedì veri del 2027 e stanno dentro «fino al 31 marzo».)

**Mazzo degli avvisi**
- Le card non si impilano in colonna (non c'è spazio tra chip della ricorrenza e card di Telegram): fanno **mazzo** nello stesso posto della card dell'avviso (348×92, centro (1610, 450)).
- La card nuova entra da sopra in 6 frame (translateY −18→0, opacità 0→1) e copre la precedente; le precedenti scendono di 5 px ciascuna e scalano a 0.97, 0.94, 0.91. Si vedono al massimo 3 bordi sotto; le più vecchie spariscono.
- Riga 1 sempre «Prenotazione effettuata», eyebrow «C'È CAMPO». Riga 2 dalla tabella, 17 px (se «gio 28 gen» sfora, scendere a 16).

**Contatore**
- La pill «+1 partita» della v2 compare a T+4.6 in (1330, 345) e **resta**; non sfuma più dopo 1.8 s.
- A ogni arrivo il testo si aggiorna e la pill fa un pop a 1.15 in 6 frame. La scala di riposo cresce da 1.0 (+1) a 1.4 (+9), a passi uguali.
- Singolare solo per «+1 partita».
- Sfuma in 8 frame a T+15.1, insieme al chip della ricorrenza.

**Sorriso — quattro livelli** (`mood: "smile1" | "smile2" | "smile3" | "smile4"`; `smile1` è lo `smile` della v2). Viso bianco sulla testa scura, tratti con estremi tondi.

| Livello | Occhi (archi) | Bocca | Altro |
|---|---|---|---|
| smile1 | `M77 82 Q84 73 91 82` e `M109 82 Q116 73 123 82`, tratto 5 | `M84 100 Q100 118 116 100`, tratto 5 | — |
| smile2 | `M76 82 Q84 71 92 82` e `M108 82 Q116 71 124 82`, tratto 5 | `M80 99 Q100 124 120 99`, tratto 5 | — |
| smile3 | `M75 82 Q84 69 93 82` e `M107 82 Q116 69 125 82`, tratto 5 | bocca aperta: `M78 98 Q100 130 122 98 Z`, riempita di bianco, bordo 5 bianco con giunzioni tonde | nodo a scala 1.03 |
| smile4 | `M73 82 Q84 66 95 82` e `M105 82 Q116 66 127 82`, tratto 6 | `M74 96 Q100 138 126 96 Z`, riempita di bianco, bordo 5 | testa ruotata di −4° attorno a (100, 130); nodo a scala 1.06; due scintille lime a quattro punte da 14 px in (40, 52) e (160, 52), che pulsano ogni 12 frame |

- Cambio di livello: dissolvenza di 4 frame con pop a 1.12 (il pop a 1.2 resta solo per smile1).
- smile4 resta per tutta la pioggia; a T+15.1 torna smile1 e la scala a 1.

**Pioggia (il culmine, più grande)**
- T+11.9 – T+14.9 (3.0 s invece di 2.2).
- 30 elementi: 18 monete e 12 banconote, partenze distribuite su 2.0 s.
- Area di ritaglio più larga: x 1215–1445, y 315–585.
- Caduta, rotazioni e colori come nella v2. Nessuna cifra.

**Il gestore dell'Airone, intanto**
- Durante il montaggio i giri di pagina tengono il **ciclo di sempre** (0.9 / 1.1 / 0.8 / 1.2 s): il contrasto è tra il suo passo uguale e gli arrivi che accelerano. Non alza mai gli occhi (`busy`).
- Goccia di sudore ogni 1.2 s da T+7.2 a T+15.2.
- La sconfitta slitta dopo la pioggia: card del messaggio spenta a T+15.2, viso triste a T+15.3 (giri di pagina a 1.3 s), «Partita persa» a T+15.6. L'etichetta resta al singolare: lui ha perso la partita di questa ricerca.

## 3) Didascalie e tempi (sostituito dalla v4)

**Didascalie di S5**

| Chiave | Testo | Da – a (T+) |
|---|---|---|
| c5a | «Il primo sì prenota il campo: / la conferma arriva subito in chat.» | 0.3 – 4.2 |
| c5b | «Il gestore riceve l'avviso con il codice: / chi risponde per primo si prende la partita.» | 4.4 – 7.2 |
| c5m (nuova) | «Da adesso il giovedì sera lo gestisce il Joker: / le prenotazioni arrivano da sole.» | 7.4 – 14.8 |
| c5c (testo nuovo) | «Intanto c'è chi cerca ancora sul registro.» | 15.2 – 19.0 |

**S5, tempi relativi a T** (sostituisce la tabella della v2)

| Quando | Cosa |
|---|---|
| +0.2 … +4.33 | come nella v2, fino a card dell'avviso e smile1 |
| +4.6 | «+1 partita» (resta) |
| +7.2 | eyebrow «● 05 I GIOVEDÌ DOPO»; telefono e «Tu» al 60%; sudore ogni 1.2 s |
| +7.4 | etichetta «Altri giocatori» e primo avatar |
| +8.40 – +11.77 | arrivi L1…L8 (tabella sopra) |
| +11.77 | smile4, «+9 partite» |
| +11.9 – +14.9 | pioggia grande |
| +15.1 | sfumano contatore e chip della ricorrenza; smile1 |
| +15.2 | telefono e «Tu» al 100%; la card di Telegram si spegne |
| +15.3 | viso triste; giri di pagina a 1.3 s |
| +15.6 | «Partita persa» |
| +19.1 – +19.5 | la scena sfuma (12 frame) |

**Tabella delle scene**

| Scena | v2 | Ora |
|---|---|---|
| S4 | 21.6 → ≈42.1 | 21.6 → **≈53.6** (+≈11.5 s: M1b 3.9, J1c 5.8, M1c 1.2, J2 +0.6, pause comprese; valgono le durate reali dei file) |
| S5 | T → T+12.0 | T ≈ 53.6 → **T+19.5** (+7.5 s) |
| S6 | T+12.0 → T+16.5 | T+19.5 → T+24.0 |

**Totale: circa 77.6 s** (era 58.6). La chiamata supera di poco l'obiettivo di 8–10 s in più: se serve stringere, il primo taglio è J2 → «Segnato. Buona giornata.» (−1 s); le altre battute sono già al minimo per restare fedeli alla rilettura con conferma.

**Volume della musica**: invariato; durante il montaggio (T+7.2 → T+11.9) 0.4, per lasciare spazio ai suoni degli arrivi; 0.5 dalla pioggia.

**Volume del fruscio delle pagine** (sostituisce le righe da «riaggancio» in poi)

| Tratto | Volume | Perché |
|---|---|---|
| riaggancio → T+7.2 | 0.22 | |
| T+7.2 → T+11.9 | 0.18 | si sente sotto gli arrivi: è il contrasto |
| T+11.9 → T+14.9 | 0.10 | lascia spazio alle monete |
| T+14.9 → T+15.3 | 0.22 | |
| T+15.3 → T+16.5 | 0.20 | sotto il «wah» |
| T+16.5 → T+19.5 | 0.32 | il momento triste |
| S6 e finale | come nella v2 | |

## Effetti sonori — voci nuove o cambiate

| Effetto | Prompt | Durata | Dove |
|---|---|---|---|
| booking (nuovo) | "Single short bright cash register cha-ching, small bell ding with a tiny coin click, clean, dry, no reverb tail" | 0.4 s | L1…L8 |
| coins (rigenerato) | "Generous cascade of coins falling and jingling on a table, bright, joyful, about three seconds, clean" | 2.8 s | T+11.9 (non più T+4.5) |
| wah | invariato | 1.2 s | T+15.3 (non più T+7.3) |
| pop | invariato | 0.5 s | in più: chip della ricorrenza «salvata» (inizio di J2); «+1 partita» a T+4.6 |
| whoosh | invariato | 0.5 s | nel montaggio solo sui voli di L1 e L2, a volume 0.2; dagli altri arrivi niente |

- `booking`: lo stesso file per tutti gli arrivi, con `playbackRate` che sale da 1.00 a 1.26 in otto passi uguali (circa quattro semitoni) e volume da 0.38 a 0.5. Il ritmo che stringe e la nota che sale fanno il crescendo.
- Se la chiave ElevenLabs resta senza permesso per i suoni, sintesi in locale come per gli altri: due sinusoidi (1319 Hz, poi 1976 Hz dopo 70 ms) con decadimento di 250 ms, più un clic di rumore di 15 ms all'attacco.
- Nessun suono al cambio di sorriso né agli avatar che compaiono.

## Note per `script.ts`
- `LINES`: nuove `M1b`, `J1c`, `M1c`; `J2` con testo, tts e didascalia nuovi. Ordine come sopra.
- `TEXT.steps`: aggiungere `s5b: "05 I GIOVEDÌ DOPO"`.
- `TEXT.captions`: aggiungere `c5m`; `c5c` con il testo nuovo.
- `TEXT.recurrenceChip`: «Ogni giovedì · 21:00–22:30 · fino al 31 mar».
- `TEXT.tags.win`: funzione `(n) => n === 1 ? "+1 partita" : "+" + n + " partite"`.
- `TEXT.others`: «Altri giocatori».
- `TEXT.montage`: otto voci `{ date: "gio 7 gen", code: "#CC-2R8P" }` ecc.; riga 2 = «Campo B · {date} 21:00 · {code}».
- `buildTimeline`: `montage: { from: S5.from + 7.2, landings: [8.40, 9.30, 10.00, 10.53, 10.97, 11.30, 11.57, 11.77] }`, `rain: { from: S5.from + 11.9, dur: 3.0 }`, `ledger.sadAt: S5.from + 15.3`; S5 dura 19.5.
- `ManagerIcon`: `mood` con `smile1…smile4` (lasciare `smile` come alias di `smile1`).

## Calendario dei giovedì, stato vuoto, barre, voci (Trello #135, round 3)

Sostituisce il «montaggio» dove in conflitto. Durata: S5 26,3 s; stato vuoto +2,0 s (`EMPTY_HOLD`); voci nuove piu lunghe (S4 ≈ 38 s): totale ≈ 92,8 s prima della revisione dei ritmi.

- **Calendario** (`components/Calendar.tsx`): griglia 3x3 (caselle 108x54, x 1436/1556/1676, y 390/452/514) sotto il chip della ricorrenza, che resta fino alla fine di S5. Prima casella «questo gio» (già prenotata: nasce dalla card dell'avviso, che si restringe); poi gio 7 gen … gio 25 feb «Disponibile». Prenotato = verde pieno `#3a6745` (scostamento voluto dall'app, per leggersi da lontano). Il mazzo degli avvisi non c'è più.
- **Prima prenotazione spiegata** (T+8.6 → 13.9, chiavi `exAvatar/exAsk/exFly/exCheck/exNotice/exMirrorEnd` in `S5_AT`): avatar, fumetto «Calcetto gio 7 gen alle 21?», pillola «gio 7 gen?» al Joker, casella specchio sopra il Joker (stessa della casella 1, cambia stato nello stesso frame, anello lime sulla casella 1), pillola «Senza chiedere» (v4; prima «Senza chiamare»), risposta «✓ Prenotato» all'avatar e avviso a Tre Pioppi.
- **Le altre sette**: stesso schema accelerato; ogni volo porta la data, l'arrivo riempie la casella, `booking`, contatore, bollino «✓» sull'avatar. Contatore: `montage.counts` = [exNotice, L2..L8].
- **Didascalie**: `c5m1`–`c5m4` (testi in `script.ts`), `c0` per lo stato vuoto.
- **Tempi legati a chiavi**: `pagesVolume` usa `S5_AT.sad + 1.2`; Overlays/S5 usano `S5_AT.smile/plusFrom/montageFrom`; il chip finisce a S5.to.
- **Stato vuoto**: dopo lo splash il telefono mostra `ChatEmptyState` reale (copy `player.home.empty*`, `ledger.webp` precaricata con `delayRender`) come livello assoluto sopra il thread; sfuma in 6 frame all'invio. S2 e successivi slittano di `EMPTY_HOLD`.
- **Barre «Verifica in corso»**: guidate dal frame (`contact-slide` 1.9 s, `cubic-bezier(.42,0,.58,1)`, sfasamenti 0/0.45/1.1 s). Regola scritta con la classe vera importata da `ResultCard.module.css` (tag `<style>` in `SearchCard`), non piu con il selettore a sottostringa. Verificato con due fotogrammi a 0,5 s (frame 609 e 624): posizioni diverse e diverse tra le tre card.
- **Voci**: modello `eleven_v4_turbo` (accettato dall'API TTS), Joker stability 0.35 / style 0.3, gestore stability 0.4 / style 0.3; testi parlati piu colloquiali (J1b «Senti, hai un campo… ventuno… fino alle ventidue e trenta?», J1c «Allora: …»). Tre varianti di J1b e J1c in `public/voice/takes/` (fuori da git): la 1 e quella in uso.

## Ritmo (SPEC «Ritmo», Trello #135; i tempi di S3/S5 sono ora quelli della v4)

Regola: una cosa alla volta; tempi tutti in chiavi (`EMPTY_HOLD`, `launch`, `chat`, `s3`, `S5_AT`, `GAPS`, `DOTS_S`). Le didascalie c0, c5b e c5m1 restano intere: slittano di 2.4 s (da `S2.from`), 1.6 s (da `montageFrom`, `plusFrom` +0.6) e 2.0 s (da `exAvatar`).
- Stato vuoto da solo 6.9 s, c0 7.7-11.3; digitazione 12 car/s (2.5 frame) derivata da `typeFrom/typeTo`; puntini 1.1 s; S3 con vibrazioni ogni 1.2 s e squillo a 3 cue; S4 con pause 0.4-0.7 s e didascalie con la regola R10 (da `start` a `min(max(end+0.25, start+1.2), inizio successiva - 0.1)`); chip a J1c+1.2 s, salvataggio a J2+0.4 s; «Senza chiamare» su `exNoCall`; avatar «✓ Prenotato» di ritorno con arco verso il basso (non attraversa «Tu»).
- Musica: due istanze incrociate in 2 s sotto J1a (nessun loop), dissolvenza finale 2.0 s. S6 5.0 s. Durata totale ≈ 132 s con le voci v4 turbo.
