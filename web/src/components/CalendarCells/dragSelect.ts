/** Trascinamento per selezionare le mezz'ore del calendario del gestore (#124): la parte pura, senza DOM. */

/** Pressione lunga di dito e penna prima che parta il trascinamento. */
export const LONG_PRESS_MS = 350;
/** Movimento tollerato durante la pressione lunga: oltre, è lo scorrimento della pagina. */
export const MOVE_TOLERANCE_PX = 8;

export interface DragGeometry {
  /** Bordi sinistro e destro di ogni colonna-giorno, nell'ordine delle colonne. */
  cols: Array<{ left: number; right: number }>;
  /** Bordo alto della prima riga e altezza di tutta la griglia del giorno. */
  top: number;
  height: number;
  rows: number;
  rowGap: number;
}

/** Colonna (da 0) e riga (da 1) sotto un punto; fuori dai bordi si ferma alla più vicina. */
export function hitTest(point: { x: number; y: number }, geo: DragGeometry): { col: number; row: number } {
  const pitch = (geo.height + geo.rowGap) / Math.max(1, geo.rows);
  const raw = Math.floor((point.y - geo.top + geo.rowGap / 2) / pitch);
  const row = Math.min(Math.max(raw, 0), Math.max(0, geo.rows - 1)) + 1;
  let col = 0;
  let best = Infinity;
  geo.cols.forEach((c, i) => {
    const d = point.x < c.left ? c.left - point.x : point.x > c.right ? point.x - c.right : 0;
    if (d < best) {
      best = d;
      col = i;
    }
  });
  return { col, row };
}

export interface DragRect {
  colFrom: number;
  colTo: number;
  rowFrom: number;
  rowTo: number;
}

/** Il rettangolo giorni × mezz'ore dalla partenza (le righe dell'evento, se lo è) al puntatore. */
export function rectOf(anchor: { col: number; rowStart: number; rowEnd: number }, cur: { col: number; row: number }): DragRect {
  return {
    colFrom: Math.min(anchor.col, cur.col),
    colTo: Math.max(anchor.col, cur.col),
    rowFrom: Math.min(anchor.rowStart, cur.row),
    rowTo: Math.max(anchor.rowEnd, cur.row),
  };
}

interface RectBlock {
  key: string;
  row: number;
  rows: number;
}

/** Le chiavi dei blocchi che il rettangolo tocca, anche in parte: salta i blocchi finiti e le colonne dei giorni interi. */
export function keysInRect(
  rect: DragRect,
  columns: ReadonlyArray<{ id: string }>,
  byDay: ReadonlyMap<string, ReadonlyArray<RectBlock>>,
  skip: { endedKeys: ReadonlySet<string>; selectedColumns: ReadonlySet<string> },
): string[] {
  const out: string[] = [];
  for (let c = rect.colFrom; c <= rect.colTo; c++) {
    const id = columns[c]?.id;
    if (id === undefined || skip.selectedColumns.has(id)) continue;
    for (const b of byDay.get(id) ?? []) {
      if (b.row > rect.rowTo || b.row + b.rows - 1 < rect.rowFrom) continue;
      if (skip.endedKeys.has(b.key)) continue;
      out.push(b.key);
    }
  }
  return out;
}

export type DragMode = "add" | "remove";

export function applyDrag(selected: ReadonlySet<string>, keys: Iterable<string>, mode: DragMode): Set<string> {
  const out = new Set(selected);
  for (const k of keys) {
    if (mode === "add") out.add(k);
    else out.delete(k);
  }
  return out;
}

/** Velocità di scorrimento (px per frame, col segno) di un puntatore vicino ai bordi; 0 lontano da entrambi. */
export function edgeSpeed(y: number, topEdge: number, bottomEdge: number, zone = 48, max = 12): number {
  if (bottomEdge <= topEdge) return 0;
  if (y < topEdge + zone) return -max * Math.min(1, (topEdge + zone - y) / zone);
  if (y > bottomEdge - zone) return max * Math.min(1, (y - (bottomEdge - zone)) / zone);
  return 0;
}
