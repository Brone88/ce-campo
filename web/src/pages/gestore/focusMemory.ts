/** Posizione dell'utente prima che si apra un dialog in diretta: elemento attivo, selezione e scroll, da rimettere alla chiusura. */
export interface FocusSnapshot {
  el: HTMLElement | null;
  sel: { start: number; end: number; dir: "forward" | "backward" | "none" } | null;
  range: Range | null;
  x: number;
  y: number;
  scroller: HTMLElement | null;
  top: number;
}

/** Il primo antenato con scroll proprio. */
function scrollParent(el: Element | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/** Salva solo ciò che il browser lascia leggere: alcuni tipi di input non hanno selezione e `selectionStart` può lanciare. */
export function saveFocus(): FocusSnapshot {
  const a = document.activeElement;
  const el = a instanceof HTMLElement && a !== document.body ? a : null;
  let sel: FocusSnapshot["sel"] = null;
  let range: Range | null = null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    try {
      if (el.selectionStart !== null && el.selectionEnd !== null) sel = { start: el.selectionStart, end: el.selectionEnd, dir: el.selectionDirection ?? "none" };
    } catch {
      /* tipo di input senza selezione */
    }
  } else if (el?.isContentEditable) {
    const s = window.getSelection();
    if (s && s.rangeCount > 0) range = s.getRangeAt(0).cloneRange();
  }
  const scroller = scrollParent(el);
  return { el, sel, range, x: window.scrollX, y: window.scrollY, scroller, top: scroller?.scrollTop ?? 0 };
}

/** Rimette focus, selezione e scroll senza toccare il valore. Se l'elemento non c'è più il focus va al titolo della pagina. */
export function restoreFocus(s: FocusSnapshot): void {
  const { el } = s;
  if (el?.isConnected) {
    el.focus({ preventScroll: true });
    if (s.sel && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
      try {
        el.setSelectionRange(s.sel.start, s.sel.end, s.sel.dir);
      } catch {
        /* tipo di input senza selezione */
      }
    } else if (s.range?.startContainer.isConnected && s.range.endContainer.isConnected) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(s.range);
    }
  } else if (el) {
    document.querySelector<HTMLElement>("main h1, h1")?.focus({ preventScroll: true });
  }
  if (window.scrollX !== s.x || window.scrollY !== s.y) window.scrollTo(s.x, s.y);
  if (s.scroller?.isConnected && s.scroller.scrollTop !== s.top) s.scroller.scrollTop = s.top;
}
