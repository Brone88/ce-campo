/**
 * Risposte scritte alle scelte dei canali di testo (WhatsApp, Telegram) (D37). Il codice esegue SOLO quando la risposta, intera,
 * coincide con una forma di un insieme chiuso; tutto il resto va al modello, con `markConfirmation` e le chiavi di autorizzazione
 * di sempre. Funzione pura: chi chiama esegue `runPending`.
 *
 * Cancello: scelte fresche (non `carried`, con `at`, meno di 30 minuti) e una risposta «semplice» (niente «?», emoji, «…» o altre scritture). Forme:
 *  1. «sì» / «ok» / «va bene» / «certo» / «confermo» con UNA sola azione «sì» (con piu schede: «Sì a quale?», una volta);
 *  2. «no» / «no grazie» con UNA sola azione «no»;
 *  3. l'etichetta intera;
 *  4. il nome della scheda (con piu schede): l'hint intero o una sua parola distintiva (presente solo in quella scheda), con al piu un prefisso (il, lo, la, l', sì, prendo);
 *     per annullare vuole il «sì» davanti; verifiche: «{nome} libero|occupato»;
 *  5. un ordinale esatto sulle schede stampate («la prima», «il secondo», «l'ultima»), mai per annullare;
 *  6. motivi: l'unica parola distintiva dell'etichetta («chiusura», «esterna», «altro»);
 *  7. un numero secco, solo per i messaggi gia consegnati con i numeri (scelte senza `command`).
 */
import type { NumberedOption } from "./state";

/** Parole che da sole fanno una conferma scritta («sì», «ok», «va bene», «procedi»…). */
const CONFIRM_YES = new Set(["sì", "si", "ok", "okay", "certo", "autorizzo", "confermo", "conferma", "procedi", "avvia", "avviala", "vai", "perfetto", "esatto", "yes", "d'accordo", "accetto", "prenota", "prenotalo", "prenotala", "va bene"]);
/** Il sottoinsieme senza ambiguità: solo accanto a queste valgono le cortesie («sì grazie» sì, «ok grazie» no). */
const CONFIRM_FIRM = new Set(["sì", "si", "certo", "autorizzo", "confermo", "conferma", "procedi", "avvia", "avviala", "accetto", "prenota", "prenotalo", "prenotala", "d'accordo"]);
/** Riempitivi ammessi in ogni conferma, che da soli non confermano nulla. */
const CONFIRM_FILLER = new Set(["la", "il", "lo", "le", "i", "gli", "pure", "allora"]);
/** Cortesie ammesse solo accanto a un sì forte. */
const CONFIRM_COURTESY = new Set(["grazie", "dai", "per", "favore", "mille", "che"]);

/** Parole minuscole, senza punteggiatura e articoli elisi («l'avviso» → «avviso»); «18.30» → «18:30»; «va bene» è una parola sola. */
export function confirmTokens(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/(\d)\.(\d)/g, "$1:$2")
    .replace(/(?<!\d):|:(?!\d)/g, " ")
    .replace(/[^\p{L}\p{N}':]+/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^(?:l|un|all|dell|nell)'(?=\p{L})/u, "").replace(/^'+|'+$/g, ""))
    .filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    if (w === "bene" && out[out.length - 1] === "va") out[out.length - 1] = "va bene";
    else out.push(w);
  }
  return out;
}

/**
 * Conferma scritta di un'azione in attesa con etichetta `label`: la frase INTERA è una conferma. Ogni parola è un sì
 * («sì», «ok», «va bene»…), un riempitivo, una parola dell'etichetta o, accanto a un sì forte, una cortesia
 * («sì grazie»); e c'è almeno un sì, oppure la frase è l'etichetta stessa («invia richiesta»).
 * Non confermano: «va bene così, grazie», «ok grazie», «la prenotazione?», «annulla» da solo, «sì fino alle 19» (etichetta 18:30).
 */
export function isAffirmative(text: string, label = ""): boolean {
  const t = text.trim();
  if (t.length === 0 || t.length > 60) return false;
  // un «?», un emoji, un'altra scrittura o i puntini di sospensione non sono mai una conferma
  if (!isPlainReply(t)) return false;
  const words = confirmTokens(t);
  if (words.length === 0) return false;
  const labelWords = confirmTokens(label);
  const firm = words.some((w) => CONFIRM_FIRM.has(w));
  const allowed = (w: string) => CONFIRM_YES.has(w) || CONFIRM_FILLER.has(w) || labelWords.includes(w) || (firm && CONFIRM_COURTESY.has(w));
  if (!words.every(allowed)) return false;
  return words.some((w) => CONFIRM_YES.has(w)) || (labelWords.length > 0 && words.join(" ") === labelWords.join(" "));
}

/* ───────── parole ───────── */

/**
 * Una risposta «semplice»: solo lettere a-z e vocali accentate italiane, cifre ASCII, spazi e punteggiatura comune, e ogni parola e fatta
 * di lettere / cifre (con al piu un «-», «'», «:», «.», «,» o «·» in mezzo e un «.», «,» o «!» in coda). Un emoji, un'altra scrittura o
 * lettere «strane» (fullwidth, ø, ß, apici, cifre cerchiate, segni combinanti come «s̶ì̶»), un «?» in ogni forma, i puntini («…» o «..»),
 * una faccina («:)», «-.-», «:-») o un segno da solo non lo sono: mai una conferma.
 */
const LETTERS = "A-Za-zàáèéìíòóùúÀÁÈÉÌÍÒÓÙÚ";
const PLAIN_CHARS = new RegExp(`^[${LETTERS}0-9 \t\r\n.,!'’:·#)-]*$`);
const PLAIN_WORD = new RegExp(`^#?[${LETTERS}0-9]+(?:[-'’:.,·][${LETTERS}0-9]+)*[.,!]?$`);
const LEGACY_DIGIT = /^\d{1,2}[.)]$/;
export function isPlainReply(raw: string): boolean {
  const t = raw.normalize("NFC");
  if (!PLAIN_CHARS.test(t) || /\.{2,}/.test(t)) return false;
  const parts = t.split(/\s+/).filter(Boolean);
  return parts.every((w, i) => PLAIN_WORD.test(w) || LEGACY_DIGIT.test(w) || (w === "·" && i > 0 && i < parts.length - 1));
}

/** Minuscole, senza accenti né punteggiatura («l'ultima» → «l ultima»). */
const fold = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const words = (s: string): string[] => fold(s).split(" ").filter(Boolean);
const isDigits = (w: string): boolean => /^\d+$/.test(w);

/** Oltre questo tempo le scelte non eseguono piu nulla da sole: decide il modello, con l'autorizzazione di sempre. */
export const OPTIONS_STALE_MS = 30 * 60_000;

/** Le uniche risposte che valgono come sì o no (intere, già senza accenti e punteggiatura finale). */
const YES_FORMS = new Set(["si", "si grazie", "ok", "va bene", "certo", "confermo", "si confermo"]);
const NO_FORMS = new Set(["no", "no grazie"]);
/** Prefissi ammessi davanti a un nome (uno solo): articoli, «sì», «prendo». */
const NAME_PREFIXES = new Set(["il", "lo", "la", "l", "si", "prendo"]);
const ORDINAL_FORMS: Record<string, number> = { "il primo": 0, "la prima": 0, "il secondo": 1, "la seconda": 1, "il terzo": 2, "la terza": 2, "l ultimo": -1, "l ultima": -1 };
/** Parole generiche dei motivi: non bastano da sole a sceglierne uno. */
const GENERIC_LABEL = new Set(["prenotazione", "motivo"]);
/**
 * Parole che non nominano mai una scheda: articoli e preposizioni, sì / no e cortesie, ordinali, libero / occupato, altro / nessuno / tutti,
 * «campo» e «struttura». Con le parole di meno di 3 lettere e le cifre.
 */
const NOT_A_NAME = new Set([
  "il", "lo", "la", "l", "i", "gli", "le", "un", "una", "uno", "a", "da", "di", "in", "con", "per", "su", "del", "della", "dei", "delle", "al", "alla", "nel", "nella",
  "si", "no", "ok", "va", "bene", "certo", "grazie", "mille", "prego", "prendo", "confermo",
  "primo", "prima", "secondo", "seconda", "terzo", "terza", "quarto", "quarta", "ultimo", "ultima",
  "libero", "libera", "liberi", "occupato", "occupata", "occupati", "altro", "altra", "altri", "altre", "nessuno", "nessuna", "tutti", "tutte",
  "campo", "campi", "struttura", "strutture",
]);
const nameToken = (w: string): boolean => w.length >= 3 && !isDigits(w) && !NOT_A_NAME.has(w);

/**
 * Azioni «sì» che chiudono o annullano qualcosa: per nome vogliono il «sì» davanti, mai un nome nudo né un ordinale.
 * Senza comando (scelte salvate prima) vale lo stesso.
 */
const DESTRUCTIVE = new Set(["p_booking_cancel", "conflict_report", "alt_decline", "delegation_revoke_confirm", "external_release", "closure_reopen", "search_stop"]);
const isDestructive = (o: NumberedOption): boolean => !o.command || DESTRUCTIVE.has(o.command);

/** Elenco con «o» prima dell'ultimo: «A, B o C». */
export const joinOr = (items: string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} o ${items[items.length - 1]}`);

/** L'unica domanda ripetuta con una frase fissa: un «sì» secco con piu schede prenotabili; dice la forma che il resolver accetta davvero. */
export const REASK = {
  whichYes: (hints: string[], command = ""): string => {
    const first = hints[0] ?? "";
    if (command === "check_answer") return `Sì a quale? Scrivimi il campo e se è libero o occupato, tipo «${first} libero».`;
    if (command === "external_release") return `Sì a quale? Scrivimi «sì» e il campo, tipo «sì ${first}».`;
    if (command === "conflict_report") return `Sì a quale? Scrivimi «sì» e il codice, tipo «sì ${first}».`;
    if (command === "p_booking_cancel") return `Sì a quale? Scrivimi «sì» e il codice, tipo «sì ${first}».`;
    return `Sì a quale? Scrivimi il nome: ${joinOr(hints)}.`;
  },
};

export type OptionReply =
  | { kind: "pick"; option: NumberedOption; via: "label" | "yes" | "no" | "name" | "ordinal" | "digit" }
  | { kind: "reask"; text: string };

export interface ResolveOpts {
  /** Le scelte non sono appena uscite (rimaste dopo un'azione, un avviso o una risposta del modello): non eseguono mai da sole. */
  carried?: boolean;
  /** Ammette la domanda ripetuta (solo canali di testo). */
  reask?: boolean;
  /** La domanda e gia stata ripetuta una volta per queste scelte. */
  reasked?: boolean;
  /** Eta delle scelte in ms; ignota o illeggibile (NaN) = nessuna esecuzione, salvo il numero secco delle scelte vecchie. */
  ageMs?: number;
}

/** Le schede distinte (per hint) in ordine di apparizione. */
const cardHints = (shown: NumberedOption[]): string[] => [...new Set(shown.map((o) => o.hint).filter((h): h is string => !!h))];

/** Un'opzione senza sì né no, senza testo e senza nome di scheda: una scelta tra etichette (motivi, campi). */
const isChoice = (o: NumberedOption): boolean => !o.yes && !o.no && o.text === undefined && !o.hint;

/**
 * Risolve la risposta scritta SOLO se coincide, per intero, con una forma di un insieme chiuso (vedi D37); altrimenti `null` e decide il
 * modello, con `markConfirmation` e le chiavi di autorizzazione di sempre. Il codice non indovina mai.
 */
export function resolveOptionReply(text: string, options: NumberedOption[], opts: ResolveOpts = {}): OptionReply | null {
  const shown = options.filter((o) => !o.silent);
  if (shown.length === 0) return null;
  const raw = text.trim();
  // emoji, altre scritture, «?» in ogni forma e «…» vanno al modello
  if (!isPlainReply(raw)) return null;
  const flat = fold(raw);
  if (!flat) return null;
  const toks = flat.split(" ");
  const pick = (option: NumberedOption, via: Extract<OptionReply, { kind: "pick" }>["via"]): OptionReply => ({ kind: "pick", option, via });

  // 7. un numero secco: solo i messaggi gia consegnati con i numeri (scelte salvate prima, senza `command`: nemmeno i suggerimenti testuali nuovi)
  if (isDigits(flat)) {
    if (opts.carried) return null;
    const hit = shown.find((o) => !o.command && o.n > 0 && o.n === Number(flat));
    return hit ? pick(hit, "digit") : null;
  }

  // il cancello: scelte fresche, appena uscite, con una data recente (una data illeggibile vale «vecchia»)
  if (opts.carried || opts.ageMs === undefined || !(opts.ageMs < OPTIONS_STALE_MS)) return null;

  const yes = shown.filter((o) => o.yes);
  const no = shown.filter((o) => o.no);
  const hints = cardHints(shown);

  // 1. «sì» (e le sue forme): l'unica azione «sì»; con piu schede si chiede quale, una volta
  if (YES_FORMS.has(flat)) {
    if (yes.length === 1) return pick(yes[0]!, "yes");
    if (yes.length >= 2 && hints.length > 0 && opts.reask && !opts.reasked) return { kind: "reask", text: REASK.whichYes(hints, yes[0]!.command) };
    return null;
  }
  // 2. «no» (e «no grazie»): l'unica azione «no»
  if (NO_FORMS.has(flat)) return no.length === 1 ? pick(no[0]!, "no") : null;

  // 3. l'etichetta intera, se una sola opzione la porta (scelte tra etichette e suggerimenti testuali compresi)
  const sameLabel = shown.filter((o) => fold(o.label) === flat);
  if (sameLabel.length === 1) return pick(sameLabel[0]!, "label");

  // 5. ordinali esatti, PRIMA dei nomi, contati sulle schede STAMPATE (anche senza azioni): una scheda senza azione, un «no» o un annullamento vanno al modello
  if (flat in ORDINAL_FORMS) {
    const printed = shown.find((o) => o.printed)?.printed;
    if (!printed || hints.length < 2) return null;
    const idx = ORDINAL_FORMS[flat]!;
    const hint = shown.find((o) => o.card === (idx < 0 ? printed.length - 1 : idx))?.hint;
    if (!hint) return null;
    const ops = shown.filter((o) => o.hint === hint && o.yes);
    return ops.length === 1 && !isDestructive(ops[0]!) && ops[0]!.command !== "check_answer" ? pick(ops[0]!, "ordinal") : null;
  }

  // 4. il nome della scheda (con piu schede): l'hint intero o una sua parola distintiva, con al piu un prefisso
  if (hints.length >= 2) {
    const prefixed = NAME_PREFIXES.has(toks[0]!) && toks.length > 1;
    const prefix = prefixed ? toks[0]! : "";
    const name = prefixed ? toks.slice(1).join(" ") : flat;
    // l'unicita di una parola si conta su TUTTE le schede stampate, anche quelle che non si possono prenotare
    // (con i doppioni: due schede stampate con lo stesso nome, una prenotabile e una no, non hanno un nome unico)
    const printedList = (shown.find((o) => o.printed)?.printed ?? hints).filter(Boolean);
    const tokensOf = new Map([...new Set([...printedList, ...hints])].map((h) => [h, words(h)]));
    const inHints = (w: string) => printedList.filter((h) => tokensOf.get(h)!.includes(w)).length;
    const nameMatches = (h: string): boolean =>
      (name === fold(h) && printedList.filter((x) => fold(x) === name).length === 1) || tokensOf.get(h)!.some((w) => name === w && nameToken(w) && inHints(w) === 1);
    // verifiche del gestore: «Campo 1 libero», «Campo 1 occupato», «sì Campo 1», «no Campo 1» e nient'altro
    for (const h of hints) {
      const hf = fold(h);
      const ops = shown.filter((o) => o.hint === h);
      if (!ops.some((o) => o.command === "check_answer")) continue;
      const answer = flat === `${hf} libero` || flat === `si ${hf}` ? "yes" : flat === `${hf} occupato` || flat === `no ${hf}` ? "no" : null;
      if (!answer) continue;
      const o = ops.filter((x) => (answer === "yes" ? x.yes : x.no));
      return o.length === 1 ? pick(o[0]!, "name") : null;
    }
    const hits = hints.filter(nameMatches);
    if (hits.length === 1) {
      const ops = shown.filter((o) => o.hint === hits[0] && o.yes);
      if (ops.length !== 1 || ops[0]!.command === "check_answer") return null;
      // annullare per nome vuole anche il «sì»
      if (isDestructive(ops[0]!) && prefix !== "si") return null;
      return pick(ops[0]!, "name");
    }
    if (hits.length > 0) return null;
  }

  // 6. motivi: l'unica parola distintiva dell'etichetta («chiusura», «esterna», «altro»)
  const choices = shown.filter(isChoice);
  if (choices.length >= 2) {
    const hits = choices.filter((o) => {
      const dist = words(o.label).filter((w) => !GENERIC_LABEL.has(w));
      return dist.length === 1 && dist[0] === flat;
    });
    if (hits.length === 1) return pick(hits[0]!, "name");
  }
  return null;
}
