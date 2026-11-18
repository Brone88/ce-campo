# Spec #12/#13 — Visual del campo, foto, campo preferito per formato

## 0. Fonti

| File | Cosa |
|---|---|
| `png/campi-riga-71-1320.png` | Figma `71:1320`, riga lista campi (312×142, 1x) |
| `png/campi-modifica-71-1536.png` | Figma `71:1536`, dialog «Modifica campo» (390×844, 1x) |
| `png/campi-aggiungi-124-2866.png` | Figma `124:2866`, dialog «Aggiungi campo» (390×844, 1x) |
| `png/campo-dialog-riferimento.png` | `image.png` della card Trello: riferimento per l'anteprima del dialog |
| `svg/Vector.svg`, `Vector-1.svg`, `Vector-2.svg` | i 3 SVG Trello (contorno 65×110, linea 62×19, cerchio 25×25), già ruotati di 16° |

File Figma `7K9SRPcHIBd1wB2kBSV2gw`. La REST `/v1/images` ha dato 429: i render vengono dall'MCP `get_screenshot`, che non scala oltre 1x.
I frame sono mockup «Sites mobile» (pill MOCKUP, `digital mop®`): si prendono struttura, ordine e testi; colori, raggi e bottoni restano quelli dei token e dei componenti esistenti, salvo dove indicato sotto.

Sezioni 1–5: spec approvata (dal piano). Sezioni 6–7: **progettate fuori Figma**, copy **proposto** (`TODO(copy:app)` / `TODO(copy:adm)`).
Sezioni 8–9: **progettate fuori Figma** (richieste dell'utente dopo #12/#13). Nel Figma non c'è nessun pattern di icona info, tooltip o bottom sheet: l'outline offline (`docs/figma/outline-29-223.txt`) ha solo «Informazione contestuale» (= `InfoNote`) e il frame `dialog` `71:1595`; `copy.json` non contiene «Informazioni». L'MCP Figma ha esaurito la quota: verifica fatta solo sulle fonti offline.

## 1. Token (`web/src/styles/tokens.css`)

```css
--color-pitch-5: #dce7ce;
--color-pitch-7: #cfe3d2;
--color-pitch-8: #cfe0e0;
--color-pitch-9: #e6e3c8;
--color-pitch-11: #c5d9b4;
--color-pitch-line: #8fae73;
--color-pitch-label: #72945b;
```

## 2. `PitchIcon` (SVG composto)

```svg
<svg viewBox="-11.72 0.12 88.44 109" fill="none" xmlns="http://www.w3.org/2000/svg">
  <g stroke="currentColor" stroke-opacity="0.4">
    <path d="M14.6948 0.618652L76.2156 18.2594L50.3057 108.618L-11.2151 90.9773L14.6948 0.618652Z"/>
    <path transform="translate(1.602 45.317)" d="M0.137695 0.480469L61.6584 18.1213"/>
    <path transform="translate(19.997 42.115)" d="M24.0385 15.8111C22.2117 22.1818 15.5664 25.8653 9.19572 24.0386C2.82504 22.2118 -0.858533 15.5665 0.968231 9.19578C2.79499 2.8251 9.44034 -0.858471 15.811 0.968293C22.1817 2.79506 25.8653 9.4404 24.0385 15.8111Z"/>
  </g>
</svg>
```

`vector-effect="non-scaling-stroke"` sui path: lo stroke resta 1px a ogni scala. Colore dal contesto: `color: var(--color-pitch-line)`. Dimensione: `width` + `aspect-ratio: 88.44 / 109`, mai un'altezza.

## 3. Riga lista gestore (`71:1320`: 312×142, bordo 1px #e1e7d9, radius 14, bianco)

- `field-visual`: 65px a sinistra, `align-self: stretch` (la riga ha `min-height`: niente altezze ripetute), `flex-shrink: 0`, `position: relative; overflow: hidden`, sfondo `var(--color-pitch-N)`. Nessun radius (lo clippa `.row`). Nessun divisore: nel render 1x tra visual e testo non si vede uno stroke (da riconfermare a 2x quando la REST torna disponibile).
- Valori del frame, di riferimento: font Inter; titolo Medium 13; meta Regular 10 #6d786c. Sono già nel `Row` attuale con i suoi token: non toccare se non serve.
- Campo: `PitchIcon` largo 88.44px, centrato in assoluto (`top: 50%; left: 50%; transform: translate(-50%, -50%)`), tagliato dalla colonna (≈11px per lato).
- Etichetta `{n} vs {n}` (chiave esistente `gestore.fields.versus`; togliere il TODO «5 vs 5 fisso»): 8px Regular, `line-height: 1`, `letter-spacing: 1.44px`, `var(--color-pitch-label)`, `position: absolute; left: 10px; bottom: 10px`.
- Colonna testo a 16px dal visual; titolo e meta restano quelli del `Row` attuale.
- `Row`: nuovo slot `visual?: ReactNode` alternativo a `indicator` (senza bordo né padding). Lo slot **non** va avvolto in `aria-hidden` come l'indicatore di oggi: dentro `FieldVisual` sono `aria-hidden` solo il campo e l'etichetta, così il badge del preferito (§7.2) resta leggibile.

## 4. Con foto

`<img alt="">` con `position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover` (in flusso spingerebbe la sua altezza intrinseca nel contenitore). Niente campo né etichetta. Lo sfondo `--color-pitch-N` resta sotto e si vede durante il caricamento. `onError` → torna al placeholder.

## 5. Dialog, blocco «Foto del campo»

Primo del form, sopra «Nome del campo»; colonna con gap 10px, poi 12px al campo successivo.

1. Label «Foto del campo» (Regular 14).
2. Anteprima: `height: 148px` (unica altezza, sul contenitore), `border-radius: 12px`, `overflow: hidden`, sfondo `var(--color-pitch-N)`. Superficie piatta, come `campo-dialog-riferimento.png` e **non** come il box interno più scuro del Figma: campo intero (≈88px) + «N vs N» alla sua destra, coppia centrata nei due assi, testo `var(--color-text)`. Si aggiorna al cambio di «Giocatori per squadra». Con foto: img a tutta anteprima (§4).
3. Bottone secondario «Carica foto»: alto 36px, radius 10px, bordo 1px `var(--color-rule)`, Semi Bold 13.
4. Hint «JPG, PNG o WebP · massimo 5 MB» (Regular 11, `var(--color-muted)`).

Footer: «Salva campo» + «Annulla». Titolo «Aggiungi campo» in creazione, «Modifica campo» in modifica.

Copy fuori Figma, approvato (`TODO(copy:app)`): «Sostituisci foto», «Rimuovi foto» (bottone testuale accanto, gap 10px), «Caricamento…», «Formato non supportato. Usa JPG, PNG o WebP.», «La foto supera i 5 MB.», «Caricamento non riuscito. Riprova.» (gli errori prendono il posto dell'hint, colore `var(--color-danger)`).

## 6. ResultCard con visual (variante `card`) — fuori Figma

**Scelta.** Colonna a sinistra come nella riga gestore, ma **solo sulla testa** della card; le azioni diventano un piede a tutta larghezza. Una colonna alta quanto tutta la card toglierebbe 72px ai bottoni («Autorizza questa alternativa» a 320px non ci starebbe) e ridurrebbe la foto a una striscia. Un banner in alto raddoppierebbe l'altezza delle card in una lista di ricerca.

**Senza `visual`** (Home, gli altri widget `result_card`): markup e CSS di oggi, invariati.

**Albero (solo con `visual`)**
```
article.card.withVisual[data-state]
  div.head
    FieldVisual variant="card" className={styles.visual}   (campo ed etichetta aria-hidden, img alt="")
    div.body
      p.status · h3.title · p.field · p.meta
  div.actions            (solo se ci sono children)
```

**CSS (`ResultCard.module.css`)**
- Colore del bordo in una custom property, così bordo e divisori restano in passo: `.card { --card-rule: var(--color-rule); border: 1px solid var(--card-rule); }`. Gli stati impostano `--card-rule` al posto di `border-color`: `available` → `--color-available-rule`, `booked` → `--color-booked-rule` (resta `border-width: 2px`), `external` → `--color-external-text`, `conflict` → `--color-conflict-rule`. `pending` resta `border-style: dashed`.
- `.withVisual { padding: 0; overflow: hidden; }`
- `.head { display: flex; }` (ha due figli da disporre)
- `.body { flex: 1; min-width: 0; padding: var(--space-4); }`; `.withVisual .title { overflow-wrap: anywhere; }`
- `.withVisual .actions { margin-top: 0; padding: var(--space-4); border-top: 1px solid var(--card-rule); }` — il divisore è sempre 1px pieno, anche in `pending` (tratteggiato) e `booked` (2px).
- `.visual { border-right: 1px solid var(--card-rule); }` — qui il divisore serve, a differenza della riga gestore: i fondi di stato (`--color-booked-bg #e3efd4`, `--color-available-bg #f1f7e7`) sono troppo vicini a `--color-pitch-5 #dce7ce`.
- Stati spenti: `.unavailable .visual, .lost .visual { opacity: 0.5; }`. Il visual non ridipinge un suo grigio: lascia trasparire il fondo disabilitato della card.
- `external`: il fondo a righe resta sul contenitore; il visual lo copre nella sua colonna, testa e piede restano trasparenti.

**`FieldVisual` variante `card`** (in `FieldVisual.module.css`)
- Come `row`: `align-self: stretch; flex-shrink: 0; position: relative; overflow: hidden;` sfondo `var(--color-pitch-N)`, nessun radius (clippa `.card`), nessuna altezza.
- `width: 72px` (la riga gestore ne ha 65: qui la testa è più bassa, ≈90–107px, e la foto ha bisogno di un po' più di larghezza).
- `PitchIcon` `width: 80px`, centrato in assoluto: tagliato ≈4px per lato come nella riga.
- Etichetta `{n} vs {n}` identica alla riga (8px, `left: 10px; bottom: 10px`).
- Con foto: §4.
- `FieldVisual` accetta `className` (per `.visual` della card).

**Larghezze** (`--gutter` è 24px, non 16): schermo 390 → card 342 → testo 342 − 2 − 72 − 1 − 32 = 235px. Schermo 320 → card 272 → testo 165px: il titolo a 19px va su due righe, ed è previsto. In chat i widget stanno fuori dalla bolla (`ChatView` `.message`, nessun `max-width`): stessa larghezza delle pagine.

**Dove**: `SearchProgress` (`o.footballType`, `o.photoUrl`), `BookingDetail` alternative (InfoNote + bottone finiscono nel piede), `WidgetView` (`widget.visual`).

## 7. Campo preferito per formato — fuori Figma, copy proposto

Il preferito decide solo quale foto vedono i giocatori per quel formato.

### 7.1 Controllo nel dialog

Non esiste un checkbox condiviso: c'è solo il pattern `.check` di `TermsConsent`. Nuovo componente `web/src/components/CheckField/` `{ checked, onChange, label, hint?, disabled? }`, stesso disegno:

```
label.check
  input[type=checkbox]
  span.text
    span.label
    span.hint
```
- `.check { display: flex; align-items: flex-start; gap: var(--space-3); }` (due figli da disporre)
- `.check input { flex-shrink: 0; width: 20px; aspect-ratio: 1; accent-color: var(--color-primary); }`
- `.label { display: block; font-size: var(--font-size-md); }`
- `.hint { display: block; margin-top: 2px; color: var(--color-muted); font-size: var(--font-size-xs); }`
- Nessun bordo né fondo: non è un `FieldBox`.

**Posizione**: subito sotto «Giocatori per squadra» (gestore) / «Tipologia» (admin), dentro lo stesso stack (12px). L'etichetta porta `{n}` e segue la select mentre cambia. Cambiare formato con la spunta attiva la lascia attiva.

### 7.2 Indicatore nella riga gestore

Sul visual, non tra i controlli (accanto alla matita sembrerebbe un bottone): è lì che si vede «questa è la foto mostrata».

- `FieldVisual` prop `preferred?: boolean` (usata solo in `row`) → `span.badge` con `role="img"`, `aria-label` e `title` = `gestore.fields.preferredBadge`; il resto del visual resta `aria-hidden`.
- `.badge { position: absolute; top: 8px; left: 8px; display: flex; align-items: center; justify-content: center; width: 22px; aspect-ratio: 1; border-radius: 50%; background: var(--color-surface); color: var(--color-primary); }` (flex: ha l'icona da centrare). Il dischetto bianco regge sia sul placeholder sia sulla foto.
- `.badgeIcon { width: 12px; }` con `<Icon name="star" />`.
- `Icon.tsx`: aggiungere `"star"` → lucide `Star` (presente in lucide-react 1.74.0) a `IconName`, `ICONS` e `FILLED` (stella piena).

### 7.3 Admin

- Dialog: lo stesso `CheckField` sotto «Tipologia».
- Tabella: nella cella «Nome», dopo il nome, `<Badge tone="muted">` con `adm.fld.preferredBadge`.

### 7.4 Copy proposto

| Chiave | Testo |
|---|---|
| `gestore.fields.preferred` | «Campo preferito per il calcio a {n}» |
| `gestore.fields.preferredHint` | «I giocatori vedono la foto di questo campo per il calcio a {n}. Ne puoi scegliere uno solo: sostituisce il precedente.» |
| `gestore.fields.preferredBadge` | «Campo preferito» |
| `adm.fld.preferred` | «Campo preferito per il calcio a {n}» |
| `adm.fld.preferredHint` | «I giocatori vedono la foto di questo campo per il calcio a {n}. Uno solo per tipologia: sostituisce il precedente.» |
| `adm.fld.preferredBadge` | «Preferito» |

I gestori non vedono mai la parola «formato» (vedono «Giocatori per squadra», l'admin «Tipologia»): gli hint la evitano. Nessuna collisione: in `copy/app.ts` e `copy/admin.ts` non ci sono chiavi `preferred*` (le «preferenze» del giocatore sono `prefs.*`).

## 8. `InfoTip` — le istruzioni dietro un'icona info — fuori Figma, copy proposto

Richiesta: «le istruzioni mettile in una info icon che apre una tooltip o un bottomsheet mobile». L'hint visibile sotto l'etichetta di `CheckField` sparisce; accanto all'etichetta c'è un'icona che lo apre.

### 8.1 Componente

`web/src/components/InfoTip/` `{ title: string; children: ReactNode; id?: string }`. `title` = l'etichetta del controllo (titolo del sheet), `children` = il testo dell'hint, invariato, `id` = id del testo (per l'`aria-describedby` del controllo).

```
InfoTip
  button.trigger[type=button aria-label aria-expanded aria-describedby]
    Icon name="info"
  div.tip[popover="auto" role="tooltip" id]        (sempre nel DOM: è la descrizione accessibile)
  Dialog variant="sheet" title={title}             (solo modalità sheet)
```

- `Icon.tsx`: aggiungere `"info"` → lucide `Info` (cerchio con «i»; verificato in `lucide-react.d.ts` 1.74.0). `CircleHelp` in 1.74.0 è solo un alias di `CircleQuestionMark`: il punto di domanda dice «aiuto», qui serve «informazione». Stroke 1.5 di default.

### 8.2 Trigger

- `.trigger { position: relative; display: inline-block; width: 16px; margin-left: var(--space-2); border-radius: 50%; color: var(--color-muted); vertical-align: middle; }` — solo `width`: l'altezza la dà l'icona (`aspect-ratio: 1` di `Icon`). Nessun flex: un solo figlio.
- Area di tocco 44px senza ingrandire il glifo né la riga: `.trigger::before { position: absolute; inset: -14px; content: ""; }` (16 + 14 + 14 = 44). Sborda 6px sull'ultima lettera dell'etichetta e 2px sui `FieldBox` sopra e sotto (stack 12px): accettato, casella ed etichetta restano cliccabili.
- Colori: riposo `--color-muted` (#52665d su bianco 6,1:1); hover e aperto (`[aria-expanded="true"]`) `--color-primary`. Focus: l'anello globale `:focus-visible` (2px `--color-focus`, offset 2px), tondo grazie al `border-radius` del trigger.
- In `CheckField`: il bottone è **fratello** del `<label>`, mai dentro (dentro, il tap spunterebbe la casella). `.label` passa a `display: inline` così l'icona segue l'ultima parola quando l'etichetta va a capo (a 320px «Campo preferito per il calcio a 11» va su due righe; a 390px sta su una: 230 + 8 + 16 = 254 ≤ 262px).

```
div.check
  input[type=checkbox aria-describedby={tipId}]
  div
    label.label
    InfoTip title={label} id={tipId}
```
`.hint` di `CheckField.module.css` si elimina. API di `CheckField` invariata (`hint` resta la prop).

### 8.3 Quale dei due

Scelta **per puntatore, non per larghezza**: giocatore e gestore sono limitati a `--screen-max: 480px` anche su desktop, la larghezza non distingue nulla.

- `window.matchMedia("(hover: hover) and (pointer: fine)")` vero → **tooltip**.
- Altrimenti (telefono, tablet) → **bottom sheet**.
- Si decide in JS, non in CSS (sono due meccanismi DOM diversi), **al mount** e a ogni `change` della media query: `popovertarget`, `aria-controls` e `aria-haspopup` sono attributi di render. `popovertarget` si mette **solo** in modalità tooltip (in modalità sheet aprirebbe anche il popover). Senza `HTMLElement.prototype.showPopover` (browser vecchi, jsdom) → sempre sheet.

### 8.4 Tooltip (puntatore fine)

`div[popover="auto"]`: sta nel top layer, quindi sopra il `<dialog>` modale «Modifica campo» senza essere tagliato dal suo `overflow-y: auto` (un tooltip in `position: absolute` verrebbe tagliato, uno portato su `body` finirebbe sotto il dialog e inerte). Esc e click fuori li gestisce il browser, ed Esc chiude **solo il tooltip**, non il dialog sotto. Popover API: Chrome 114, Safari 17, Firefox 125.

- `.tip { position: fixed; inset: auto; margin: 0; overflow: visible; width: max-content; max-width: 260px; padding: var(--space-2) var(--space-3); border: 0; border-radius: var(--radius-sm); background: var(--color-primary); color: var(--color-on-primary); font-size: var(--font-size-sm); line-height: 1.5; text-align: left; }` (bianco su #123c2e: 12,3:1). Nessuna ombra né bordo: stile piatto, il fondo scuro stacca già dal bianco. `line-height` qui è interlinea di un paragrafo, non centratura.
- Freccia: `.tip::before { position: absolute; left: var(--arrow-x); width: 10px; aspect-ratio: 1; background: inherit; content: ""; transform: translateX(-50%) rotate(45deg); }`; `top: -5px` quando il tooltip è sotto, `bottom: -5px` quando è sopra (`data-side="bottom" | "top"`).
- Posizione (calcolata all'apertura con `getBoundingClientRect` del trigger; niente CSS anchor positioning): **sotto** il trigger a 8px, centrato sul trigger; se sotto non ci sta → sopra a 8px. Orizzontale: bloccato a 12px dai bordi del viewport; `--arrow-x` resta sul centro del trigger. A `scroll` (in cattura, anche quello del dialog) e `resize` si chiude, non si riposiziona.
- Apertura/chiusura:
  - click → alterna (`popovertarget` sul bottone: il browser gestisce anche il click sul trigger a tooltip aperto). Eccezione: il click su un tooltip aperto **da hover** non lo chiude, lo fissa (`preventDefault` sul click, stato «fissato»); il click successivo lo chiude;
  - hover sul trigger → apre dopo 150ms; uscita da trigger **e** tooltip → chiude dopo 100ms (il puntatore può passare sul tooltip: WCAG 1.4.13). Un tooltip aperto con click resta finché non si chiude esplicitamente;
  - focus da tastiera (`:focus-visible`) → apre; blur → chiude;
  - Esc, click fuori → chiude (light dismiss nativo).
- Nessuna animazione.

### 8.5 Bottom sheet (touch)

Variante di `Dialog` (`variant?: "sheet"`), non un componente nuovo: il `<dialog>` nativo dà già top layer, focus intrappolato, Esc/tasto indietro e ritorno del focus al trigger; un secondo `showModal` sopra «Modifica campo» si impila correttamente ed Esc chiude solo quello in cima.

```
dialog.dialog.sheet[aria-labelledby]
  (maniglia: ::before, decorativa)
  div.head
    h2.title          = etichetta del controllo
    button.close      ui.closeLabel «Chiudi»
  div.body            = testo dell'hint
```

- `.sheet { width: 100%; max-width: var(--screen-max); max-height: 80dvh; margin: auto auto 0; padding: var(--space-3) var(--gutter) calc(var(--space-6) + env(safe-area-inset-bottom)); border-radius: var(--radius-lg) var(--radius-lg) 0 0; }` — attaccato al fondo, a tutta larghezza fino a 480px. Fondo, colore e scroll restano quelli di `.dialog`.
- Maniglia: `.sheet::before { display: block; width: 36px; height: 4px; margin: 0 auto var(--space-3); border-radius: 2px; background: var(--color-rule); content: ""; }`. Solo segno visivo: **niente trascinamento**.
- `.sheet .title { font-size: var(--font-size-lg); font-weight: 600; letter-spacing: 0; }` (16px: i 21px del dialog manderebbero l'etichetta su tre righe a 320px).
- `.sheet .body`: `--font-size-md` (14px) come oggi, `--color-text`, `margin-top: var(--space-2)`.
- Chiusura: la X esistente (box 32px, glifo 22px) con l'area di tocco estesa come il trigger, `.sheet .close { position: relative; }` + `::before { position: absolute; inset: -6px; content: ""; }` (44px); tap sul fondale; Esc/indietro. Nessun bottone d'azione in fondo: non c'è niente da confermare e non serve copy nuovo.
- **Dialog annidati**: il sheet resta figlio di «Modifica campo» nel DOM (serve alla regola del fondale qui sotto), ma React propaga `onClose`/`onCancel` lungo l'albero anche se gli eventi nativi non risalgono: la chiusura del sheet chiamerebbe l'`onClose` del dialog padre (form perso) e il suo `locked` bloccherebbe l'Esc del sheet. In `Dialog.tsx` i due handler agiscono solo se `e.target === e.currentTarget`. Da coprire con un test.
- Fondale: `Dialog` oggi non chiude al click sul fondale → aggiungerlo **solo** per `sheet`. Il padding del `<dialog>` ha `target === dialog`: confrontare le coordinate del click con il `getBoundingClientRect()` del dialog, non il target.
- Due fondali impilati (sheet sopra «Modifica campo») scurirebbero due volte: `.dialog .sheet::backdrop { background: rgb(21 53 43 / 25%); }`; sheet aperto da una pagina: il 55% di `.dialog::backdrop`.
- Entrata: `translateY(100%)` → `0` in 200ms `ease-out` (`@starting-style` o keyframe). Uscita immediata. `prefers-reduced-motion` è già coperto da `base.css`.

### 8.6 Accessibilità

- Bottone: `aria-label` = `ui.infoLabel`; `aria-expanded` vero/falso; `aria-controls` = id del tooltip in modalità tooltip, `aria-haspopup="dialog"` in modalità sheet; `aria-describedby` = id del tooltip, così a fuoco legge «Informazioni, pulsante, {hint}» senza doverlo aprire.
- Il testo dell'hint resta **sempre nel DOM** in `div.tip` (un popover chiuso è `display: none` ma `aria-describedby` lo legge comunque): la casella conserva `aria-describedby` verso lo stesso id, come oggi.
- Ritorno del focus: tooltip → il focus non lascia mai il trigger; sheet → lo restituisce il `<dialog>` nativo alla chiusura.
- Test: `components.test.tsx:179` oggi rende `CheckField` con `hint="Nota"` visibile: va adeguato alla descrizione accessibile e all'apertura.

### 8.7 Copy

| Chiave | Testo | Stato |
|---|---|---|
| `ui.infoLabel` (`copy/core.ts`) | «Informazioni» | **proposto**, `TODO(copy:core)`: non c'è in `copy.json` |
| `ui.closeLabel` | «Chiudi» | esistente, riusato per la X del sheet |
| titolo del sheet | l'etichetta del controllo (`gestore.fields.preferred` / `adm.fld.preferred`) | esistente, verbatim |
| corpo di tooltip e sheet | `gestore.fields.preferredHint` / `adm.fld.preferredHint` | esistenti, verbatim |

### 8.8 Altri punti dove un `InfoTip` starebbe meglio (solo elenco, non riprogettati)

**Fatto (Trello #66, 2026-11-18):** l'utente ha approvato tutti i candidati qui sotto, forti e deboli. Le icone stanno così:
- nel titolo «Modalità prenotazione» (`ModeSelector` prop `info`);
- nel titolo della `Card` admin (prop `info`; le due note di CallWindows in un solo tip);
- in «Fasce consentite per il fallback»;
- accanto a «Salva come predefinito» (`.actionTip`);
- in fondo al lede di Preferenze (title «Escludi») e di Canali e notifiche.

Il sheet touch è montato con un portal nel `body`.

Criterio: nota esplicativa legata a **un solo controllo o a un solo titolo**. Restano visibili stati, esiti, liste vuote, avvertenze e vincoli da conoscere prima di agire. Contesto verificato nel codice per ogni voce.

Candidati forti (la nota sta sotto il suo controllo o il suo titolo):
- `pages/player/SearchForm.tsx:82` e `SearchRecap.tsx:101` «Solo per questa ricerca · il profilo non cambia» (sotto `ModeSelector`)
- `pages/player/Prefs.tsx:212` `prefs.questa-scelta-vale-per-le-prossime-r` (sotto `ModeSelector`)
- `pages/player/SearchRecap.tsx:136` «La seconda azione è esplicita…» (sotto il solo bottone «Salva come predefinito»)
- `pages/admin/AdminReport.tsx:206` `adm.rp.poolNote` e `pages/admin/ReportCycles.tsx:31` `adm.rp.cyclesNote` (prima riga della `Card`: definiscono il titolo → icona accanto al titolo)

Candidati deboli (note di sezione, in coda a una tabella o dopo il bottone di salvataggio: l'icona andrebbe accanto al titolo della sezione, da valutare caso per caso):
- `pages/player/Prefs.tsx:167` `prefs.structureExcludedNote` (dopo la lista; spiega «Escludi»)
- `admin/tabs/Fields.tsx:165` `adm.fld.note`; `admin/tabs/Contacts.tsx:93` `adm.ct.note`; `admin/tabs/Cancellation.tsx:57` `adm.cn.note`; `admin/tabs/CallWindows.tsx:187–188` `adm.cw.note`, `adm.cw.noteFallback`
- `pages/gestore/Channels.tsx:147` (fasce di fallback, dopo «Salva disponibilità»), `:211` (canali opzionali, dopo la lista dei canali)

Attenzione: le note dei file `generated.ts` (giocatore, `gestore/Channels`) sono «Informazione contestuale» **disegnate nel Figma**: spostarle in un `InfoTip` è una deroga al design, da far approvare una per una.

Non candidati: `FieldPhotoInput` «JPG, PNG o WebP · massimo 5 MB» (vincolo da leggere prima di scegliere il file, e gli errori ne prendono il posto); `SearchProgress.tsx:157` «Disponibile non significa riservato…»; `verify.skipNote` / `gestore.verifiche.skipNote` (conseguenze di un'azione); `position.hint` (istruzione su schermata vuota); `form.noFields`, `alt.none` e tutte le note di stato/esito.

## 9. Liste del giocatore: visual al posto del numero — fuori Figma

`pages/player/SearchForm.tsx:134` e `SearchRecap.tsx:109`: ogni struttura è una `Row` con `indicator` «01», «02»… Al posto del numero va il `FieldVisual` del formato cercato (foto del campo preferito o segnaposto); il numero resta come badge sul visual, perché è l'ordine di preferenza.

### 9.1 Dati (blocca l'implementazione)

L'elemento di `list` della risposta di anteprima (`packages/shared/src/api-responses.ts` ≈144, `server/src/routes/api/player.ts:165`) oggi **non ha la foto**. Aggiungere `photoUrl: string | null` per elemento, calcolato con `groupPhotoUrls` (`server/src/domain/field-photo.ts`) su `(structureId, criteria.footballType)`: è la regola del §7 (primo campo attivo per preferito, nome, id), indipendente dai filtri ambiente/prezzo.

- `SearchForm` e `SearchRecap` leggono la stessa rotta (`api.player.previewSearch`, `POST /searches/preview`, `SearchPreviewResponseSchema`): una sola aggiunta copre entrambi.
- Formato: `SearchForm` → lo stato `type`; `SearchRecap` → `p.criteria.footballType`.
- `criteria.footballType` nullo (recap senza formato): **nessun visual**, la lista resta com'è oggi con `indicator`. Mai mescolare righe con visual e righe con numero nella stessa lista.

### 9.2 Riga

`Row` nuova prop `dense?: boolean`, usata insieme a `visual`:

- `.withVisual.dense { min-height: 88px; }` — l'altezza resta sulla `Row`, mai su `FieldVisual`.
- Perché 88 e non 140: a 390px la colonna testo è 342 − 2 − 65 − 32 = 243px; titolo 16px (24) + 2 + sottotitolo a tre parti («Prima preferenza effettiva · 2 campi · 60–70 €», 12px) su due righe (36) + padding 24 + bordo 2 = **88px** (`box-sizing: border-box`: interno 86): è l'altezza che la riga ha già oggi quando il sottotitolo va a capo (stima sulle metriche di Arial, da verificare a schermo). Con 140 dieci strutture farebbero 1400px + spazi contro ≈880: la lista spingerebbe «Rivedi la richiesta» oltre mezzo schermo più in basso per ogni dieci righe. A 320px (colonna 173px, titolo su due righe, sottotitolo su tre) la riga cresce da sola a ≈130px: `min-height`, non `height`.
- Riga gestore: **resta 140px**. È il frame Figma `71:1320` (142 con il bordo), lì il campo è il soggetto della riga e le righe sono poche.

`FieldVisual` nuova variante `list` (colonna come `row`, campo ridotto):

- `.list { align-self: stretch; flex-shrink: 0; width: 65px; }` — stessa larghezza di `row` e, a 1px, dell'indicatore di oggi (64px): il testo va a capo come oggi.
- `.list .pitch`: come `.row .pitch` ma `width: 64px` (alto 78,9px): nella colonna 65 × 86 il campo si vede **intero**, con ≈3,5px di margine sopra e sotto. Gli 88,44px della riga gestore verrebbero tagliati su tutti e quattro i lati.
- Etichetta «N vs N»: identica a `row` (8px, `left: 10px; bottom: 10px`). Tra badge (y 8–30) ed etichetta (y 68–76) restano 38px: non si toccano.
- Foto: §4, invariato. Nessun divisore, come nella riga gestore (§3).

### 9.3 Badge del numero

Stesso linguaggio del badge del preferito (§7.2): dischetto bianco da 22px in alto a sinistra. Stella e numero non coesistono mai (la stella è solo del gestore).

- `FieldVisual` prop `order?: number` (solo `list`) → `span.order` con `aria-hidden="true"`, testo `String(order).padStart(2, "0")` («01», «02»… come oggi).
- `.order { position: absolute; top: 8px; left: 8px; width: 22px; aspect-ratio: 1; border-radius: 50%; background: var(--color-surface); color: var(--color-primary); font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; text-align: center; }`
- Centratura verticale con lo strut, non con flex (il contenuto è solo testo) né con `line-height`: `.order::after { display: inline-block; height: 100%; content: ""; vertical-align: middle; }`. Da verificare nel browser che il 100% dello strut si risolva sull'altezza data da `aspect-ratio`.
- Contrasto: cifre #123c2e su bianco **12,3:1**, e non dipende da cosa c'è sotto (foto o segnaposto): il dischetto porta il proprio fondo. Il dischetto contro i fondi chiari è debole (bianco su `--color-pitch-5` 1,28:1) e su una foto chiara può sparire: aggiungere **a entrambi i badge** (`.badge` e `.order`) `box-shadow: 0 0 0 1px rgb(21 53 43 / 16%);`. È l'unica modifica al §7.2.
- `aria-hidden`: l'ordine è già detto dal sottotitolo («Prima preferenza effettiva» / «Alternativa ammessa») e l'indicatore di oggi è già nascosto.

### 9.4 `Prefs.tsx:140` — resta il numero

Non cambiare:

1. Le strutture lì coprono **più formati** (`f.types`): non c'è un formato cercato, quindi nessuna foto è «quella giusta»; sceglierne una direbbe il falso.
2. La riga ha già tre controlli a destra (↑, ↓, «Escludi»): a 390px il testo ha già poco spazio, e un visual non aggiunge informazione.
3. È una lista da riordinare: lì il numero **è** il contenuto della colonna e deve restare grande e leggibile mentre le righe si spostano; nelle liste di ricerca è un attributo secondario dell'opzione.
4. Le righe escluse sono `muted`: una foto dentro una riga spenta richiederebbe un altro stato da disegnare.
