# 09 · Bottoni: tre varianti, un componente

Specifica per il ticket Trello #17 «Bottoni troppo arrotondati rispetto al design». Chi implementa segue questo
documento: non sceglie valori per conto suo e non tocca il copy. Tutto ciò che **non** viene dal disegno ed è stato
deciso qui è marcato **[deciso qui]**; le scelte dell'utente sono marcate **[deciso dall'utente 2026-11-20]**.
Non restano domande aperte: il riepilogo delle decisioni è in sezione 5.

- **Fonte:** il disegno dell'app (schermate «Sites mobile» del giocatore e del gestore, 390px) e il disegno
  dell'admin (1440px), nelle copie d'archivio fatte prima del ritiro del file. Dove il valore è letto da un nodo
  è indicato il nodo; dove è letto dal render è marcato *a vista*.
- **Che cosa cambia in sostanza:** oggi `ActionButton` è una pillola (`border-radius` = metà dell'altezza). Nel
  disegno nessun bottone è una pillola: il raggio è **10px** sui bottoni dell'app e **7px** su quelli dell'admin.
  La pillola viene dalla landing (`landing/styles.css`, `.button` 52px con raggio 26).
- **Componente:** resta `ActionButton` (156 usi: non si rinomina). Cambiano le varianti e si aggiunge la taglia.

## 1. Inventario: i bottoni del disegno

### 1.1 Gruppi per aspetto

| # | Gruppo | Dove (schermata · nodo) | Altezza | Raggio | Padding orizz. | Fondo | Bordo | Testo |
|---|---|---|---|---|---|---|---|---|
| A | **Pieno verde** (`btn primary`) | App: «+ Aggiungi campo» `71:1318`, «Salva campo» (Modifica campo `71:1536`), «Salva dati struttura», «Continua con la verifica OTP», «Verifica e collega», «Attiva la prova · demo» `71:546`, «Giorno» `70:596`, «Sì, libero» / «Segnala variazione» (`137:2867`, *a vista*), «Salva posizione predefinita» `106:2966`. 17 nodi `btn primary` / `btn primary wide` | 46 (44 *a vista* in `137:2867`) | 10 | 18 (testo a x=18, larghezza = testo + 36) | `#254d3d` | nessuno visibile | `#ffffff`, 13px 600; 12px 700 in `106:2966` |
| A′ | Pieno verde, admin | «+ Nuova struttura» `91:568`, «Conferma stato Sospesa» `92:2851`, «Salva modifiche demo» `92:1343`, «Continua →» `92:5405`, «Chiudi» `92:5307`; a tutta larghezza (`btn primary wide`): «Continua nella simulazione» `92:648`, «Accedi alla UI Admin» `92:857`, «Salva campo demo» `92:3711`. 26 istanze | 40 | 7 | 18 | `#254d3d` | 1px `#254d3d` | `#ffffff`, Arimo 12px 700 |
| B | **Bianco con bordo** (`btn`) | App: «Annulla» accanto a «Salva campo» (`71:1536`), «Carica foto», «Settimana» `70:598`, «Nuova ricorrenza», «Gestisci abbonamento» `70:530`, «Torna {alAgent}» `124:3122`, «Gestisci canali» `124:3153`, «Registrazione» `124:3042`, matita `btn field-edit-pencil` `71:1329` (44×46, solo icona 20px). 41 nodi `btn` | 46 («Carica foto» 36 *a vista*) | 10 | 18 | `#ffffff` | 1px `#e5e8e1` | `#193c32`, Inter 13px 600 |
| B′ | Bianco con bordo, admin | «Annulla» `92:2845`, «Sospendi» `92:2779`, «Archivia» `92:2782`, «← Indietro», «Salva bozza»; anche le voci non attive della barra a schede. 163 istanze | 40 | 7 | 18 | `#ffffff` | 1px `#e5e8e1` | `#193c32`, Arimo 12px 700 |
| B″ | Bianco con bordo, piccolo, admin | «Apri ↗» `91:648`, «Modifica» `92:3568`, «+ Fascia» `92:4531`. 34 istanze | 29 | 7 | 12 | `#ffffff` | 1px `#e5e8e1` | `#193c32`, Arimo 10px 700 |
| C | **Tenue senza bordo** | «Mantieni account» `124:3087` / `124:3195`, «Torna all’account demo» `124:3096` / `124:3204` (su card bianca, a tutta larghezza, testo centrato); «No, occupato» (`137:2867`, *a vista*, fondo `#e6f0de`); «Torna alla chat» (`137:2867`, *a vista*, bianco senza bordo sul fondo pagina) | 46 (44 *a vista*) | 10 | 18, o tutta larghezza | `#f5f7f0` (= fondo pagina) | nessuno | `#1f4236`, Inter 14px 600 |
| C-rosso | Tenue, testo rosso | «Elimina account» `124:3062` / `124:3166` (144×46) | 46 | 10 | 18 *stimato* | `#f5f7f0` | nessuno | `#992626`, Inter 14px 600 |
| D | **Pieno rosso** | «Conferma eliminazione» `124:3089` / `124:3197` (314×46) | 46 | 10 | tutta larghezza | `#992626` | nessuno | `#ffffff`, Inter 14px 600 |
| E | Selezionato (admin) | Scheda attiva: «Panoramica» `92:2892` ecc. 17 istanze | 40 | 7 | 18 | `#e9f1dd` | 1px `#b7ca97` | `#355324`, Arimo 12px 700 |
| F | `Action / *` delle Tavole | 112 istanze nelle tavole del flusso («Sì, prenota», «No, continua», «Segnala variazione», «Annulla»…), 342×48 | 48 | **non presente nelle copie** | — | **non presente** | **non presente** | **non presente** |

Il gruppo F è l'origine del bottone attuale, ma le copie d'archivio ne conservano solo la geometria (342×48): fondo,
bordo e raggio non ci sono. Un vecchio foglio di stile (file diverso, più vecchio) dava `Button / primary` 48px,
raggio 10, fondo `#2a533b`, testo 13px 700 bianco e `Button / secondary` 48px, raggio 10, fondo `#eaf1e1`, testo
`#2a533b`: prova debole, ma conferma il **raggio 10** anche a 48px.

### 1.2 Che cosa sta accanto a un bottone pieno

È il dato su quale bottone accompagna di solito il principale.

| Coppia | Schermata | Il compagno del pieno è |
|---|---|---|
| «Salva campo» + «Annulla» | Modifica / Aggiungi campo `71:1536`, `124:2866` | B (bianco con bordo) |
| «Verifica e collega» + bottone accanto | OTP gestore | B (dal nome del nodo `btn`: il fondo non è nelle copie) |
| «Salva dati struttura» + bottone sotto | Dati struttura | B (dal nome del nodo `btn`) |
| «Giorno» + «Settimana» | Calendario `70:576` | B |
| «Conferma stato …» + «Annulla» | Admin, modali `92:2851` | B′ |
| «Continua →» + «← Indietro» / «Salva bozza» | Admin, wizard | B′ |
| «Sì, libero» + «No, occupato» | Notifiche, dettaglio `137:2867` | C (tenue `#e6f0de`) |
| «Conferma eliminazione» (rosso) + «Mantieni account» | Elimina account `126:2641` | C (tenue `#f5f7f0`) |

Sei coppie su otto (quattro viste nel render, due dedotte dal nome del nodo), e circa 240 nodi contro una decina: il bianco con bordo (B) è
il compagno abituale del pieno, il tenue senza bordo (C) compare nei frame più recenti. Il vecchio foglio di stile
chiamava «secondary» il tenue, e così è stato deciso: **secondario = tenue (C), terziario = bianco con bordo (B)**.
**[deciso dall'utente 2026-11-20]**

### 1.3 Nodi che si chiamano «button» ma non sono una variante

| Nodo | Che cos'è | Esito |
|---|---|---|
| `BUTTON` 44×44, raggio 22, fondo `#2a533b` (`71:1241`) | invio del composer | `Composer`, resta tondo |
| `BUTTON` 356×48 e 360×44 / 360×60 (`71:1226`, `70:546`, `70:543`) | suggerimenti in chat, testo a sinistra, anche su due righe | non è `ActionButton` |
| `BUTTON` alto 44, largo 70–89 (`71:887`…) | chip dei preset («Lun–Ven») | `g.chip`, vedi sezione 4 |
| `BUTTON` 99×65 (`71:908`…) | tessere a due righe («Durante il giorno») | non è `ActionButton` |
| `btn` 312×56 (`71:611`) | bottone con testo su due righe («Acquisto disponibile dopo la definizione dell’offerta») | gruppo B che va a capo: vedi 2.5 |
| `close` 33×31, «×» 25px `#83947a` | chiusura del modale admin | `Dialog`, resta |
| `status-cell held` 32px | cella di tabella cliccabile | non è un bottone |
| «‹ Torna alle notifiche», «⌖ Usa la mia posizione» | collegamenti di testo | restano collegamenti |

### 1.4 Stati

Il disegno **non disegna** hover, focus, premuto né disattivato. L'unico stato visibile è il selezionato
dell'admin (gruppo E). Il vecchio mockup HTML (`docs/riferimenti/mockup-site/style.css`, storico, superato da D5)
aveva `.btn:hover{filter:brightness(.97);border-color:#a7b598}` e `.btn:disabled{opacity:.3}`: non si adottano
(un'opacità sul contenitore sbiadisce anche il testo sotto il contrasto minimo). Gli stati della sezione 2.4 sono
tutti **[deciso qui]**.

## 2. Specifica

### 2.1 API

```tsx
type Variant = "primary" | "secondary" | "tertiary" | "radio";
type Size = "md" | "sm" | "xs";

interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: Variant;   // predefinito "primary"
  size?: Size;         // predefinito "md"
  danger?: boolean;    // predefinito false; solo con primary e secondary
  block?: boolean;     // predefinito: true se size è "md", false se "sm" o "xs"
  selected?: boolean;  // solo radio (invariato)
  to?: string;         // collegamento interno (invariato)
  href?: string;       // collegamento normale (invariato)
  download?: boolean | string; // solo con href: passato all'<a>
  type?: "button" | "submit";
  ref?: Ref<HTMLButtonElement>; // solo quando è un <button>: serve a chi deve portarci il fuoco (Trello #125, «No, occupato» del dialog di verifica)
}
```

Classi applicate, nell'ordine: `styles.action`, `styles[variant]`, `styles[size]` se non è `md`,
`styles.danger` se `danger`, `styles.block` se `block ?? size === "md"`, `styles.selected` se `radio` scelto,
poi `className`.

- **Che cosa significano le tre varianti.** `primary`: l'azione principale. `secondary`: l'altra azione vera di una
  coppia (la risposta alternativa a una principale: «No, occupato», «Mantieni account»). `tertiary`: tutto il
  resto, cioè annulla, indietro, navigazione, azioni di servizio.
- `danger` e `danger-secondary` **non sono più varianti**: il disegno ha il rosso in due aspetti, che sono il pieno
  e il tenue con un altro colore. Diventano `variant="primary" danger` e `variant="secondary" danger`. Con
  `tertiary` e `radio` il rosso non è disegnato: `danger` lì non ha effetto.
- `radio` **non è una variante del disegno** (nelle Tavole è «○ Automatica / ● Scelta manuale»). Resta nel
  componente per i gruppi di scelta, con l'aspetto del terziario più l'icona e lo stato scelto di oggi.
  **[deciso qui]**
- `block` sostituisce il `width: 100%` fisso di oggi e la classe `ui.compact` dell'admin (`width: auto`).
- `download` è nuovo: serve ai tre collegamenti CSV dell'admin (3.2). Oggi con `href` il componente non inoltra
  altri attributi.
- **Attenzione ai nomi.** `secondary` e `tertiary` esistono già oggi con un altro aspetto (`secondary` = bianco
  con bordo, `tertiary` = tenue). Dopo questo lavoro sono **scambiati**. La migrazione si fa riga per riga dalla
  tabella 3.1, non con un trova-e-sostituisci.

### 2.2 Varianti → token

| | `primary` | `secondary` | `tertiary` | `primary` + `danger` | `secondary` + `danger` |
|---|---|---|---|---|---|
| Gruppo del disegno | A / A′ | C | B / B′ / B″ | D | C-rosso |
| Fondo | `--color-primary` | `--color-section` | `--color-surface` | `--color-danger` | `--color-section` |
| Bordo (1px, sempre presente) | `transparent` | `transparent` | `--color-rule` | `transparent` | `transparent` |
| Testo | `--color-on-primary` | `--color-text` | `--color-text` | `--color-on-primary` | `--color-danger` |

- **Secondario = tenue senza bordo, terziario = bianco con bordo.** **[deciso dall'utente 2026-11-20]**
- **Il tenue è `--color-section`** (`#e9edde`; nel disegno `#e6f0de`, «No, occupato»), non il fondo pagina.
  **[deciso dall'utente 2026-11-20]** Così il secondario si vede sia sul fondo pagina sia dentro una card bianca.
- Il bordo da 1px c'è in tutte le varianti (trasparente dove non si vede), come oggi: così le tre varianti hanno
  la stessa scatola e affiancate non si spostano di un pixel.
- I colori sono i **token esistenti**, non gli esadecimali del disegno (`#254d3d` → `--color-primary` `#123c2e`,
  `#193c32` / `#1f4236` → `--color-text` `#15352b`, `#e5e8e1` → `--color-rule` `#d4dbcb`, `#e6f0de` →
  `--color-section` `#e9edde`; `#992626` coincide con `--color-danger`). Gli scarti sono in sezione 4.

### 2.3 Taglie

| | `md` | `sm` | `xs` |
|---|---|---|---|
| Dove | app giocatore e gestore | admin: bottoni di pagina e dei modali; chat del giocatore: collegamenti sotto la scheda fissata (`tertiary`, senza `block`, Trello #125) | admin: azioni in riga di tabella e di elenco |
| Disegno | 46 (Tavole e vecchio foglio: 48), raggio 10 | 40, raggio 7 | 29, raggio 7 |
| Altezza | `--height-action` (48px, invariato) | `--height-action-sm`: **40px** (nuovo token) | `--height-action-xs`: **32px** (nuovo token) **[deciso qui]** |
| Raggio | `--radius-sm` (10px) | `--radius-xs`: **7px** (nuovo token) | `--radius-xs` (7px) |
| Padding orizzontale (solo senza `block`) | `--space-4` (16 + 1 di bordo = 17; disegno 18) | `--space-4` | `--space-3` (12 + 1; disegno 12) |
| Testo | 13px 700 | `--font-size-sm` (12px) 700 | `--font-size-xs` (11px) 700 **[deciso qui]** |
| Larghezza predefinita | 100% (`block`) | quella del testo | quella del testo |

I raggi (10 su `md`, 7 su `sm` e `xs`) sono quelli del disegno. **[deciso dall'utente 2026-11-20]**

La taglia è un **modificatore**, non un contesto: nell'admin 40 e 29 stanno nella stessa schermata (`91:568` e
`91:648`).

Scelte fatte qui **[deciso qui]**:

- **`md` resta 48** e non scende a 46: `--height-action` è usato anche fuori dal bottone (la griglia `g.nav` del
  calendario), 48 è l'altezza delle `Action` delle Tavole ed è più comodo al tocco. Due pixel di scarto dal
  disegno, registrati in sezione 4.
- **`xs` è 32 e 11px**, non 29 e 10px: 10px non è una dimensione del sistema (`--font-size-xs` è 11) e 29px è un
  bersaglio scomodo.
- **Peso 700 ovunque.** Il disegno usa 600 (Inter) nell'app e 700 (Arimo) nell'admin; `--font-family` è Arial, che
  non ha il 600 e lo rende come 700. Si scrive 700, cioè quello che si vede.
- **Corpo 13px per `md`** anche dove il frame «Elimina account» ha 14px e «La tua posizione» 12px: 13 è il valore
  dei nodi `btn` dell'app. Le varianti `danger` e `tertiary` di oggi (14px 600) si allineano.
- **Nessuna spaziatura tra le lettere.** I frame Sites più vecchi riportano ~1,15px, quelli più recenti
  (`126:2641`, bottoni dei dialog) 0: non si adotta.
- **Larghezza.** Nei frame Sites i bottoni sono larghi quanto il testo e allineati a sinistra; quelli «wide» e
  quelli dei dialog occupano la riga con il testo centrato. Una sola regola copre i due casi (`text-align: center`
  più padding orizzontale): la larghezza la decide `block`. Nell'app `md` resta a tutta larghezza come oggi
  (pile verticali e `g.pair` contano su questo): **questo ticket cambia la forma, non l'impaginazione**.
- **Modali di conferma dell'admin**: nel disegno «Annulla» e «Conferma stato …» sono affiancati e larghi quanto il
  testo (`92:2845`, `92:2851`). Restano a tutta larghezza come oggi (`sm` + `block`), per la stessa ragione.
- **«Carica foto» non diventa `ActionButton`**: nel disegno è 36px con raggio 10, cioè né `md` (48) né `sm`
  (40, raggio 7). `FieldPhotoInput` ha già quei valori esatti: resta com'è, senza aggiungere una quarta taglia.

### 2.4 Stati **[tutti decisi qui: il disegno non li ha]**

| Stato | `primary` | `secondary` | `tertiary` | `primary danger` | `secondary danger` |
|---|---|---|---|---|---|
| Hover (`:hover:not(:disabled)`) | fondo `--color-primary-hover` (nuovo token `#0c2e23`: oggi è scritto a mano nel CSS) | fondo `--color-section-hover` (nuovo token `#dde3cf`) | fondo `--color-section` | fondo `--color-danger-hover` | fondo `--color-section-hover` |
| Premuto (`:active`) | come hover: nessuna regola | idem | idem | idem | idem |
| Focus (`:focus-visible`) | l'anello globale di `base.css` (2px `--color-focus`, offset 2px): **nessuna regola nel componente** | idem | idem | idem | idem |
| Disattivato (`:disabled`) | fondo `--color-disabled-bg`, testo `--color-disabled-text`, bordo trasparente, `cursor: not-allowed` | idem | idem | idem | idem |

- `radio` ha gli stati del terziario; in più, scelto (`.selected`): bordo `--color-primary`, fondo
  `--color-section`, peso 700 (invariato).
- Il disattivato è **uno solo per tutte le varianti** e sta sul contenitore (`.action:disabled`, com'è oggi): nessun
  figlio ridipinge il proprio grigio.
- Un collegamento (`to` / `href`) disattivato continua a diventare un `<button disabled>`, com'è oggi.
- Il selezionato dell'admin (gruppo E) è lo stato delle **schede**, non di un bottone: resta in `ui.segmentOn`.

### 2.5 CSS

Il file `ActionButton.module.css` completo dopo la modifica:

```css
/* Il contenitore porta l'unica altezza; il testo si centra con lo strut. */
.action {
  display: inline-block;
  height: var(--height-action);
  padding: 0 var(--space-4);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 700;
  text-align: center;
  vertical-align: middle;
  cursor: pointer;
  transition: background-color var(--motion-fast);
}

.action::after {
  display: inline-block;
  height: 100%;
  content: "";
  vertical-align: middle;
}

/* taglie */
.sm {
  height: var(--height-action-sm);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-sm);
}

.xs {
  height: var(--height-action-xs);
  padding: 0 var(--space-3);
  border-radius: var(--radius-xs);
  font-size: var(--font-size-xs);
}

/* A tutta larghezza il padding non serve: la larghezza la dà il genitore. Dopo .xs, perché vinca. */
.block {
  width: 100%;
  padding: 0;
}

/* varianti */
.primary {
  background: var(--color-primary);
  color: var(--color-on-primary);
}

.secondary {
  background: var(--color-section);
  color: var(--color-text);
}

.tertiary,
.radio {
  border-color: var(--color-rule);
  background: var(--color-surface);
  color: var(--color-text);
}

.primary.danger {
  background: var(--color-danger);
}

.secondary.danger {
  color: var(--color-danger);
}

/* hover */
.primary:hover:not(:disabled) {
  background: var(--color-primary-hover);
}

.primary.danger:hover:not(:disabled) {
  background: var(--color-danger-hover);
}

.secondary:hover:not(:disabled) {
  background: var(--color-section-hover);
}

.tertiary:hover:not(:disabled),
.radio:hover:not(:disabled) {
  background: var(--color-section);
}

/* radio-like, per i gruppi a più voci (le scelte a due voci usano RadioChoice). Il pallino è un'icona, non testo. */
.radio {
  font-weight: 400;
}

.radioIcon {
  display: inline-block;
  width: 14px;
  margin-right: var(--space-2);
  vertical-align: middle;
}

.selected {
  border-color: var(--color-primary);
  background: var(--color-section);
  font-weight: 700;
}

/* Stato disabilitato: riempimento una sola volta, sul contenitore. */
.action:disabled {
  border-color: transparent;
  background: var(--color-disabled-bg);
  color: var(--color-disabled-text);
  cursor: not-allowed;
}
```

Regole da rispettare (sono quelle generali del progetto, qui applicate):

- **Una sola altezza**, sul contenitore. Niente `line-height` e niente altezze sui figli: il testo si centra con lo
  strut `::after`. Un'icona dentro il bottone (i chevron del calendario, il pallino del `radio`) è un
  `inline-block` con `width` e `aspect-ratio: 1` e `vertical-align: middle`: si allinea sullo stesso strut.
- **Niente flex**: il contenuto è testo (anche «+ Aggiungi campo»: il «+» è un carattere). Se un giorno servirà
  un'icona affiancata al testo con un `gap`, quello sarà il caso in cui il bottone diventa flex, non prima.
- **Testo su due righe** (`71:611`): l'altezza fissa non lo prevede. Se capita, si risolve sul testo o sul
  contenitore di quel caso, non aggiungendo un'altezza ai figli.
- Via `.compact` da `admin/ui.module.css` (ridefiniva `--height-action` a 36px e `width: auto`): lo sostituiscono
  `size="sm"` e `block`.
- Il `padding` orizzontale vale **solo senza `block`**: a tutta larghezza resta 0, com'è oggi. Così nessun bottone
  dell'app perde spazio per il testo: non cambiano i chevron di `Calendar.tsx` 212 e 216 (icona da 16px in una
  colonna da 48) né le coppie di `g.pair`, dove le etichette lunghe stanno già strette.

### 2.6 Token da aggiungere a `tokens.css`

```css
--color-primary-hover: #0c2e23; /* oggi scritto a mano in ActionButton.module.css */
--color-section-hover: #dde3cf; /* hover del secondario: un passo sotto --color-section */
--radius-xs: 7px;
--height-action-sm: 40px;
--height-action-xs: 32px;
```

Nessun colore preso dal disegno: `--color-section-hover` è scelto qui **[deciso qui]**.

### 2.7 Test

`components.test.tsx` ha un solo test su `ActionButton` («disabilitato non scatta»): resta valido. Da aggiungere:
`danger` applica la classe con `primary` e con `secondary`; `size="sm"` non è `block` se non richiesto e lo è con
`block`; `md` è `block` di suo; `href` con `download` rende un `<a download>`; `radio` espone ancora
`role="radio"` e `aria-checked`.

## 3. Mappa di migrazione

### 3.1 Usi di `ActionButton` (156)

Ogni uso che oggi è `secondary` (bianco con bordo) è stato ricontrollato, non scambiato alla cieca:

1. **Se il disegno lo mostra, vale il disegno.** Bianco con bordo → `tertiary`; tenue → `secondary`; pieno →
   `primary`.
2. **Se il disegno non lo mostra** (è il caso delle `Action` delle Tavole, di cui le copie non hanno l'aspetto):
   - è l'**altra azione vera di una coppia** con un bottone principale (sì/no, tieni/interrompi, due modi di
     proseguire) → `secondary`, come «No, occupato» accanto a «Sì, libero» (`137:2867`) e «Mantieni account»
     accanto a «Conferma eliminazione» (`126:2641`); **[deciso qui]**
   - è **annulla, indietro, salta, navigazione o un'azione di servizio** → `tertiary`, come «Annulla» accanto a
     «Salva campo» (`71:1536`), «Torna {alAgent}» (`124:3122`), «Gestisci canali» (`124:3153`), «Apri una
     ricorrenza» (`70:576`). **[deciso qui]**
3. **Admin**: nel disegno tutto ciò che non è pieno è bianco con bordo → `tertiary`. La taglia è `sm`, con `block`
   dove oggi il bottone non ha `ui.compact` ed è a tutta larghezza.

Nell'app la taglia è `md` (predefinita, non si scrive). `primary` di oggi resta `primary`.

| File (`web/src/`) | Righe | Variante · taglia |
|---|---|---|
| `admin/tabs/CallWindows.tsx` | 192 | `primary` · sm |
| `admin/tabs/CallWindows.tsx` | 202 | `primary` · sm + block |
| `admin/tabs/Cancellation.tsx` | 51 | `primary` · sm |
| `admin/tabs/Fields.tsx` | 114 | `primary` · sm |
| `admin/tabs/Fields.tsx` | 170 | `primary` · sm + block |
| `admin/tabs/Overview.tsx` | 120 | `primary` · sm |
| `admin/tabs/Overview.tsx` | 125, 130, 135, 139, 154, 157, 161 | `tertiary` · sm |
| `admin/tabs/Overview.tsx` | 189, 212 | `tertiary` · sm + block |
| `admin/tabs/Overview.tsx` | 192, 215, 235, 252 | `primary` · sm + block |
| `admin/tabs/Registry.tsx` | 92 | `primary` · sm |
| `components/AccountDeletion/AccountDeletion.tsx` | 37 | `secondary danger` · md |
| `components/AccountDeletion/AccountDeletion.tsx` | 49, 91 | `secondary` · md |
| `components/AccountDeletion/AccountDeletion.tsx` | 52 | `primary danger` · md |
| `core/chat/ChatThread.tsx` | 78 | `tertiary` · md |
| `core/chat/ChatThread.tsx` | 81 | `primary` · md |
| `core/chat/WidgetView.tsx` | 43 | `primary` / `secondary` / `radio` dal dato · md |
| `core/chat/WidgetView.tsx` | 80 | `radio` · md |
| `pages/admin/AdminLogin.tsx` | 89, 101 | `primary` · sm + block |
| `pages/admin/AdminReport.tsx` | 195 | `tertiary` · sm |
| `pages/admin/AdminStructures.tsx` | 43 | `primary` · sm |
| `pages/admin/AdminStructures.tsx` | 148, 151 | `tertiary` · sm |
| `pages/admin/AdminWizard.tsx` | 212 | `tertiary` · sm |
| `pages/admin/AdminWizard.tsx` | 216 | `primary` · sm |
| `pages/admin/AdminWizard.tsx` | 232, 244 | `primary` · sm + block |
| `pages/admin/AdminWizard.tsx` | 245 | `tertiary` · sm + block |
| `pages/admin/ReportCycles.tsx` | 103 | `tertiary` · sm |
| `pages/gestore/Account.tsx` | 57, 77, 87 | `tertiary` · md |
| `pages/gestore/BookingDetail.tsx` | 86, 146 | `primary` · md |
| `pages/gestore/BookingDetail.tsx` | 137 | `radio` · md |
| `pages/gestore/Calendar.tsx` | 68, 240 | `primary` · md |
| `pages/gestore/Calendar.tsx` | 212, 216, 220, 246, 249, 264 | `tertiary` · md |
| `pages/gestore/Calendar.tsx` | 243 | `secondary` · md |
| `pages/gestore/Channels.tsx` | 126, 133, 213, 228, 236 | `tertiary` · md |
| `pages/gestore/Channels.tsx` | 149, 209 | `primary` · md |
| `pages/gestore/CheckAnswer.tsx` | 275, 330, 361, 365 | `radio` · md |
| `pages/gestore/CheckAnswer.tsx` | 281, 297, 377 | `primary` · md |
| `pages/gestore/CheckAnswer.tsx` | 300 | `secondary` · md |
| `pages/gestore/CheckAnswer.tsx` | 284, 342, 385 | `tertiary` · md |
| `pages/gestore/OpenSlots.tsx` | 114 | `primary` · md |
| `pages/gestore/OpenSlots.tsx` | 117 | `tertiary` · md |
| `pages/gestore/DevicePush.tsx` | 114 | `primary` · md |
| `pages/gestore/EventDetail.tsx` | 89, 138, 146, 162 | `primary` · md |
| `pages/gestore/EventDetail.tsx` | 139 | `secondary` · md |
| `pages/gestore/EventDetail.tsx` | «Annulla» (disdetta) | `tertiary` · md |
| `pages/gestore/Fields.tsx` | 89, 150 | `primary` · md |
| `pages/gestore/Fields.tsx` | 92, 171 | `tertiary` · md |
| `pages/gestore/NotificationDetail.tsx` | 78 | `primary` · md |
| `pages/gestore/Notifications.tsx` | 26 | `tertiary` · md |
| `pages/gestore/OtpStep.tsx` | 66 | `primary` · md |
| `pages/gestore/OtpStep.tsx` | 69 | `tertiary` · md |
| `pages/gestore/Recurring.tsx` | 103, 184 | `primary` · md |
| `pages/gestore/Recurring.tsx` | 106 | `secondary` · md |
| `pages/gestore/Recurring.tsx` | 167 | `tertiary` · md |
| `pages/gestore/Register.tsx` | 138, 210 | `tertiary` · md |
| `pages/gestore/Register.tsx` | 206 | `primary` · md |
| `pages/gestore/Structure.tsx` | 67 | `primary` · md |
| `pages/gestore/Structure.tsx` | 88 | `tertiary` · md |
| `pages/gestore/Subscription.tsx` | 84, 94 | `tertiary` · md |
| `pages/gestore/Verifiche.tsx` | 59, 98 | `primary` · md |
| `pages/gestore/Verifiche.tsx` | 101 | `tertiary` · md |
| `pages/player/Account.tsx` | 48 | `tertiary` · md |
| `pages/player/BookingDetail.tsx` | 97, 110, 116 | `primary` · md |
| `pages/player/BookingDetail.tsx` | 102, 118 | `secondary` · md |
| `pages/player/Channels.tsx` | 57, 69, 109, 117, 168 | `primary` · md |
| `pages/player/Channels.tsx` | 76, 118, 160 | `tertiary` · md |
| `pages/player/History.tsx` | 44 | `primary` · md |
| `pages/player/Home.tsx` | 45 | `primary` · md |
| `pages/player/Login.tsx` | 64, 67, 98 | `tertiary` · md |
| `pages/player/Login.tsx` | 85 | `primary` · md |
| `pages/player/Login.tsx` | 94 | `secondary` · md |
| `pages/player/Position.tsx` | 172 | `primary` · md |
| `pages/player/Prefs.tsx` | 159 | `primary` · md |
| `pages/player/Prefs.tsx` | 168 | `tertiary` · md |
| `pages/player/Recover.tsx` | 72, 100 | `primary` · md |
| `pages/player/Recover.tsx` | 77, 105 | `tertiary` · md |
| `pages/player/Register.tsx` | 66 | `primary` · md |
| `pages/player/Register.tsx` | 70 | `tertiary` · md |
| `pages/player/SearchForm.tsx` | 184 | `primary` · md |
| `pages/player/SearchProgress.tsx` | 95, 117, 136, 160 | `primary` · md |
| `pages/player/SearchProgress.tsx` | 98, 118, 163 | `secondary` · md |
| `pages/player/SearchProgress.tsx` | 151 | `tertiary` · md |
| `pages/player/SearchRecap.tsx` | 158, 160, 175 | `primary` · md |
| `pages/player/SearchRecap.tsx` | 164, 178 | `secondary` · md |
| `pages/player/Verify.tsx` | 94, 102, 194, 220 | `primary` · md |
| `pages/player/Verify.tsx` | 97, 175, 226 | `tertiary` · md |

Totale: `primary` 72 (55 `md`, 17 `sm`), `secondary` 15 (`md`), `tertiary` 62 (47 `md`, 15 `sm`),
`primary danger` 1, `secondary danger` 1, `radio` 4, dal dato 1.

I 15 `secondary` e i casi particolari, uno per uno:

| Uso | Oggi | Diventa | Perché |
|---|---|---|---|
| `AccountDeletion.tsx:37` «Elimina account» | `danger-secondary` | `secondary` + `danger` | `124:3062`: tenue con testo rosso |
| `AccountDeletion.tsx:49` «Mantieni account» | `tertiary` | `secondary` | `124:3087`: tenue accanto al rosso |
| `AccountDeletion.tsx:52` «Conferma eliminazione» | `danger` | `primary` + `danger` | `124:3089`: pieno rosso |
| `AccountDeletion.tsx:91` «Esci» | `secondary` | `secondary` | sta al posto di «Torna all’account demo» (F11), che in `124:3096` è tenue |
| `gestore/CheckAnswer.tsx:300` «No, occupato» | `secondary` | `secondary` | `137:2867`: tenue accanto a «Sì, libero» |
| `player/SearchProgress.tsx:98` «No, continua» | `secondary` | `secondary` | coppia sì/no (regola 2) |
| `player/SearchProgress.tsx:118` · `player/BookingDetail.tsx:118` «Organizza un’altra partita» | `secondary` | `secondary` | seconda azione accanto alla principale |
| `player/SearchProgress.tsx:163` · `player/SearchRecap.tsx:178` «Mantieni la ricerca attuale» | `secondary` | `secondary` | come «Mantieni account» |
| `player/SearchRecap.tsx:164` «Modifica» | `secondary` | `secondary` | seconda azione accanto ad «Avvia» |
| `player/BookingDetail.tsx:102` «Annulla la prenotazione» | `secondary` | `secondary` | l'altra scelta rispetto ad «Autorizza questa alternativa»: è un'azione, non un «annulla» di modulo |
| `player/Login.tsx:94` «Continua con Google» | `secondary` | `secondary` | secondo modo di accedere |
| `gestore/Calendar.tsx:243` «Registra occupazione esterna» | `secondary` | `secondary` | seconda azione sulla selezione, accanto a «Segna disponibile» |
| `gestore/EventDetail.tsx` «Gestisci disdetta» | `secondary` | `secondary` | seconda azione accanto alla principale |
| `gestore/EventDetail.tsx` «Annulla» nella disdetta (prima «È un altro evento») | `secondary` | `tertiary` | annulla (regola 2) |
| `gestore/Calendar.tsx` «Visualizza» | – | `secondary` | azione sulla selezione, dopo «Segna chiuso»; è un link |
| `gestore/Recurring.tsx:106` «Modifica eccezioni» | `secondary` | `secondary` | seconda azione accanto a «Conferma ricorrenza» |
| `gestore/Fields.tsx:150` «Aggiungi campo» | `secondary` | **`primary`** | `71:1318`: nel disegno è pieno verde. È l'unica azione della pagina (il modulo con «Salva campo» è nel dialog) |
| `gestore/Subscription.tsx:84` azione del servizio | `secondary` | `tertiary` | «Gestisci abbonamento» `70:530` è bianco con bordo. «Attiva la prova · demo» `71:546` nel disegno è pieno, ma il bottone è uno solo per tutti gli stati: resta una variante sola |
| `gestore/Notifications.tsx:26` «Torna alla chat» | `secondary` | `tertiary` | `137:2867` *a vista*: bianco sul fondo pagina, navigazione; non compare con la chat fissa (D41) |
| `player/Home.tsx` (proposte in chat, poi tolte; il pulsante «Ricerca in corso» è sostituito dalla scheda fissata, D54) | `secondary` | `tertiary` | i suggerimenti del disegno (`71:1226`) sono chiari con bordo |
| «Salta» (`player/Verify.tsx:226`, `gestore/Verifiche.tsx:101`), «Torna all’account» (4 usi), «Esci» delle pagine account (`player/Account.tsx:48`, `gestore/Account.tsx:87`) | `secondary` | `tertiary` | navigazione (regola 2) |
| `core/chat/WidgetView.tsx:43` | dal dato | dal dato, **codice invariato** | `a.variant === "primary"` → `primary`, altrimenti `secondary`: le azioni non principali di un widget sono risposte alternative, quindi il tenue è giusto. Le scelte restano `radio` |
| `gestore/Calendar.tsx` 212, 216 (chevron), 220 «Oggi» | `secondary` | `tertiary` | navigazione; la larghezza la dà la griglia `g.nav` |

Tutti gli altri `secondary` di oggi diventano `tertiary` (righe nella tabella sopra).

### 3.2 `<button>` e collegamenti con uno stile proprio

| Dove | Oggi | Esito |
|---|---|---|
| `admin/tabs/CallWindows.tsx` 151, 161, 174, 177, 186, 189 | `<button>` con `ui.segment` | → `ActionButton variant="tertiary" size="xs"` (gruppo B″: «+ Fascia») |
| `admin/tabs/Contacts.tsx` 60, 65, 70 | `<button>` con `ui.segment` | → `tertiary` `xs` |
| `admin/tabs/Fields.tsx:154` «Modifica» | `<button>` con `ui.segment` | → `tertiary` `xs` (`92:3568`) |
| `pages/admin/AdminWizard.tsx` 127, 137 | `<button>` con `ui.segment` | → `tertiary` `xs` |
| `admin/ui.tsx:96` «Riprova» | `<button>` con `ui.segment` | → `tertiary` `xs` |
| `pages/admin/AdminStructures.tsx:136` «Apri ↗» (`91:648`), `admin/AdminLayout.tsx:41`, `admin/tabs/Overview.tsx:178`, `pages/admin/AdminCycle.tsx` 21, 63, 131, `AdminOperation.tsx:23`, `AdminReport.tsx:182`, `ReportCycles.tsx:89` | `<Link>` con `ui.segment` | → `ActionButton to=… variant="tertiary" size="xs"` |
| `pages/admin/AdminReport.tsx` 103, 108, 111 (CSV) | `<a download>` con `ui.segment` | → `ActionButton href=… download variant="tertiary" size="xs"` |
| `admin/ui.tsx:73` schede · `pages/admin/AdminWizard.tsx:79` indicatore dei passi (`<li>`) | `ui.segment` + `segmentOn` / `stepOn` | **restano**: sono segmenti, non bottoni (gruppo E) |
| `components/FieldPhotoInput/FieldPhotoInput.tsx:75` «Carica foto» | `.upload`: 36px, raggio 10, bordo, 13px 600 | **resta** (vedi 2.3): ha già i valori del disegno |
| `pages/gestore/Fields.tsx:163` matita | `g.iconBtn`: 44px quadrato, bordo, raggio 10 | **resta**: è già il `btn field-edit-pencil` del disegno; è quadrato, quindi prende la larghezza e non l'altezza del bottone |
| `pages/gestore/Channels.tsx` 95, 102, 111 · `Recurring.tsx:139` | `g.chip` con `aria-pressed` | **resta**: è un interruttore, non un'azione. Raggio da rivedere, sezione 4 |
| `admin/AdminLayout.tsx:87` «Esci» | `.logout`, voce della barra laterale | **resta**: è una voce di navigazione |
| `core/chat/ChatView.tsx:91` «Nuova chat» · `pages/gestore/Recurring.tsx:175` · `FieldPhotoInput.tsx:79` «Rimuovi» · `pages/player/Position.tsx:141` «Usa la mia posizione» · `pages/gestore/NotificationDetail.tsx:89` | testo sottolineato o semplice | **restano** collegamenti di testo, come nel disegno («⌖ Usa la mia posizione», «‹ Torna alle notifiche») |
| `Composer.tsx:44` invio · `Dialog.tsx:73` e `Toast.tsx:52` chiusura · `InfoTip.tsx:171` · `StructureCard.tsx` 55, 60 frecce | bottoni-icona tondi o nudi | **restano**: sono parte del loro componente |
| `RadioChoice.tsx:23` · `Row.tsx:60` · `CalendarGrid.tsx:158` | scelta, riga, cella | **restano**: non sono bottoni d'azione |

Diventano `ActionButton` 12 `<button>` e 12 collegamenti, tutti `tertiary` `xs`: 24, oltre ai 156 di 3.1
(**180 punti in tutto**). Dopo la migrazione `ui.segment` resta solo per le schede e per l'indicatore dei passi
del wizard.

### 3.3 Ordine dei lavori

1. `tokens.css`: i cinque token di 2.6.
2. `ActionButton.tsx` e `ActionButton.module.css`: API di 2.1, CSS di 2.5.
3. Tabella 3.1, file per file. Prima i casi particolari (cambiano nome o prop), poi il resto.
4. Tabella 3.2; poi via `.compact` da `admin/ui.module.css`.
5. Test di 2.7; `tsc` segnala ogni `variant="danger"` / `"danger-secondary"` rimasto.

## 4. Scostamenti dal disegno notati di passaggio

Da riportare in `docs/00-decisioni.md`.

1. **Questo ticket supera tre cose già scritte**: D7 per la sola forma dei bottoni (le Tavole restano il
   linguaggio, ma il bottone non è più una pillola); la nota di «La tua posizione» che accettava il «pulsante
   ActionButton primario a pillola (il frame: 46px, r=10)»; la specifica delle notifiche del gestore, che teneva
   la pillola da 48px.
2. **Altezza dei bottoni**: disegno 46 (app), 44 (notifiche, a vista) e 29 (admin, piccoli); codice 48 e 32.
3. **Colori**: il disegno Sites e admin usa `#254d3d` (primario), `#193c32` (testo), `#e5e8e1` (filetti),
   `#f7f8f4` / `#f5f7f0` (fondo), `#7c857f` (testo attenuato); i token sono `#123c2e`, `#15352b`, `#d4dbcb`,
   `#f6f6ef`, `#52665d`: più scuri e più contrastati. Solo `--color-danger` coincide.
4. **Il tenue ha due fondi nel disegno**: `#f5f7f0` in «Mantieni account» ed «Elimina account», `#e6f0de` in
   «No, occupato». Si usa uno solo, `--color-section`. [deciso dall'utente 2026-11-20]
5. **Carattere**: Inter nell'app e Arimo nell'admin; `--font-family` è Arial. Il 600 e il 500 del disegno non
   esistono in Arial.
6. **Campi di input**: disegno 48px, raggio 7, fondo `#f7f8f4`, bordo `#e5e8e1` (`106:2953`); nel dialog
   «Modifica campo» raggio ~10 a vista. Codice: `--height-field-input` 56px e `FieldBox` con `--radius-md` (16).
7. **Card**: disegno raggio 16 (`account-shortcuts`, `card`), 18 («Posizione predefinita»), 11 (statistiche admin);
   codice `--radius-lg` (20) per le card e `--radius-md` (16) per le righe.
8. **Dialog**: disegno raggio 22 (conferma eliminazione) e 20 (esito); codice `--radius-lg` (20).
9. **Chip dei preset**: disegno 44px, raggio 10; codice `g.chip` con `--radius-lg` (20), cioè di nuovo una
   pillola. Stessa correzione dei bottoni, ma è un altro componente.
10. **Voce attiva della navigazione in basso**: disegno raggio 10 (`active` 74×52); codice `--radius-md` (16).
11. **Schede dell'admin**: la scheda attiva nel disegno è `#e9f1dd` con bordo `#b7ca97` e testo `#355324`; in
    codice `segmentOn` ha il bordo `--color-primary`. I segmenti hanno raggio `--radius-sm` (10), i bottoni
    dell'admin ora 7.
12. **Composer**: nel disegno l'invio è un cerchio da 44 (`#2a533b`); in codice il composer è una pillola da
    `--height-composer` 60. Non toccato qui.
13. **Larghezza dei bottoni**: nel disegno Sites sono larghi quanto il testo e a sinistra, e nei modali di
    conferma dell'admin sono affiancati; in codice a tutta larghezza (2.3).
14. **«Aggiungi campo»** del gestore passa da secondario a primario, come nel disegno (`71:1318`).
15. **«Esci»** ha due aspetti: tenue nella card «Richiesta inviata» (dal frame), bianco con bordo nelle pagine
    account (navigazione).

## 5. Decisioni

Non restano domande aperte.

| # | Tema | Decisione | Di chi |
|---|---|---|---|
| 1 | Raggio | `md` 48px raggio 10; `sm` 40px raggio 7; `xs` 32px raggio 7 | deciso dall'utente 2026-11-20 |
| 2 | Nomi delle varianti | `secondary` = tenue senza bordo; `tertiary` = bianco con bordo 1px `--color-rule` | deciso dall'utente 2026-11-20 |
| 3 | Fondo del tenue | `--color-section`, non `--color-bg` | deciso dall'utente 2026-11-20 |
| 4 | Modali di conferma dell'admin | bottoni a tutta larghezza come oggi (`sm` + `block`) | deciso qui |
| 5 | «Carica foto» | resta in `FieldPhotoInput` (36px, raggio 10): nessuna quarta taglia | deciso qui |
| 6 | Usi senza riscontro nel disegno | regola 2 di 3.1: l'altra azione di una coppia → `secondary`; annulla, indietro, salta, navigazione → `tertiary` | deciso qui |
| 7 | Stati, altezze `md` e `xs`, peso, corpo, `--color-section-hover` | sezioni 2.3, 2.4, 2.6 | deciso qui |
