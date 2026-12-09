import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { LONG_PRESS_MS, MOVE_TOLERANCE_PX, applyDrag, edgeSpeed, hitTest, keysInRect, rectOf, type DragGeometry, type DragMode, type DragRect } from "./dragSelect";

interface DragBlock {
  key: string;
  day: string;
  row: number;
  rows: number;
}

interface Params {
  bodyRef: RefObject<HTMLElement | null>;
  /** L'intestazione fissa: il bordo alto della zona di scorrimento sta sotto di lei. */
  headRef: RefObject<HTMLElement | null>;
  columns: ReadonlyArray<{ id: string }>;
  byDay: ReadonlyMap<string, ReadonlyArray<DragBlock>>;
  rows: number;
  selected: ReadonlySet<string>;
  selectedColumns: ReadonlySet<string>;
  endedKeys: ReadonlySet<string>;
  onCommit: (next: Set<string>) => void;
}

export interface DragView {
  /** Le celle toccate dal rettangolo e se il gesto le aggiunge o le toglie. */
  preview: { keys: ReadonlySet<string>; mode: DragMode };
  /** I giorni (le colonne non intere) e le righe coperti, per le intestazioni e le ore. */
  range: { cols: ReadonlySet<string>; rowFrom: number; rowTo: number };
}

type Phase = "idle" | "pressed" | "waiting" | "dragging";

interface Gesture {
  phase: Phase;
  pointerId: number;
  touch: boolean;
  anchor: { col: number; rowStart: number; rowEnd: number };
  mode: DragMode;
  startX: number;
  startY: number;
  x: number;
  y: number;
  timer: number | undefined;
  raf: number | undefined;
  sig: string;
  keys: string[];
}

const IDLE: Gesture = { phase: "idle", pointerId: -1, touch: false, anchor: { col: 0, rowStart: 0, rowEnd: 0 }, mode: "add", startX: 0, startY: 0, x: 0, y: 0, timer: undefined, raf: undefined, sig: "", keys: [] };

/** Primo antenato che scorre in verticale; se non c'è, la pagina. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/**
 * Selezione per trascinamento (#124). Il mouse parte appena il puntatore lascia il blocco premuto; dito e penna con una pressione
 * lunga (il movimento prima scorre la pagina). Durante il gesto la selezione vera non cambia: si mostra un'anteprima e al rilascio
 * parte una sola `onCommit`. Niente `setPointerCapture`: cambierebbe il bersaglio del click.
 */
export function useDragSelect(params: Params) {
  const latest = useRef(params);
  latest.current = params;
  const g = useRef<Gesture>({ ...IDLE });
  /** Il click che segue un gesto va ignorato; con dito e penna una volta sola (`once`) e con scadenza, perché il click può non arrivare. */
  const suppress = useRef({ on: false, once: false });
  const suppressTimer = useRef<number | undefined>(undefined);
  /** Toglie l'attesa del rilascio del puntatore che ha lasciato il gesto prima di rilasciare (Esc, blur, secondo dito). */
  const releaseWait = useRef<(() => void) | null>(null);
  const [view, setView] = useState<DragView | null>(null);
  const listeners = useRef<Array<[string, (e: never) => void, boolean]>>([]);

  const geometry = (): DragGeometry | null => {
    const p = latest.current;
    const days = [...(p.bodyRef.current?.querySelectorAll<HTMLElement>("[data-day]") ?? [])];
    const first = days[0];
    if (!first) return null;
    const r0 = first.getBoundingClientRect();
    return {
      cols: days.map((d) => {
        const r = d.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
      top: r0.top,
      height: r0.height,
      rows: p.rows,
      rowGap: parseFloat(getComputedStyle(first).rowGap) || 0,
    };
  };

  const rectNow = (): DragRect | null => {
    const s = g.current;
    const geo = geometry();
    return geo ? rectOf(s.anchor, hitTest({ x: s.x, y: s.y }, geo)) : null;
  };

  /** Rifà il rettangolo dalle ultime coordinate; `setView` solo se cambia. */
  const refresh = () => {
    const s = g.current;
    const rect = rectNow();
    if (!rect) return;
    const p = latest.current;
    const sig = `${rect.colFrom}.${rect.colTo}.${rect.rowFrom}.${rect.rowTo}.${s.mode}`;
    if (sig === s.sig) return;
    s.sig = sig;
    s.keys = keysInRect(rect, p.columns, p.byDay, p);
    const cols = new Set<string>();
    for (let c = rect.colFrom; c <= rect.colTo; c++) {
      const id = p.columns[c]?.id;
      if (id !== undefined && !p.selectedColumns.has(id)) cols.add(id);
    }
    setView({ preview: { keys: new Set(s.keys), mode: s.mode }, range: { cols, rowFrom: rect.rowFrom, rowTo: rect.rowTo } });
  };

  const stopListening = () => {
    for (const [type, fn, capture] of listeners.current) window.removeEventListener(type, fn as EventListener, capture);
    listeners.current = [];
  };

  const armSuppress = (touch: boolean) => {
    window.clearTimeout(suppressTimer.current);
    suppress.current = { on: true, once: touch };
    // il mouse spedisce il click subito dopo il rilascio; un dito può non spedirlo affatto
    suppressTimer.current = window.setTimeout(() => (suppress.current = { on: false, once: false }), touch ? 450 : 0);
  };

  /**
   * Chiude il gesto. `swallowClick`: il click che segue il rilascio va ignorato; se il puntatore è ancora premuto (`released` falso:
   * Esc, blur, secondo dito) la soppressione attende il suo rilascio.
   */
  const finish = (commit: boolean, swallowClick: boolean, resetView = true, released = true) => {
    const s = g.current;
    const wasDragging = s.phase === "dragging";
    window.clearTimeout(s.timer);
    if (s.raf !== undefined) cancelAnimationFrame(s.raf);
    stopListening();
    if (commit && wasDragging) {
      const p = latest.current;
      // il rilascio può cadere altrove dell'ultimo movimento: il rettangolo si rifà dalle coordinate di adesso
      const rect = rectNow();
      if (rect) s.keys = keysInRect(rect, p.columns, p.byDay, p);
      const next = applyDrag(p.selected, s.keys, s.mode);
      const changed = next.size !== p.selected.size || [...next].some((k) => !p.selected.has(k));
      if (changed) p.onCommit(next);
    }
    g.current = { ...IDLE };
    if (swallowClick && wasDragging) {
      if (released) armSuppress(s.touch);
      else {
        // tiene la soppressione finché il puntatore non viene rilasciato: il click arriva solo allora
        window.clearTimeout(suppressTimer.current);
        suppress.current = { on: true, once: s.touch };
        const done = (ev: PointerEvent) => {
          if (ev.pointerId !== s.pointerId) return;
          cancelWait();
          armSuppress(s.touch);
        };
        const cancelWait = () => {
          window.removeEventListener("pointerup", done, true);
          window.removeEventListener("pointercancel", done, true);
          releaseWait.current = null;
        };
        window.addEventListener("pointerup", done, true);
        window.addEventListener("pointercancel", done, true);
        releaseWait.current = cancelWait;
      }
    }
    if (resetView) setView(null);
  };

  const startDragging = () => {
    const s = g.current;
    s.phase = "dragging";
    s.sig = "";
    if (s.touch) navigator.vibrate?.(10);
    refresh();
    const body0 = latest.current.bodyRef.current;
    const scroller = body0 ? scrollerOf(body0) : null;
    const tick = () => {
      const cur = g.current;
      if (cur.phase !== "dragging") return;
      const body = latest.current.bodyRef.current;
      if (body) {
        const head = latest.current.headRef.current;
        const top = head ? head.getBoundingClientRect().bottom : 0;
        const bottom = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight;
        const speed = edgeSpeed(cur.y, Math.max(top, scroller ? scroller.getBoundingClientRect().top : 0), bottom);
        if (speed !== 0) {
          if (scroller) scroller.scrollTop += speed;
          else window.scrollBy(0, speed);
          refresh();
        }
      }
      cur.raf = requestAnimationFrame(tick);
    };
    s.raf = requestAnimationFrame(tick);
  };

  // `blur` della finestra: in cattura prenderebbe anche il blur dei pulsanti
  const listen = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
    const capture = type !== "blur";
    window.addEventListener(type, fn as EventListener, capture);
    listeners.current.push([type, fn as (e: never) => void, capture]);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!e.isPrimary) return;
    // un nuovo gesto primario con uno ancora aperto (il rilascio è andato perso): si chiude il vecchio e si riparte
    if (g.current.phase !== "idle") finish(false, false);
    releaseWait.current?.();
    window.clearTimeout(suppressTimer.current);
    suppress.current = { on: false, once: false };
    const touch = e.pointerType !== "mouse";
    if (!touch && e.button !== 0) return;
    const btn = (e.target as Element).closest<HTMLElement>("[data-key]");
    const day = btn?.closest<HTMLElement>("[data-day]")?.dataset.day;
    if (!btn || !day || btn.getAttribute("aria-disabled") === "true") return;
    const p = latest.current;
    if (p.selectedColumns.has(day)) return;
    const block = p.byDay.get(day)?.find((b) => b.key === btn.dataset.key);
    const col = p.columns.findIndex((c) => c.id === day);
    if (!block || col < 0) return;
    // un evento già finito si sceglie con un tocco (solo «Visualizza»), ma non si trascina
    if (p.endedKeys.has(block.key)) return;

    g.current = {
      ...IDLE,
      phase: touch ? "waiting" : "pressed",
      pointerId: e.pointerId,
      touch,
      anchor: { col, rowStart: block.row, rowEnd: block.row + block.rows - 1 },
      mode: p.selected.has(block.key) ? "remove" : "add",
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
    };
    const s = g.current;
    if (touch) s.timer = window.setTimeout(() => s.phase === "waiting" && startDragging(), LONG_PRESS_MS);

    listen("pointermove", (ev) => {
      if (ev.pointerId !== s.pointerId || g.current !== s) return;
      s.x = ev.clientX;
      s.y = ev.clientY;
      if (s.phase === "waiting") {
        if (Math.hypot(s.x - s.startX, s.y - s.startY) > MOVE_TOLERANCE_PX) finish(false, false);
      } else if (s.phase === "pressed") {
        const geo = geometry();
        if (!geo) return;
        const hit = hitTest({ x: s.x, y: s.y }, geo);
        if (hit.col !== s.anchor.col || hit.row < s.anchor.rowStart || hit.row > s.anchor.rowEnd) startDragging();
      } else if (s.phase === "dragging") refresh();
    });
    listen("pointerup", (ev) => {
      if (ev.pointerId !== s.pointerId || g.current !== s) return;
      s.x = ev.clientX;
      s.y = ev.clientY;
      finish(true, true);
    });
    listen("pointercancel", (ev) => {
      if (ev.pointerId === s.pointerId && g.current === s) finish(false, true);
    });
    listen("pointerdown", (ev) => {
      if (!ev.isPrimary && g.current === s) finish(false, true, true, false);
    });
    listen("keydown", (ev) => {
      if (ev.key === "Escape" && g.current === s) finish(false, true, true, false);
    });
    listen("blur", () => {
      if (g.current === s) finish(false, true, true, false);
    });
  };

  const onClickCapture = (e: ReactMouseEvent<HTMLElement>) => {
    if (!suppress.current.on) return;
    if (suppress.current.once) suppress.current = { on: false, once: false };
    e.stopPropagation();
    e.preventDefault();
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLElement>) => {
    const s = g.current;
    if (s.touch && (s.phase === "waiting" || s.phase === "dragging")) e.preventDefault();
  };

  // il dito che trascina non deve far scorrere la pagina: serve un ascoltatore non passivo, che React non dà
  useEffect(() => {
    const body = params.bodyRef.current;
    if (!body) return;
    const stop = (e: TouchEvent) => {
      if (g.current.phase === "dragging" && e.cancelable) e.preventDefault();
    };
    body.addEventListener("touchmove", stop, { passive: false });
    return () => body.removeEventListener("touchmove", stop);
  }, [params.bodyRef]);

  // allo smontaggio niente ascoltatori né timer rimasti
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(
    () => () => {
      finishRef.current(false, false, false);
      releaseWait.current?.();
      window.clearTimeout(suppressTimer.current);
    },
    [],
  );

  return {
    view,
    bodyProps: { onPointerDown, onClickCapture, onContextMenu },
  };
}
