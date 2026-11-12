# Spec #32 — Gestore: campanella, pagina «Notifiche», dettaglio sopra il Calendario

## 0. Premises (overrule here if wrong)

- **Source quality.** Figma REST returned 429 three times; every number below is **measured from the PNG (px ÷ 2)** and is approximate (±1). Radii, font sizes and whether uppercase is literal or a text-case could not be read.
- **The frame is a "Sites mobile" style mockup, not Tavole.** Evidence: MOCKUP pill, `digital mop®` header, colours that match no token (`#214a3b` text/primary, `#f5f7f0` bg, `#e6f0de` secondary fill), squared left-aligned buttons, borderless cards, `gestore.home.*` copy. By D7 it is **redrawn in Tavole with the same texts**: the PNG gives structure, order and copy; colours, radii, type and button shape come from existing tokens/components. **No new colour, size or radius token is needed.**
- Not implemented: MOCKUP pill (D7), `®` glyph, mockup header wordmark (stays `t("app.wordmark")`).

## 1. Header bell + dot

**Where.** Inside `AppHeader` itself when `variant === "gestore"`, so it appears on every gestore screen (the mockup shows it on Calendario, which uses `GestoreFrame`, not only `ChatView`). Also shown on `/gestore/notifiche` (`aria-current="page"`).

**"Nuova chat" stays.** The mockup never draws the chat header, so it is no evidence for removing it. Order on the chat screen: `wordmark · GESTORE …… Nuova chat · bell`. The bell is always the rightmost element so it does not move between screens.

**Tree**
```
header.header
  div.line                      (existing, flex baseline)
    span.wordmark
    span.context
    span.actions                (replaces .action; only rendered if action or bell)
      {action}                  (Nuova chat, chat only)
      Link.bell  to=/gestore/notifiche  aria-label=t("gestore.notifiche.title")
        Icon name="bell"
        span.dot  (only when unread)  aria-hidden
```

**CSS (AppHeader.module.css)**
- `.actions { display:flex; align-items:center; gap:var(--space-4); margin-left:auto; align-self:center; }` — flex is justified (child nodes), and `align-self:center` takes it out of the row's baseline alignment, which would misplace an SVG.
- `.bell { position:relative; display:block; width:22px; color:var(--color-muted); }` — width only; height comes from `Icon` (`aspect-ratio:1`). 22px = same as `BottomNav .icon`. Mockup glyph is ~13–14 wide, which is this path at 22–24px. Stroke in mockup `#6b786c` ≈ `--color-muted`. Hover/current: `color:var(--color-primary)`. Focus: `outline:2px solid var(--color-focus); outline-offset:2px` (as `.chip`).
- Hit area: `padding:var(--space-2); margin:calc(-1 * var(--space-2));` on `.bell` is acceptable (no height declared).
- `.dot { position:absolute; top:20%; right:0; width:6px; aspect-ratio:1; border-radius:50%; background:var(--color-accent); }` — mockup: Ø ≈ 5, sitting inside the icon box at its right edge, ~5px from the top, not overlapping the bell stroke. If padding is used on `.bell`, offset by it (`top:calc(var(--space-2) + 20%)`, `right:var(--space-2)`) or put the relative box on an inner span.
- **Dot colour — decide.** Mockup samples `#b4c985`, which is no token. Recommended `--color-accent` (#718b3e): same hue, visible on `--color-bg`. `--color-lime` (#d4ef7c) is nearly invisible on the background.

**Icon (Icon.tsx)** — add `"bell"` to `IconName`/`PATHS`, same 24×24 stroke-only style:
```
bell: "M7 15v-4a5 5 0 0 1 10 0v4l2 3H5zM10.5 21h3",
```
(dome, flared base closed by a base line, short detached clapper — the shape in the mockup.)

**Unread dot (visual rule only).** Shown / not shown, no count. Suggested condition: at least one pending check; whether new bookings also light it needs a "seen" notion — orchestrator decides.

## 2. Notifiche page — `/gestore/notifiche`

`GestoreFrame` with `composer={false}` (mockup has no composer). Mockup shows no app header; keep `AppHeader` — its `GESTORE` context label is the mockup's "GESTORE" eyebrow, so **do not repeat the eyebrow in the page**.

**Active tab: Calendario** (as designed, all three screens). `NavLink` will not do this by itself (`/gestore/notifiche` is not under `/gestore/calendario`, and Chat has `end`): `BottomNav` needs an explicit extra match for that item. Flag: the page's own button is "Torna alla chat", so Chat-active would also be defensible; the design says Calendario.

**Tree → mapping**
```
section
  h1  page.title   "Notifiche"
  p   page.lede    "Verifiche e prenotazioni della tua struttura."
ActionButton variant="secondary" to="/gestore"   "Torna alla chat"
section g.section  aria-labelledby
  h2 g.heading     "Verifiche disponibilità"
  Row … (one per pending check)      | empty: p g.muted
section g.section
  h2 g.heading     "Prenotazioni effettuate"
  Row … (one per booking, same filter as today: origin cecampo, not CANCELLED) | empty: p g.muted
```
- Spacing is entirely the existing rhythm: `Screen .content > * + *` (space-4), `g.section` (space-6 top, space-3 between children). Mockup gaps (title→lede 12, lede→button 18, button→heading ~30, heading→card 14, card→next heading ~38) confirm the order, not new values.
- **"Torna alla chat"**: mockup is a 148×44 white, left-aligned, squared button. Tavole = `ActionButton secondary`, full width, as "Torna all'account" in Structure/Fields/Channels. Position as designed: under the lede, above the lists (not at the bottom like the account pages).
- **Headings**: mockup has ~16px semibold sentence-case headings; Tavole's `g.heading` is the 11px uppercase muted eyebrow already used for these same two headings in Home. Use `g.heading` (CSS uppercase, copy unchanged). Flag only.
- **Dropped vs current Home**: the count badge (`g.count`, `data-testid="checks-count"`) and the InfoNote "Una sola domanda per slot…" are not in the design → not on this page.

**Rows.** Mockup card: 350×88, white, no border, title "Circolo degli Ulivi · Campo 1" (~15 semibold), subtitle "29 ottobre · 17:00–18:30" (~13 regular), `›` at the right, whole card is the link.
- **Recommended (no component change):** existing `Row` as a link, `title = "{structureName} · {fieldName}"`, `subtitle = "{dayOf} · {rangeOf}"` (the string CheckCard builds today), `indicator = badgeOf(startAt)` — exactly how Home lists bookings now. Border, radius-md, min-height 64 come from `Row`.
- **Alternative, closer to the frame (true gap):** make `Row.indicator` optional and add a trailing chevron: `span.chevron` after `.details`, `align-self:center; padding-right:var(--space-4); color:var(--color-muted); font-size:var(--font-size-xl); line-height:1;` content `›`, `aria-hidden`. No height, no divider (the mockup has none on that side).
- Targets: check → `/gestore/calendario?verifica={id}`; booking → `/gestore/calendario?prenotazione={id}`.

**Empty states — already in Figma copy, reuse (nothing to invent):**
- `gestore.home.nessuna-verifica-in-attesa-per-quest` "Nessuna verifica in attesa per questa struttura."
- `gestore.home.nessuna-nuova-prenotazione-la-notifi` "Nessuna nuova prenotazione. La notifica arriverà solo dopo l’assegnazione."
Both as `p.g.muted`, shown only on query success, as today. Loading: `common.loading` in `page.lede`.

## 3. Calendario + detail card

Inserted in `GestoreCalendar` **between the page header `<section>` and the toolbar**, only when `?verifica=` or `?prenotazione=` is present. The calendar below is untouched, but should anchor to the item (`campo` = its field, `giorno` = its day) so the slot is visible.

```
a.g.link (+ .back)  to=/gestore/notifiche      "‹ Torna alle notifiche"
article.g.card  aria-labelledby
  p.g.eyebrow        "Verifica disponibilità" | "Prenotazione effettuata"
  h2.g.cardTitle     "{fieldName} · {structureName}"
  p.g.muted          "{dayOf} · {rangeOf}"
  p (body text)      "Il campo è libero? Il sì non lo riserva." | "Prenotazione confermata · {name}"
  div.g.pair         actions
```
- **Card = `g.card`** (white, 1px `--color-rule`, radius-lg, padding space-4, children space-2) — the same composition as `TrialNotice`. **Not `ResultCard state="pending"`**: that is dashed on `--color-bg` and has no body-text slot; the mockup card is solid white. Mockup: 354×220, padding ≈ 16, no visible border (Tavole adds the rule).
- **Name order is swapped on purpose**: list rows are "Struttura · Campo", the card title is "Campo · Struttura". Keep both.
- Eyebrow: `g.eyebrow` (11px, 700, uppercase via CSS). Mockup eyebrow is dark, Tavole's is muted — keep the token.
- Body line: default text colour, `font-size:var(--font-size-md)`; the only rule not already in a class (e.g. `.cardText` in Gestore.module.css). In the mockup it is darker than the date line, so not `g.muted`.
- Actions: `margin-top:var(--space-4)` on the `g.pair` (mockup gap text→buttons ≈ 25 vs ≈ 14 between text lines).
- **Back link**: `g.link` (primary, 12px, 700, underlined — Tavole's link style; the mockup's is 14 semibold, no underline). The `‹` is drawn as `::before { content:"\2039"; margin-right:var(--space-2); }` on a `.back` modifier, not as copy (it is visibly a separate glyph in the mockup) — unverifiable from the PNG, flag. Sits right under the lede; card follows at the normal space-4.

**Verifica variant**
- `g.pair` (two equal columns, gap space-2): `ActionButton` primary "Sì, libero" + `ActionButton variant="secondary"` "No, occupato". Mockup buttons are 140×44, gap 10, squared, left-aligned text; Tavole keeps the 48px pill with centred text from `ActionButton` — no overrides.
- "No, occupato" expansion (not drawn): reuse CheckCard's existing form unchanged (title `gestore.no.intervallo-occupato`, `g.pair` dalle/alle, reason radios, "Registra indisponibilità", "Annulla") replacing the two buttons inside the same card. The mutation logic of `CheckCard` is reused; only its `ResultCard` wrapper is replaced.
- After answering (not drawn): existing toasts, then back to `/gestore/notifiche` (replace) — proposal.

**Prenotazione variant**
- Single `ActionButton` primary "Segnala variazione" → existing `/gestore/prenotazioni/{id}/variazione`. Placed in the same `g.pair`, so it takes the first column — the mockup button is the same 140 width as "Sì, libero", not full width.
- "Prenotazione confermata · Marco": needs the player's first name. `BookingDetail` has `b.player?.name`; check that the data used here carries it — if absent, render without " · name".
- `/gestore/prenotazioni/:id` **stays** (calendar cells open it; it has the conflict/timeline state). Only the Notifiche rows point to the calendar detail.

**Stale / missing item (not drawn):** keep the back link, replace the card with one `p.g.muted` — candidates `gestore.checks.stale` (check already answered) and `gestore.booking.notFound`. Orchestrator to confirm wording.

## 4. Copy

| Visible text (exact) | Key |
|---|---|
| Notifiche (page title, bell label) | **new** `gestore.notifiche.title` — `gestore.home.notifiche` has the same text but is the Account row "canale preferito e orari"; do not reuse |
| Verifiche e prenotazioni della tua struttura. | **new** `gestore.notifiche.lede` |
| Torna alla chat | `action.torna-alla-chat` |
| Verifiche disponibilità | `gestore.home.verifiche-disponibilita` |
| Prenotazioni effettuate | `gestore.home.prenotazioni-effettuate` |
| empty states | the two `gestore.home.nessuna-…` keys above |
| Torna alle notifiche | **new** `gestore.calendar.torna-alle-notifiche` (without `‹`) |
| Verifica disponibilità (eyebrow, uppercase by CSS) | **new** `gestore.calendar.verifica-disponibilita` |
| Prenotazione effettuata (eyebrow) | `gestore.booking.prenotazione-effettuata` |
| Il campo è libero? Il sì non lo riserva. | **new** `gestore.calendar.il-campo-e-libero` |
| Prenotazione confermata · {name} | **new** `gestore.calendar.prenotazione-confermata` = "Prenotazione confermata · {name}" (+ a no-name form if needed) |
| Sì, libero / No, occupato / Segnala variazione | `action.si-libero` / `action.no-occupato` / `action.segnala-variazione` |

Flag: eyebrows are drawn uppercase ("VERIFICA DISPONIBILITÀ"); stored sentence-case + CSS uppercase like every other `g.eyebrow`. Confirm against Figma when the API is back.

## 5. Calendario header: mockup vs current page

| | Mockup (Sites frame) | Current `Calendar.tsx` (Tavole frame 54:566) |
|---|---|---|
| Eyebrow | STRUTTURA (`gestore.home.struttura`) | — |
| Title | Calendario (only `nav.gestore.calendar` exists) | "Una settimana in campo" |
| Lede | "Disponibilità e deleghe dei tuoi campi." (`gestore.home.disponibilita-e-deleghe-dei-tuoi-cam`) | "Puoi selezionare le fasce dal calendario o dettarle a {agentName}." |
| Card head | "CALENDARIO DELLA STRUTTURA" / "I tuoi campi" | none (field select + radios) |

**Recommendation: do not change it in #32.** The calendar half of 137:2867 is the old Sites backdrop pasted under the new card (it is visibly broken: the Campo 3 column overflows the frame), the ticket says "the existing calendar below", and the current copy comes from the Tavole calendar frame. If the user does want the title aligned, it is a copy-only change: `page.title` = new `gestore.calendar.title` "Calendario" + lede from the existing key; the STRUTTURA eyebrow and the "I tuoi campi" card stay out. **User decision.**

## 6. Chat screen after the cleanup

`Intro` in `Home.tsx` keeps: title "Il tuo segretario digitale", `DeletionCancelledNote`, `TrialNotice`, and the "Una prenotazione è arrivata fuori da …" suggestions. Both list sections (heading, count, InfoNote, CheckCards, booking Rows) move out. `web/src/pages/gestore/gestore.test.tsx` references `CheckCard` / the checks section and will need updating.

## 7. Open decisions

1. Row style: existing `Row` with date-badge indicator (recommended) vs. trailing-chevron extension.
2. Dot colour: `--color-accent` (recommended) vs. `--color-lime` vs. a new token for `#b4c985`.
3. Dot condition: pending checks only, or also unseen bookings.
4. Active tab on Notifiche: Calendario (design) — confirm.
5. Calendario title/lede: leave (recommended) or align to "Calendario".
6. After-answer navigation and stale-item wording (not in Figma).
7. Player name in the booking card: available in the data, and acceptable to show?
8. Re-read 137:2867 via REST when the quota resets to confirm uppercase/`‹`/radii.
