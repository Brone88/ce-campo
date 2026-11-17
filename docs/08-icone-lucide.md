# 08 · Icone: mappa Figma → Lucide

Specifica per il ticket Trello #11 «Icone: passare a Lucide». Le risposte dell'utente del 2026-11-17 alle domande
aperte sono già applicate (riepilogo in sezione 6). Chi implementa segue questa tabella: non sceglie
icone per conto suo e non tocca il copy oltre a quanto scritto qui.

- **Pacchetto:** `lucide-react` **1.74.0** (versione esatta, senza `^`). I nomi sotto sono gli export canonici
  verificati sul `.d.ts` di quella versione. Attenzione: nella 1.x alcuni nomi storici sono solo alias
  (`Building2` → `BuildingComplex`, `History` → `RotateCcwClock`, `CircleAlert` → `CircleExclamationPoint`):
  usare il nome canonico.
- **Fonti Figma** (file `7K9SRPcHIBd1wB2kBSV2gw`): dump `docs/figma/metadata-29-223.xml`, `docs/figma/admin/*.txt`,
  più quanto letto via REST il 2026-11-17 e salvato in `docs/figma/icons/`:
  - `nodes-raw.json` — JSON dei contenitori di icone (tipo, misure, stroke, colore);
  - `svg/*.svg` — export SVG di ogni icona distinta (app e admin): è il riferimento per il confronto visivo;
  - `png/sites-*.png`, `png/c1-contact.png`, `png/c2-contact.png` — render delle schermate «Sites mobile».
- **Non letto:** la pagina componenti `90:513` (REST in 429 a ogni tentativo, anche a fine sessione) e i render
  delle Tavole con i glifi di testo (stesso motivo). Vedi «Domande aperte».

## 1. Cosa c'è nel Figma

Tutte le icone vere sono `FRAME` di nome `Icona` (quadrato, fill nascosto) con dentro uno o due `VECTOR` a solo
tratto, estremi e giunzioni arrotondati. Sono 300 istanze nel canvas `29:223` (261 solo a 22px, nella nav), ma le
forme distinte sono poche:

| Forma (export) | Dove compare | Box px | Stroke px | Colore |
|---|---|---|---|---|
| più `svg/73-615.svg` | nav «Prenota» | 22 | 1,375 | attiva `#274c33`, inattiva `#89937d` |
| calendario con due trattini `svg/73-618.svg` | nav «Storico» **e** nav «Calendario» (stesso path), righe account «Preferenze campi» / «Campi» (23), sidebar admin «Disponibilità rilevate» (18) | 22 / 23 / 18 | 1,375 / 1,4375 / 1,125 | come sopra; `#6e8755` nelle righe; `#727d75` in admin |
| persona `svg/73-622.svg` | nav «Account», riga «Dati e sicurezza» (23) | 22 / 23 | 1,375 / 1,4375 | idem |
| fumetto tondo `svg/73-1046.svg` | nav «Chat», riga «Come ti contattiamo» (23) | 22 / 23 | 1,375 / 1,4375 | idem |
| campanella `svg/71-1274.svg` | header giocatore e gestore, header admin | 20 | 1,25 | `#6b786c` (+ pallino 5px `#b4c985`) |
| aeroplanino `svg/71-1242.svg` | pulsante invio del composer «Sites» (cerchio 44 `#2a533b`) | 21 | 1,4875 | `#ffffff` |
| freccia destra `svg/71-1096.svg` | fine riga account giocatore | 18 | 1,125 | `#6e8755` |
| edificio a due volumi `svg/70-697.svg` | righe «Dati struttura» e «La tua posizione» (23), sidebar admin «Strutture» e «Accesso amministratore» (18) | 23 / 18 | 1,4375 / 1,125 | `#6e8755` / `#254d3d` attiva, `#727d75` |
| matita `svg/71-1330.svg` | `btn field-edit-pencil` 44×46 nelle card campo | 20 | 1,4167 | `#193c32` |
| orologio `svg/71-880.svg` | `callback-icon` 47×47 `#eef4e4` r12 (orari chiamate) | 23 | 1,4375 | `#52733c` |
| pallone `svg/71-1217.svg` | `chat-orbit` 78×78 `#e8efdd` r26 (home chat giocatore) | 42 | 2,625 | `#537342` |
| casa `svg/admin-I91-772_91-759.svg` | sidebar admin «Area utente» | 18 | 1,125 | `#727d75` |
| scudo con spunta `svg/admin-91-719.svg` | sidebar admin «Note di progetto» (18), box `note` admin (20) | 18 / 20 | 1,125 / 1,25 | `#727d75` / `#193c32` |

**La regola dello stroke.** In ogni `Icona` lo stroke è `box × 1,5 / 24`: 1,375/22, 1,25/20, 1,4375/23, 1,125/18,
1/16, 2,625/42 danno tutti **`strokeWidth` 1,5** in unità Lucide (viewBox 24). Fanno eccezione solo l'aeroplanino
(1,4875/21) e la matita (1,4167/20), che danno **1,7**.

Tutto il resto che «sembra un'icona» nel Figma è un nodo `TEXT` con un glifo (↑ × → ✓ ☑ □ ‹ › ⌖ ⓘ …): la sezione 3
decide caso per caso.

## 2. Wrapper `Icon`

- **Default globale: `strokeWidth={1.5}`**, `strokeLinecap`/`strokeLinejoin` round (già default Lucide). Le due
  eccezioni a 1,7 (`send`, `edit`) stanno nella mappa del wrapper, accanto al componente: chi usa `<Icon>` non
  passa mai lo stroke.
- **`absoluteStrokeWidth`: non usarlo.** Lucide lo calcola come `strokeWidth × 24 / size` sulla *prop* `size`, non
  sulla larghezza CSS: con la larghezza data dal contesto sbaglierebbe. Non serve nemmeno: il rapporto
  stroke/box del Figma è costante, quindi un `strokeWidth` in unità viewBox scala già giusto a ogni misura.
- **Dimensioni.** La larghezza la dà il contesto (`width` sul contenitore dell'icona), l'altezza `aspect-ratio: 1`:
  resta la regola attuale. Lucide però scrive sempre gli attributi `width="24" height="24"` sull'`<svg>`
  (`width ?? size ?? 24`, non si possono togliere passando `undefined`). L'attributo `width` è già scavalcato da
  `width: 100%`; l'attributo `height` invece vince su `aspect-ratio` e va riportato ad automatico:
  `.icon { display: block; width: 100%; height: auto; aspect-ratio: 1; }`. `height: auto` qui annulla un
  attributo, non dichiara un'altezza: nessun valore fisso, né nel wrapper né nei contenitori. **Accettato
  dall'utente.**
- **Accessibilità.** Sempre decorativa: `aria-hidden="true"` (Lucide lo mette da solo se non riceve prop a11y) e
  `focusable="false"`. L'etichetta resta sul controllo (`aria-label` già presenti: `composer.sendLabel`,
  `ui.closeLabel`, `ui.dismiss`, `prefs.up`/`prefs.down`, `gestore.prevLabel`/`nextLabel`).
- **Colore.** `currentColor`: lo decide il contenitore con i token esistenti. Nessun colore passato all'icona.
- **Import nominali** (`import { Plus, … } from "lucide-react"`) dentro `Icon.tsx`, con una mappa
  `Record<IconName, LucideIcon>`: nessun altro file importa da `lucide-react`.

### `IconName` da esporre

I nomi attuali `book` e `history` descrivono il disegno a mano, non il Figma (lì «Prenota» è un più e «Storico» è
lo stesso calendario di «Calendario»). Vanno rinominati per forma:

| `IconName` | Export Lucide | Note |
|---|---|---|
| `plus` | `Plus` | era `book` |
| `calendar` | `CalendarDays` | assorbe `history`: stesso path nel Figma |
| `account` | `UserRound` | |
| `chat` | `MessageCircle` | |
| `bell` | `Bell` | |
| `send` | `Send` | aeroplanino; `strokeWidth` 1.7 |
| `close` | `X` | |
| `arrow-right` | `ArrowRight` | |
| `arrow-up` | `ArrowUp` | |
| `arrow-down` | `ArrowDown` | |
| `chevron-left` | `ChevronLeft` | |
| `chevron-right` | `ChevronRight` | |
| `selected` | `SquareCheck` | |
| `edit` | `Pencil` | `strokeWidth` 1.7 |
| `building` | `BuildingComplex` | righe account, sidebar admin |
| `map-pin` | `MapPin` | riga «La tua posizione» |
| `card` | `CreditCard` | riga «Abbonamento» |
| `chart` | `ChartColumn` | sidebar admin «Report consumi» |
| `radio-off` | `Circle` | pallino vuoto di `ActionButton` variante `radio` e di `RadioChoice` |
| `radio-on` | `Circle` | stesso cerchio, pieno (`fill="currentColor"`) |

## 3. Tabella: un uso per riga

`strokeWidth` = stroke Figma × 24 / larghezza. «def.» = default 1,5 del wrapper. Le larghezze marcate *stimata* non
sono misure di un vettore Figma (il nodo è un glifo di testo, o il JSON non era leggibile): sono scelte per
restare nel box del controllo attuale e vanno confermate a occhio su staging.

### 3.1 Passano a Lucide

| # | Codice | Nodo Figma | Lucide | Largh. px | Stroke px | `strokeWidth` | Colore / note |
|---|---|---|---|---|---|---|---|
| 1 | `BottomNav.tsx` giocatore «Prenota» (`icon: "book"`) | `73:615` Icona › VECTOR `73:616` | `Plus` | 22 | 1,375 | def. | già `currentColor`; stesso disegno di Lucide |
| 2 | `BottomNav.tsx` giocatore «Storico» (`icon: "history"`) | `73:618` Icona › `73:619`+`73:620` | `CalendarDays` | 22 | 1,375 | def. | nel Figma è un calendario, non un orologio |
| 3 | `BottomNav.tsx` gestore «Calendario» | `73:778` Icona (stesso path di `73:618`) | `CalendarDays` | 22 | 1,375 | def. | |
| 4 | `BottomNav.tsx` «Account» (giocatore e gestore) | `73:622` Icona › `73:623`+`73:624` | `UserRound` | 22 | 1,375 | def. | |
| 5 | `BottomNav.tsx` gestore «Chat» | `73:1046` Icona | `MessageCircle` | 22 | 1,375 | def. | la più vicina: fumetto tondo con coda in basso a sinistra |
| 6 | `gestore/Bell.tsx` (`Icon name="bell"`) | `71:1274` Icona › `71:1275` (header) | `Bell` | **20** | 1,25 | def. | oggi `.bell { width: 22px }` → 20; pallino `.dot` 5px (oggi 6) |
| 7 | `Composer.tsx` `t("composer.send")` «↑» | Sites: `71:1241` BUTTON (cerchio 44, `#2a533b`) › `71:1242` Icona › `71:1243`+`71:1244`. Tavole: TEXT `31:269` «↑» | `Send` | 21 | 1,4875 | **1.7** | bianco (`--color-on-primary`) su `.send`. **Deciso dall'utente**: aeroplanino, non «↑» |
| 8 | `Dialog.tsx` `t("ui.close")` «×» | TEXT `71:1596` «×» (17×29) in `71:1595` dialog; stesso glifo nei dialog admin: Arimo 25px `#83947a` | `X` | 22 *stimata* | — (glifo) | def. | la croce del glifo misura ~11px nel render `png/sites-71-1536.png`; `X` a 22 dà 11. `.close` resta 32 |
| 9 | `Toast.tsx` `t("ui.close")` «×» | nessun toast nel Figma | `X` | 18 *stimata* | — | def. | in proporzione al glifo attuale (20px contro 24 del dialog) |
| 10 | `player/Prefs.tsx` `t("prefs.upGlyph")` «↑» | Tavole: dentro il testo `52:830` «Incluso · 2,4 km · ↑ Sposta su / ↓ giù» (nessun nodo proprio) | `ArrowUp` | 16 *stimata* | — | def. | il codice ne ha già fatto un pulsante tondo 32 con `aria-label`: è un pittogramma di controllo |
| 11 | `player/Prefs.tsx` `t("prefs.downGlyph")` «↓» | come sopra | `ArrowDown` | 16 *stimata* | — | def. | |
| 12 | `gestore/Calendar.tsx:211` `t("gestore.prev")` «‹» | Tavole: dentro il testo `52:1027` / `54:569` «● Giorno ○ Settimana ‹ Oggi ›» | `ChevronLeft` | 16 *stimata* | — | def. | pulsante con `aria-label` |
| 13 | `gestore/Calendar.tsx:215` `t("gestore.next")` «›» | come sopra | `ChevronRight` | 16 *stimata* | — | def. | |
| 14 | `player/Account.tsx:32` e `gestore/Account.tsx:50`: `Row indicator={t("gestore.home.x-3")}` «→» | giocatore: `71:1096` Icona › VECTOR (18px, `#6e8755`); gestore: TEXT `70:702` «→» 14px | `ArrowRight` | 18 | 1,125 | def. | **si sposta a fine riga** come nel Figma: la colonna «Indicatore» la prende l'icona di testa (sezione 4.2). `--color-accent` |
| 15 | `CalendarGrid.tsx:146` `t("calendar.selectedGlyph")` «☑» | TEXT `54:604` «☑» in `54:603` «Ven 30 / Selezionato» (nodo di solo glifo) | `SquareCheck` | 16 *stimata* | — | def. | solo lo stato selezionato; gli altri marcatori di cella restano glifi (3.2) |
| 16 | — | — | — | — | — | — | «⌖ Usa la mia posizione» **resta copy** (deciso): vedi 3.2 |
| 17 | `gestore/NotificationDetail.tsx:88` + `Gestore.module.css:180` `.back::before { content: "\2039" }` | frame `137:2867` «‹ Torna alle notifiche» (JSON non disponibile: letto dal render) | `ChevronLeft` + la parola | 14 *stimata* | — | def. | **confermato dall'utente** |

Come cambiano i componenti (solo ciò che serve alla mappa):

- `Row`: la riga 14 non passa più dal testo di `indicator` ma dalle due prop nuove `icon` e `arrow` (sezione 4.2).
  `indicator` resta `string`.
- Composer, Dialog, Toast: lo `<span className={styles.glyph}>` diventa il contenitore dell'icona con la sola
  `width` della tabella; `font-size`/`line-height` del glifo spariscono.
- Icona accanto a una parola (riga 17): contenitore `inline-block` con la sola `width`,
  `vertical-align: middle` e il margine destro che il glifo ha già oggi (`--space-2` in `.back::before`). Niente
  flex: il contenuto è testo.
- Cella selezionata (riga 15): l'icona sta nella cella al posto del glifo, `inline-block` + `vertical-align:
  middle`, larghezza sul contenitore.

### 3.2 Restano copy

Il glifo è scritto dentro lo stesso nodo di testo dell'etichetta: per la regola «il copy del design vince» non
si toglie e non si sostituisce.

| Codice | Nodo Figma | Motivo |
|---|---|---|
| `calendar.legend.*`: «… Da verificare», «✓ Verificato», «✦ Affidato a {agentName}», «● {serviceName}», «↗ Esterno», «× Chiuso», «! Conflitto» (`CalendarGrid.tsx`) | TEXT unici `70:603` «✓ Verificato», `70:604`, `70:605`, `70:606` … | Un nodo per voce, glifo nel font. **Tutto o niente**: `CalendarGrid.tsx:143` e `Calendar.tsx:258` ricavano il marcatore di cella dal primo «token» della stringa di legenda. Finché la legenda è copy, i marcatori di cella restano quei glifi; spostarne anche uno solo su Lucide rompe la derivazione e disallinea legenda e griglia |
| `Calendar.tsx:258` `Row indicator` «✦» delle deleghe attive | derivato dalla legenda | come sopra |
| `adm.open` «Apri ↗» | TEXT unico (admin `list`, `btn`) | glifo nell'etichetta |
| `adm.prev` «← Indietro», `adm.next` «Continua →», `adm.rp.opBack` «← Torna al report» | TEXT unici (wizard 0–5) | idem |
| `adm.list.new` «+ Nuova struttura», `adm.fld.add` «+ Aggiungi campo», `adm.cw.addRange` «+ Fascia», `adm.cw.addException` «+ Eccezione per data», `adm.wz.addField` | TEXT unici | idem |
| `gestore.structure.aggiungi-campo` «+ Aggiungi campo», `gestore.channels.aggiungi-una-seconda-fascia` | TEXT unico in `71:1301` | idem (nel render il «+» è nel font del pulsante) |
| `account.canale-principale` «✓ Canale principale» | TEXT `71:1171` | idem |
| `prefs.preferenze-sincronizzate` «✓ Preferenze sincronizzate» | TEXT `52:880` | idem |
| `gestore/Account.tsx:74` «✓ Telefono verificato…» | TEXT `70:720` | idem. Nota a margine: qui il «✓» è scritto nel TSX e non nella chiave di copy; non è materia di questo ticket |
| `position.useLocation` «⌖ Usa la mia posizione» | `106:2955`–`106:2956` | deciso dall'utente: resta copy, la stringa non si tocca |
| `position.storedNote` «Preferenza salvata sul dispositivo  ⓘ» | TEXT unico `106:2968` | un solo nodo; caso limite (sezione 5) |
| `alt.line`, `conflict.*` «… → …», prompt «… ↗» della chat gestore, «Apri {agentName} lato gestore ↗» | TEXT unici (`51:880`, `70:545`, `70:547`, `71:1236`) | la freccia è punteggiatura della frase |
| ~~`ActionButton.module.css` `content: "\25CB"` / `"\25CF"` (radio ○ / ●)~~ | TEXT «● Automatica» / «○ Scelta manuale», «● Giorno ○ Settimana» | **Spostato su Lucide (2026-11-17, richiesta utente):** i glifi del font erano disallineati. Ora `ActionButton` variante `radio` rende `Icon` `radio-off` = `Circle` e `radio-on` = `Circle` pieno (`fill: currentColor`), 14px, stroke def. Il disegno ● / ○ del Figma resta. Le scelte a due voci usano `RadioChoice` (stesse icone, senza pulsante): caso 13 |
| `ResultCard.module.css:32` « · » | — | separatore, non icona |
| `<svg>` in `admin/ui.tsx` | — | grafico a barre, non icona |
| `select` nativi (`FieldSelect` è un `<select>` senza `appearance: none`), checkbox e radio admin (`accent-color`) | admin: `Frame` 10×6 (chevron, stroke 1,5), 15/18/20 (spunta bianca) | sono il disegno dei controlli nativi del browser catturato nel mockup: restano nativi. Se un giorno si ridisegnano: `ChevronDown` e `Check` |

### 3.3 Chiavi che smettono di essere rese

`generated.ts` non si modifica a mano, e le chiavi non si cancellano: semplicemente non vengono più lette.

- Non più lette dopo il ticket: `composer.send`, `ui.close`, `prefs.upGlyph`, `prefs.downGlyph`, `gestore.prev`,
  `gestore.next`, `calendar.selectedGlyph` (in `core.ts` / `app.ts`: si possono togliere), e `gestore.home.x-3`
  (generata: resta nel file). `action.modifica` esce da `gestore/Fields.tsx` ma resta in uso in
  `player/SearchRecap.tsx`.
- Già oggi non lette, nessuna azione: `chat.x`, `gestore.home.x` («•» è il puntino del marchio accanto alla «o»,
  `71:1204`/`71:1205`), `delegation.multi.x` / `x-2`, `gestore.structure.x-2`, `gestore.channels.x-2`,
  `gestore.calendar.x` / `x-2`, `action.automatica` / `action.scelta-manuale`.

## 4. Icone del Figma da aggiungere al codice

Quattro aggiunte sono **nel perimetro di #11** (4.1–4.4). Ognuna è descritta fino al CSS, perché chi implementa
non deve rileggere il Figma. I colori del mockup «Sites» si mappano sui token di `web/src/styles/tokens.css`
(stile Tavole, D7), non si copiano in esadecimale:

| Figma | Token |
|---|---|
| `#ffffff` fondo | `--color-surface` |
| `#e5e8e1` / `#e0e6d8` bordo | `--color-rule` |
| `#193c32` / `#254d3d` icona o testo attivo | `--color-text` / `--color-primary` |
| `#6e8755` icone delle righe account | `--color-accent` |
| `#6b786c` / `#727d75` campanella, voce admin inattiva | `--color-muted` |
| `#eaf0e4` voce admin attiva, hover | `--color-section` |
| raggio 10 / 8 | `--radius-sm` |

### 4.1 Matita «modifica campo» — `gestore/Fields.tsx`

Figma: `71:1329` `btn field-edit-pencil`, 44×46, fondo bianco, bordo 1px `#e5e8e1`, raggio 10, dentro la riga del
campo `71:1320` (312×142): a destra, a 13px dal bordo, centrato in verticale. Dentro, `71:1330` Icona 20px
`#193c32`, stroke 1,4167.

- **Cosa cambia.** Oggi ogni riga ha in `controls` un `ActionButton` secondario con il testo «Modifica»
  (`action.modifica`). Quel pulsante diventa il pulsante-icona; l'azione resta `setEditing(f)`. La riga non è e
  non diventa cliccabile: l'unico bersaglio è la matita. `Structure.tsx` non elenca campi: niente da fare lì.
- **Markup.** `<button type="button" className={g.iconBtn} aria-label={t("gestore.structure.modifica-campo")}
  onClick={() => setEditing(f)}><span className={g.iconBtnIcon}><Icon name="edit" /></span></button>`.
  L'etichetta accessibile è la chiave esistente `gestore.structure.modifica-campo` («Modifica campo», il titolo
  del dialog nel Figma): il Figma non dà altro testo per il pulsante e non serve una chiave nuova.
- **CSS** (in `Gestore.module.css`):

  ```css
  .iconBtn {
    display: flex;            /* ha un nodo figlio da centrare: l'icona */
    align-items: center;
    justify-content: center;
    width: 44px;
    aspect-ratio: 1;
    flex-shrink: 0;
    border: 1px solid var(--color-rule);
    border-radius: var(--radius-sm);
    background: var(--color-surface);
    color: var(--color-text);
  }
  .iconBtn:hover { background: var(--color-section); }
  .iconBtnIcon { width: 20px; }
  ```

  Il frame è 44×46: i 46 sono l'altezza dei pulsanti «Sites», che D7 non adotta. Qui il pulsante è quadrato
  (larghezza + `aspect-ratio`, come `.round` del composer e `.close` del dialog), senza altezza dichiarata.
  Il margine destro lo dà già `.controls` di `Row` (`--space-3`, 12px contro i 13 del frame).
- **Ticket #12** («visual placeholder»): aggiungerà il `field-visual` a sinistra, nella colonna «Indicatore» della
  stessa riga. La matita vive in `controls`, a destra: nessun conflitto, non toccare la colonna di sinistra.

### 4.2 Icone di testa delle righe account — `Row`, `player/Account.tsx`, `gestore/Account.tsx`

Figma: `71:1089` e `70:696` `account-shortcuts`. Ogni riga ha un'icona 23px `#6e8755` a 20px dal bordo sinistro,
il testo a 58px, e — nel frame giocatore — una freccia 18px `#6e8755` a 20px dal bordo destro
(`png/sites-71-1073.png`, `png/sites-70-679.png`).

- **Dove va.** L'icona di testa è il «simbolo» della riga: entra nella **colonna «Indicatore»** di `Row` (64px,
  con il suo filetto a destra: è lo stile Tavole e non si toglie). La freccia, che oggi occupa quella colonna come
  testo «→», **passa a fine riga**, dove la mette il Figma. È lo stesso ordine del frame: icona, testi, freccia.
- **`Row`, nuove prop** (entrambe opzionali; `indicator` resta `string` ma diventa opzionale: una riga ha
  `indicator` oppure `icon`):
  - `icon?: IconName` — resa nella colonna indicatore al posto del testo:
    `<span className={styles.indicator} aria-hidden="true"><span className={styles.indicatorIcon}><Icon name={icon} /></span></span>`;
  - `arrow?: boolean` — dopo `.details`, anche dentro il `Link` (è decorativa, non un controllo):
    `<span className={styles.arrow} aria-hidden="true"><Icon name="arrow-right" /></span>`.
- **CSS** (in `Row.module.css`):

  ```css
  /* dentro .indicator il centraggio lo fa già lo strut ::after: niente flex */
  .indicatorIcon {
    display: inline-block;
    width: 23px;
    color: var(--color-accent);
    vertical-align: middle;
  }
  /* .row è già flex: la freccia è un suo figlio */
  .arrow {
    align-self: center;
    width: 18px;
    flex-shrink: 0;
    margin-right: var(--space-5);
    color: var(--color-accent);
  }
  .muted .indicatorIcon,
  .muted .arrow { color: inherit; }
  ```

  Nessuna altezza: l'icona prende la larghezza del suo contenitore e `aspect-ratio: 1` dal wrapper.
- **Mappa delle righe** (tutte con `arrow`, senza più `indicator={arrow}`; la variabile `arrow` e la lettura di
  `gestore.home.x-3` spariscono dai due file):

  | File | Riga (chiave del titolo) | `icon` | Lucide | Origine |
  |---|---|---|---|---|
  | `player/Account.tsx` | `account.preferenze-campi` | `calendar` | `CalendarDays` | Figma `71:1090` |
  | `player/Account.tsx` | `account.la-tua-posizione` | `map-pin` | `MapPin` | il Figma `71:1098` riusa l'edificio di «Dati struttura» (copia-incolla): scelto il segnaposto |
  | `player/Account.tsx` | `account.come-ti-contattiamo` | `chat` | `MessageCircle` | Figma `71:1104` |
  | `player/Account.tsx` | `account.dati-e-sicurezza` | `account` | `UserRound` | Figma `71:1110` |
  | `gestore/Account.tsx` | `gestore.home.dati-struttura` | `building` | `BuildingComplex` | Figma `70:697` |
  | `gestore/Account.tsx` | `gestore.home.campi` | `calendar` | `CalendarDays` | Figma `70:703` |
  | `gestore/Account.tsx` | `gestore.home.abbonamento` | `card` | `CreditCard` | nessuna icona nel Figma (`70:709`): scelta qui |
  | `gestore/Account.tsx` | `gestore.home.notifiche` | `bell` | `Bell` | nessuna icona nel Figma (`70:712`): scelta qui, la stessa campanella dell'header che porta alle notifiche |

  Tutte a 23px con lo stroke di default (1,4375/23 = 1,5).

### 4.3 Sidebar admin — `admin/AdminLayout.tsx` + `AdminLayout.module.css`

Figma: `I91:772;91:746` `nav`. Ogni voce è 199×44, raggio 8; icona 18px a 15px dal bordo sinistro, etichetta 13px a
13px dall'icona. Voce attiva: fondo `#eaf0e4`, icona e testo `#254d3d`, testo 700. Inattiva: icona e testo
`#727d75`, testo 400.

- **Solo le due voci che esistono**: le voci del mockup («Disponibilità rilevate», «Area utente», …) non si aggiungono.

  | Voce | `icon` | Lucide | Origine |
  |---|---|---|---|
  | `adm.nav.structures` «Strutture» | `building` | `BuildingComplex` | Figma `I91:772;91:748` |
  | `adm.nav.report` «Report consumi» | `chart` | `ChartColumn` | nessuna voce nel Figma: scelta qui (la pagina è fatta di grafici a barre) |

- **Markup.** Dentro ogni `NavLink`:
  `<span className={styles.linkIcon}><Icon name="building" /></span>{t("adm.nav.structures")}`.
- **CSS.** La voce ora ha un nodo figlio da affiancare al testo, quindi è flex:

  ```css
  .link {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);   /* invariato */
    border-radius: var(--radius-sm);          /* invariato */
    color: var(--color-muted);
  }
  .current {
    background: var(--color-section);         /* invariato */
    color: var(--color-primary);
    font-weight: 700;                         /* invariato */
  }
  .linkIcon { width: 18px; flex-shrink: 0; }
  ```

  L'icona eredita il colore con `currentColor`: è il colore della voce a cambiare tra attiva e inattiva, come nel
  Figma (icona e testo hanno lo stesso colore). Nessuna altezza sulla voce: la danno il padding e il testo.
  Il pulsante «Esci» resta senza icona.

### 4.4 Campanella nell'header del giocatore — `AppHeader`, `frames.tsx`, `player/Home.tsx`

Figma: `71:1274` Icona 20px `#6b786c` in `71:1269`, ultimo elemento a destra dell'header (a 26px dal bordo). Il
pallino `71:1276` **non** si rende.

- **Solo decorativa** (deciso dall'utente): nessun link, nessun pallino, nessuna etichetta. È uno `<span>` con
  `aria-hidden="true"`, non un pulsante e non focalizzabile.
- **Componente.** In `components/AppHeader/` un piccolo export `HeaderBell`:
  `<span className={styles.bell} aria-hidden="true"><Icon name="bell" /></span>` con, in `AppHeader.module.css`,
  `.bell { display: block; width: 20px; color: var(--color-muted); }`. Non si riusa `gestore/Bell.tsx`, che è un
  `NavLink` con una query sulle verifiche.
- **Dove si monta.** `AppHeader` ha già la prop `bell` («sempre l'ultimo elemento a destra»): si passa
  `bell={<HeaderBell />}` in
  - `PlayerFrame` (`pages/frames.tsx:27`);
  - `player/Home.tsx`, nella `ChatView` del giocatore (prop `bell`, come fa `gestore/Home.tsx:53`): lì sta dopo
    «Nuova chat».

  **Non** in `PlainFrame` (accesso, registrazione, admin): quelle schermate usano lo stesso `AppHeader` ma non sono
  l'area del giocatore.
- La campanella del gestore (riga 6) resta com'è, link e pallino compresi; cambia solo la larghezza a 20.

### 4.5 Fuori perimetro (deciso)

| Figma | Lucide più vicina | Perché resta fuori |
|---|---|---|
| Pallone `chat-orbit` `71:1216` › `71:1217` (42px, stroke 2,625, `#537342`) | nessuna: Lucide non ha un pallone da calcio | non è nel codice; se servirà è un SVG proprio (`svg/71-1217.svg`) |
| Orologio `callback-icon` `71:879` › `71:880` (23px) | `Clock` | non è nel codice |
| Chevron «›» a fine riga nelle card di «Notifiche» (`137:2867`) | `ChevronRight` | `spec-32-notifiche.md` ha scelto la riga con indicatore |
| Box `note` admin: scudo con spunta `91:719` (20px) | `ShieldCheck` | `InfoNote` è solo testo |
| Campanella nell'header admin (`I91:541;91:536`) | `Bell` | l'admin non ha notifiche |
| Glifi a nodo proprio non resi dal codice: «✓» / «×» in `Indicatore` (`53:545`, `53:551`), «□» (`54:592`), «↗» (`70:524`), «✓» 24px di `wizard-success` | `Check`, `X`, `Square`, `ArrowUpRight` | non sono nel codice |
| Icona 16px in `chat-mode` `71:1211` | — | il nodo non viene più reso |
| Avatar «BA» 32px accanto alla campanella del giocatore (`145:2861`) | — | non è un'icona |

Nota sull'edificio: nel Figma è il vecchio disegno a due volumi affiancati. In `lucide-react` 1.74.0 l'alias
`Building2` punta a `BuildingComplex` (torre centrale con due ali): resta la più vicina tra quelle disponibili
(`Building` è un volume solo), ma non è identica.

## 5. Casi limite decisi

1. **Invio del composer: `Send`** (deciso dall'utente). Le Tavole hanno il testo «↑», le schermate Sites
   l'aeroplanino vettoriale `71:1242`: vale il secondo, con la sua misura (21) e il suo stroke (1,7).
2. **Nav: `book` → `Plus`, `history` → `CalendarDays`.** Il codice attuale disegna un libro e un orologio che nel
   Figma non esistono.
3. **`CalendarDays` e non `Calendar`.** Il Figma ha due trattini corti sotto la riga dell'intestazione;
   `Calendar` è vuoto, `CalendarDays` ha i puntini (sei invece di due), `CalendarRange` ha barre lunghe,
   `CalendarMinus2` un trattino solo al centro. Viste tutte le 26 varianti `Calendar*` della 1.74.0.
4. **`UserRound` e non `User`.** Le spalle nel Figma sono una cupola da x=4 a x=20, come `UserRound`; la testa
   (r=4) è quella di `User`. Ha prevalso la sagoma del corpo.
5. **Righe account: icona nella colonna «Indicatore», freccia a fine riga.** È l'ordine del Figma dentro la
   struttura della `Row` Tavole: la colonna con il filetto resta, cambia solo che cosa contiene.
6. **«La tua posizione» → `MapPin`**, non l'edificio del frame: lì è la stessa icona di «Dati struttura», un
   riuso del mockup. «Abbonamento» → `CreditCard` e «Notifiche» → `Bell`: il Figma non dà icone a quelle due righe.
7. **Matita quadrata 44, non 44×46**, e al posto del pulsante «Modifica» esistente, non in aggiunta.
8. **Sidebar admin: cambia anche il colore del testo** (muted / primary), perché nel Figma icona ed etichetta
   condividono il colore e l'icona usa `currentColor`. «Report consumi» → `ChartColumn`, scelta senza riscontro
   nel Figma.
9. **Legenda e marcatori di cella del calendario → restano copy**, in blocco (motivo in 3.2). Unica eccezione la
   cella selezionata «☑», che nel Figma è un nodo di solo glifo e nel codice ha già una chiave sua.
10. **Su/giù delle preferenze e ‹ › del calendario → Lucide**, anche se nel Figma stanno dentro una frase: il
    codice li ha già separati in pulsanti con etichetta accessibile (chiavi `TODO(copy:app)`), quindi sono
    pittogrammi di controllo e non parole del design.
11. **«‹ Torna alle notifiche» → `ChevronLeft` + parola** (confermato), mentre «← Indietro» dell'admin resta
    copy: nel primo il glifo è già una decorazione CSS fuori dalla chiave, nel secondo è nella stringa del design.
12. **«⌖ Usa la mia posizione» e «… ⓘ» restano copy** (deciso).
13. **Radio ○ / ●** → Lucide `Circle` vuoto / pieno (14px) dentro `ActionButton` variante `radio` (2026-11-17, richiesta utente: i glifi del font erano disallineati).
    Nelle schermate Sites i due pulsanti «Giorno / Settimana» non hanno alcun glifo: è materia del ticket #17.
    **Scelte a due voci → in riga, fuori dai pulsanti** (2026-11-17, richiesta utente: «sono solo 2 opzioni, mettile in
    orizzontale fuori dai bottoni»). Componente `RadioChoice` + `RadioChoiceGroup` (`web/src/components/RadioChoice`):
    pallino 14px + parola a `--font-size-md`, peso 400 e stesso colore per entrambe le voci (lo stato lo porta il
    pallino, così la riga non si sposta al cambio), 8px tra pallino e parola, 20px tra le voci, a capo se non entrano.
    Nessun bordo né riempimento; area di tocco 45px dal padding verticale (12 + riga 21 + 12), nessuna altezza.
    Disabilitato: solo `--color-disabled-text`. Convertiti: «Giorno / Settimana» del calendario gestore — è il disegno
    delle Tavole, testo `52:1027` / `54:569` «● Giorno ○ Settimana» —, «Automatica / Scelta manuale» di `ModeSelector`
    e del riepilogo in chat: questi due nelle Tavole sono istanze `Action / ○ Automatica` 310×48 impilate (`51:492`,
    `51:494`), quindi qui la richiesta dell'utente prevale sul Figma. Restano pulsanti `ActionButton` `radio` i gruppi
    a tre voci (motivi di occupazione e di conflitto) e la scelta del campo in `CheckAnswer`, che ha un numero di voci
    variabile e nomi liberi.
14. **Campanella a 20px** (oggi 22): il Figma dà 20 nell'header e 22 solo nella nav. Quella del giocatore è
    decorativa, senza pallino.

## 6. Domande: risposte e punti rimasti

Risposte dell'utente (2026-11-17), già applicate sopra:

| Domanda | Risposta |
|---|---|
| Invio: «↑» o aeroplanino? | **`Send`**, 21px, `strokeWidth` 1.7 |
| «‹ Torna alle notifiche» → `ChevronLeft`? | sì |
| `height: auto` nel wrapper? | accettato |
| Matita «modifica campo» | nel perimetro (4.1) |
| Icone di testa delle righe account | nel perimetro (4.2) |
| Sidebar admin | nel perimetro, solo «Strutture» e «Report» (4.3); la campanella admin resta fuori |
| Campanella nell'header giocatore | nel perimetro, solo decorativa (4.4) |
| «⌖ Usa la mia posizione», legenda | restano copy |

Rimasti aperti:

1. **`90:513` (componenti)** non è stata letta: la REST ha risposto 429 a ogni tentativo. Va riletta quando la
   quota si azzera, per controllare che non contenga icone assenti da questa tabella.
2. **Larghezze *stimate*** (righe 8–13, 15, 17): da confermare a vista su staging; non esiste un vettore Figma da
   cui misurarle.
3. **Tre icone senza riscontro nel Figma**, scelte qui: `CreditCard` («Abbonamento»), `Bell` («Notifiche» nelle
   righe account), `ChartColumn` («Report consumi»). Da guardare su staging.
