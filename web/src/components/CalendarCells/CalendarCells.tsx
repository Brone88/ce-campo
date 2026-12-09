import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import grid from "../CalendarGrid/CalendarGrid.module.css";
import { CalendarLegend, type CellState, type MoveBy } from "../CalendarGrid/CalendarGrid";
import { Icon } from "../Icon/Icon";
import styles from "./CalendarCells.module.css";
import { useDragSelect } from "./useDragSelect";

/** Chiave di una cella da mezz'ora: giorno e ora locale di inizio (`2026-11-12|18:00`). La fine è implicita. */
export const slotKey = (date: string, start: string) => `${date}|${start}`;

const STATE_KEY: Record<CellState, CopyKey> = {
  unknown: "calendar.legend.unknown",
  open: "calendar.legend.open",
  service: "calendar.legend.service",
  external: "calendar.legend.external",
  move: "calendar.legend.move",
  closed: "calendar.legend.closed",
  conflict: "calendar.legend.conflict",
};
const MOVE_BADGE_KEY: Record<MoveBy, CopyKey> = {
  player: "gestore.move.badge.player",
  gestore: "gestore.move.badge.gestore",
};

/** Stati che mostrano il segno di selezione: gli altri tengono il proprio simbolo sotto l'anello. */
const CHECKABLE = new Set<CellState>(["unknown", "open"]);

const headKey = (id: string) => `head:${id}`;
export const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

export interface CellColumn {
  id: string;
  label: string;
  /** Nome esteso, per l'etichetta accessibile. */
  name: string;
}

/** Un blocco del giorno: una cella da mezz'ora, oppure le celle contigue di uno stesso evento (prenotazione, occupazione, chiusura, spostamento). */
export interface CellBlock {
  /** Chiave con cui si seleziona: la prima cella non finita del blocco. */
  key: string;
  day: string;
  /** Riga di partenza (da 1) e numero di righe da mezz'ora. */
  row: number;
  rows: number;
  state: CellState;
  /** Codice della prenotazione. */
  code?: string;
  moveBy?: MoveBy;
  /** Orari veri da scrivere, in minuti dalla mezzanotte locale: quelli dell'evento, che può non essere allineato alle celle. */
  times: { start: number; end: number };
}

interface CalendarCellsProps {
  columns: CellColumn[];
  blocks: CellBlock[];
  /** Estensione della giornata in minuti dalla mezzanotte, multipli di 30 (apertura / chiusura, allargate alle celle che escono). */
  extent: { from: number; to: number };
  selected: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  selectedColumns: ReadonlySet<string>;
  onColumnToggle: (id: string) => void;
  disabledColumns: ReadonlySet<string>;
  excludedKeys: ReadonlySet<string>;
  endedKeys: ReadonlySet<string>;
  onColumnCellToggle: (key: string) => void;
}

/** Etichette delle ore: una ogni ora piena (due righe); una mezz'ora in testa o in coda ha la sua. */
function hourLabels(from: number, to: number) {
  const out: Array<{ at: number; row: number; span: number }> = [];
  let m = from;
  while (m < to) {
    const span = m % 60 === 0 && m + 60 <= to ? 2 : 1;
    out.push({ at: m, row: (m - from) / 30 + 1, span });
    m += span * 30;
  }
  return out;
}

/**
 * Calendario del gestore a celle da mezz'ora (#123): sette colonne-giorno, ogni mezz'ora è un riquadro, una linea piena a ogni ora.
 * Un evento è un blocco unico sulle celle che tocca. Tastiera: su/giù tra i blocchi del giorno (da su dal primo all'intestazione),
 * destra/sinistra al giorno accanto sulla stessa riga, Home/End ai giorni estremi; con Maiusc le frecce aggiungono alla selezione
 * la cella di partenza e quella di arrivo. Trascinando (#124) si seleziona un rettangolo di giorni × mezz'ore.
 */
export function CalendarCells({ columns, blocks, extent, selected, onSelectionChange, selectedColumns, onColumnToggle, disabledColumns, excludedKeys, endedKeys, onColumnCellToggle }: CalendarCellsProps) {
  const t = useCopy();
  const rowCount = Math.max(0, Math.round((extent.to - extent.from) / 30));
  const lead = extent.from % 60 === 30 ? 1 : 0;

  const byDay = new Map(columns.map((c) => [c.id, blocks.filter((b) => b.day === c.id).sort((a, b) => a.row - b.row)]));
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const firstKey = headKey(columns[0]?.id ?? "");
  const [focusKey, setFocusKey] = useState(firstKey);
  const known = columns.some((c) => headKey(c.id) === focusKey || byDay.get(c.id)?.some((b) => b.key === focusKey));
  const tabKey = known ? focusKey : firstKey;

  const focus = (key: string) => {
    setFocusKey(key);
    refs.current.get(key)?.focus();
  };
  /** Il blocco di un altro giorno che contiene la riga di partenza di `from`, altrimenti quello con la riga più vicina. */
  const across = (from: CellBlock | null, col: number, dir: 1 | -1) => {
    for (let c = col + dir; c >= 0 && c < columns.length; c += dir) {
      const list = byDay.get(columns[c]!.id) ?? [];
      if (list.length === 0) continue;
      if (!from) return list[0]!;
      return list.find((b) => b.row <= from.row && from.row < b.row + b.rows) ?? [...list].sort((a, b) => Math.abs(a.row - from.row) - Math.abs(b.row - from.row))[0]!;
    }
    return null;
  };

  /** Una cella che il gesto o Maiusc+frecce possono scegliere: fuori dai giorni interi e non finita. */
  const pickable = (b: CellBlock) => !selectedColumns.has(b.day) && !endedKeys.has(b.key);

  const onBlockKey = (e: KeyboardEvent<HTMLElement>, col: number, i: number) => {
    const list = byDay.get(columns[col]!.id) ?? [];
    const cur = list[i]!;
    let to: CellBlock | null = null;
    switch (e.key) {
      case "ArrowDown": to = list[i + 1] ?? null; if (to) focus(to.key); break;
      case "ArrowUp": to = list[i - 1] ?? null; focus(i === 0 ? headKey(columns[col]!.id) : to!.key); break;
      case "ArrowRight": { to = across(cur, col, 1); if (to) focus(to.key); break; }
      case "ArrowLeft": { to = across(cur, col, -1); if (to) focus(to.key); break; }
      case "Home": { const b = across(cur, -1, 1); if (b) focus(b.key); break; }
      case "End": { const b = across(cur, columns.length, -1); if (b) focus(b.key); break; }
      default: return;
    }
    // Maiusc+freccia: la cella di partenza e quella di arrivo si aggiungono alla selezione
    if (e.shiftKey && e.key.startsWith("Arrow")) {
      const next = new Set(selected);
      for (const b of [cur, to]) if (b && pickable(b)) next.add(b.key);
      if (next.size !== selected.size) onSelectionChange(next);
    }
    e.preventDefault();
  };
  const onHeadKey = (e: KeyboardEvent<HTMLElement>, col: number) => {
    switch (e.key) {
      case "ArrowRight": if (columns[col + 1]) focus(headKey(columns[col + 1]!.id)); break;
      case "ArrowLeft": if (columns[col - 1]) focus(headKey(columns[col - 1]!.id)); break;
      case "ArrowDown": { const b = byDay.get(columns[col]!.id)?.[0]; if (b) focus(b.key); break; }
      case "Home": focus(headKey(columns[0]!.id)); break;
      case "End": focus(headKey(columns[columns.length - 1]!.id)); break;
      default: return;
    }
    e.preventDefault();
  };

  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { view, bodyProps } = useDragSelect({ bodyRef, headRef, columns, byDay, rows: rowCount, selected, selectedColumns, endedKeys, onCommit: onSelectionChange });

  const toggle = (b: CellBlock) => {
    // dentro un giorno selezionato un tocco include o esclude la cella (o l'evento)
    if (selectedColumns.has(b.day)) {
      if (!endedKeys.has(b.key)) onColumnCellToggle(b.key);
      return;
    }
    // una cella finita da sola non si sceglie; un evento finito sì (solo «Visualizza»)
    if (b.state === "unknown" || b.state === "open") {
      if (endedKeys.has(b.key)) return;
    }
    const next = new Set(selected);
    if (next.has(b.key)) next.delete(b.key);
    else next.add(b.key);
    onSelectionChange(next);
  };

  return (
    <div className={styles.root}>
      <CalendarLegend />
      <div className={styles.grid} data-dragging={view ? "" : undefined} style={{ "--cols": columns.length, "--rows": rowCount, "--lead": lead } as CSSProperties}>
        <div className={styles.head} ref={headRef}>
          <span className={styles.corner}>{t("calendar.hours")}</span>
          {columns.map((col, c) => {
            const list = byDay.get(col.id) ?? [];
            const partial = selectedColumns.has(col.id) && list.some((b) => excludedKeys.has(b.key));
            return (
              <span key={col.id} className={styles.colHead} data-in-range={view?.range.cols.has(col.id) || undefined}>
                <button
                  type="button"
                  ref={(el) => {
                    if (el) refs.current.set(headKey(col.id), el);
                    else refs.current.delete(headKey(col.id));
                  }}
                  className={grid.colHeadBtn}
                  tabIndex={headKey(col.id) === tabKey ? 0 : -1}
                  aria-pressed={partial ? "mixed" : selectedColumns.has(col.id)}
                  aria-disabled={disabledColumns.has(col.id)}
                  aria-label={t("calendar.dayToggle", { day: col.name })}
                  onFocus={() => setFocusKey(headKey(col.id))}
                  onClick={() => {
                    if (!disabledColumns.has(col.id)) onColumnToggle(col.id);
                  }}
                  onKeyDown={(e) => onHeadKey(e, c)}
                >
                  <span className={grid.colHeadLabel}>{col.label}</span>
                </button>
              </span>
            );
          })}
        </div>
        <div className={styles.body} ref={bodyRef} {...bodyProps}>
          <ol className={styles.hours} aria-hidden="true">
            {hourLabels(extent.from, extent.to).map((h) => (
              <li key={h.at} className={styles.hour} style={{ gridRow: `${h.row} / span ${h.span}` }} data-in-range={(view && h.row <= view.range.rowTo && h.row + h.span - 1 >= view.range.rowFrom) || undefined}>
                {hhmm(h.at)}
              </li>
            ))}
          </ol>
          {columns.map((col, c) => (
            <div key={col.id} data-day={col.id} className={styles.day} role="group" aria-label={col.name}>
              {(byDay.get(col.id) ?? []).map((b, i) => {
                const daySel = selectedColumns.has(col.id);
                const ended = endedKeys.has(b.key);
                const excluded = daySel && excludedKeys.has(b.key) && !ended;
                const previewed = view?.preview.keys.has(b.key) ?? false;
                // durante il trascinamento si mostra l'anteprima; la selezione vera cambia solo al rilascio
                const isSelected = previewed ? view!.preview.mode === "add" : selected.has(b.key) || (daySel && !excluded);
                const showCheck = b.rows === 1 && CHECKABLE.has(b.state) && isSelected;
                const legend = t(STATE_KEY[b.state]);
                const [stateGlyph = "", ...rest] = legend.split(" ");
                // prenotata con uno spostamento in sospeso: «⇄» al posto di «●»; da verificare: «…» al centro, come nella legenda
                const glyph = b.moveBy ? (t(STATE_KEY.move).split(" ")[0] ?? stateGlyph) : stateGlyph;
                const times = `${hhmm(b.times.start)}–${hhmm(b.times.end)}`;
                const what = `${rest.join(" ")}${b.moveBy ? ` · ${t(MOVE_BADGE_KEY[b.moveBy])}` : ""}`;
                // una cella libera già finita non si tocca; un evento finito resta selezionabile (solo «Visualizza»)
                const interactive = daySel ? !ended : !(ended && CHECKABLE.has(b.state));
                return (
                  <button
                    key={b.key}
                    data-key={b.key}
                    type="button"
                    ref={(el) => {
                      if (el) refs.current.set(b.key, el);
                      else refs.current.delete(b.key);
                    }}
                    className={cx(styles.cell, grid[b.state], isSelected && grid.selected, ended && styles.ended)}
                    style={{ gridRow: `${b.row} / span ${b.rows}` }}
                    data-rows={Math.min(b.rows, 3)}
                    data-half-start={(b.row - 1 + lead) % 2 === 1 || undefined}
                    data-half-end={(b.row - 1 + b.rows + lead) % 2 === 1 || undefined}
                    tabIndex={b.key === tabKey ? 0 : -1}
                    aria-pressed={isSelected}
                    aria-disabled={!interactive}
                    aria-label={`${col.label} ${times} ${what}`}
                    onFocus={() => setFocusKey(b.key)}
                    onClick={() => toggle(b)}
                    onKeyDown={(e) => onBlockKey(e, c, i)}
                  >
                    <span className={styles.cellBody}>
                      <span className={styles.glyph}>
                        {showCheck ? (
                          <span className={styles.selectedIcon}>
                            <Icon name="selected" />
                          </span>
                        ) : (
                          glyph
                        )}
                      </span>
                      <span className={styles.time}>{times}</span>
                      {b.code && <span className={styles.code}>{b.code}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
