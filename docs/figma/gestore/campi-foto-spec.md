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
