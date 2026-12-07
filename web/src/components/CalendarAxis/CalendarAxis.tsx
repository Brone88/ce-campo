import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import grid from "../CalendarGrid/CalendarGrid.module.css";
import { CalendarLegend, type CellState, type MoveBy } from "../CalendarGrid/CalendarGrid";
import { Icon } from "../Icon/Icon";
import styles from "./CalendarAxis.module.css";

/** Chiave di uno slot: giorno e orari locali di inizio E fine (`2026-11-12|18:00-19:30`). Un cambio di durata è un altro slot. */
export const slotKey = (date: string, start: string, end: string) => `${date}|${start}-${end}`;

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

export interface AxisColumn {
  id: string;
  label: string;
  /** Nome esteso, per l'etichetta accessibile. */
  name: string;
}

/** Un blocco del giorno: uno slot, oppure una serie di slot contigui di una stessa chiusura o di uno stesso blocco di spostamento (una «run»). */
export interface AxisBlock {
  /** Chiave con cui si seleziona: la prima fascia non ritaglio. Per un ritaglio, la sua. */
  key: string;
  day: string;
  /** Inizio e fine in minuti dalla mezzanotte locale. */
  start: number;
  end: number;
  state: CellState;
  remnant?: boolean;
  /** Intervallo vero dell'evento, se diverso dal blocco: barra a sinistra e orari scritti. */
  real?: { start: number; end: number };
  /** Codice della prenotazione. */
  code?: string;
  moveBy?: MoveBy;
}

interface CalendarAxisProps {
  columns: AxisColumn[];
  blocks: AxisBlock[];
  /** Estensione della giornata in minuti dalla mezzanotte (apertura / chiusura, allargate agli slot che escono). */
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

const sizeOf = (len: number) => (len < 30 ? "xs" : len < 60 ? "s" : len < 90 ? "m" : "l");

/**
 * Calendario del gestore su un asse del tempo proporzionale (#117): sette colonne-giorno, i blocchi sono posati per minuto di inizio e durata.
 * Tastiera: su/giù dentro il giorno (da su dal primo blocco all'intestazione), destra/sinistra al giorno accanto nello stesso orario, Home/End ai giorni estremi.
 */
export function CalendarAxis({ columns, blocks, extent, selected, onSelectionChange, selectedColumns, onColumnToggle, disabledColumns, excludedKeys, endedKeys, onColumnCellToggle }: CalendarAxisProps) {
  const t = useCopy();
  const lo = extent.from;
  const span = Math.max(0, extent.to - extent.from);
  const lead = (60 - (lo % 60)) % 60;
  const hours: number[] = [];
  for (let m = lo + lead; m <= extent.to; m += 60) hours.push(m);

  const byDay = new Map(columns.map((c) => [c.id, blocks.filter((b) => b.day === c.id).sort((a, b) => a.start - b.start)]));
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const firstKey = headKey(columns[0]?.id ?? "");
  const [focusKey, setFocusKey] = useState(firstKey);
  const known = columns.some((c) => headKey(c.id) === focusKey || byDay.get(c.id)?.some((b) => b.key === focusKey));
  const tabKey = known ? focusKey : firstKey;

  const focus = (key: string) => {
    setFocusKey(key);
    refs.current.get(key)?.focus();
  };
  /** Il blocco di un altro giorno che contiene l'inizio di `from`, altrimenti quello con l'inizio più vicino. */
  const across = (from: AxisBlock | null, col: number, dir: 1 | -1) => {
    for (let c = col + dir; c >= 0 && c < columns.length; c += dir) {
      const list = byDay.get(columns[c]!.id) ?? [];
      if (list.length === 0) continue;
      if (!from) return list[0]!;
      return list.find((b) => b.start <= from.start && from.start < b.end) ?? [...list].sort((a, b) => Math.abs(a.start - from.start) - Math.abs(b.start - from.start))[0]!;
    }
    return null;
  };

  const onBlockKey = (e: KeyboardEvent<HTMLElement>, col: number, i: number) => {
    const list = byDay.get(columns[col]!.id) ?? [];
    const cur = list[i]!;
    switch (e.key) {
      case "ArrowDown": if (list[i + 1]) focus(list[i + 1]!.key); break;
      case "ArrowUp": focus(i === 0 ? headKey(columns[col]!.id) : list[i - 1]!.key); break;
      case "ArrowRight": { const b = across(cur, col, 1); if (b) focus(b.key); break; }
      case "ArrowLeft": { const b = across(cur, col, -1); if (b) focus(b.key); break; }
      case "Home": { const b = across(cur, -1, 1); if (b) focus(b.key); break; }
      case "End": { const b = across(cur, columns.length, -1); if (b) focus(b.key); break; }
      default: return;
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

  const toggle = (b: AxisBlock) => {
    if (b.remnant) return;
    // dentro un giorno selezionato un tocco include o esclude la fascia
    if (selectedColumns.has(b.day)) {
      if (!endedKeys.has(b.key)) onColumnCellToggle(b.key);
      return;
    }
    const next = new Set(selected);
    if (next.has(b.key)) next.delete(b.key);
    else next.add(b.key);
    onSelectionChange(next);
  };

  return (
    <div className={styles.root}>
      <CalendarLegend remnant />
      <div className={grid.scroll}>
        <div className={styles.axis} style={{ "--cols": columns.length, "--span": span, "--lead": lead } as CSSProperties}>
          <div className={styles.head}>
            <span className={styles.corner}>{t("calendar.hours")}</span>
            {columns.map((col, c) => {
              const list = byDay.get(col.id) ?? [];
              const partial = selectedColumns.has(col.id) && list.some((b) => excludedKeys.has(b.key));
              return (
                <span key={col.id} className={styles.colHead}>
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
          <div className={styles.body}>
            <ol className={styles.hours} aria-hidden="true">
              {hours.map((m) => (
                <li key={m} className={styles.hour} style={{ "--at": m - lo } as CSSProperties}>
                  {hhmm(m)}
                </li>
              ))}
            </ol>
            {columns.map((col, c) => (
              <div key={col.id} className={styles.day} role="group" aria-label={col.name}>
                {(byDay.get(col.id) ?? []).map((b, i) => {
                  const len = b.end - b.start;
                  const daySel = selectedColumns.has(col.id);
                  const excluded = !b.remnant && daySel && excludedKeys.has(b.key) && !endedKeys.has(b.key);
                  const included = daySel && !excluded;
                  const isSelected = b.remnant ? daySel : selected.has(b.key) || included;
                  const showCheck = !b.remnant && len >= 60 && CHECKABLE.has(b.state) && isSelected;
                  const legend = t(STATE_KEY[b.state]);
                  const [stateGlyph = "", ...rest] = legend.split(" ");
                  // prenotata con uno spostamento in sospeso: «⇄» al posto di «●»
                  const glyph = b.moveBy ? (t(STATE_KEY.move).split(" ")[0] ?? stateGlyph) : stateGlyph;
                  const range = b.real ?? b;
                  const times = `${hhmm(range.start)}–${hhmm(range.end)}`;
                  const what = b.remnant ? t("calendar.remnant.label", { n: len }) : `${rest.join(" ")}${b.moveBy ? ` · ${t(MOVE_BADGE_KEY[b.moveBy])}` : ""}`;
                  const interactive = !b.remnant && (daySel ? !endedKeys.has(b.key) : true);
                  return (
                    <button
                      key={b.key}
                      type="button"
                      ref={(el) => {
                        if (el) refs.current.set(b.key, el);
                        else refs.current.delete(b.key);
                      }}
                      className={cx(styles.block, b.remnant ? grid.remnant : grid[b.state], isSelected && grid.selected, endedKeys.has(b.key) && styles.ended)}
                      style={{ "--at": b.start - lo, "--len": len, ...(b.real && !b.remnant ? { "--rail-at": b.real.start - b.start, "--rail-len": b.real.end - b.real.start } : {}) } as CSSProperties}
                      data-size={sizeOf(len)}
                      tabIndex={b.key === tabKey ? 0 : -1}
                      aria-pressed={isSelected}
                      aria-disabled={!interactive}
                      aria-label={`${col.label} ${times} ${what}`}
                      onFocus={() => setFocusKey(b.key)}
                      onClick={() => toggle(b)}
                      onKeyDown={(e) => onBlockKey(e, c, i)}
                    >
                      <span className={styles.blockBody}>
                        {b.remnant ? (
                          <span className={styles.duration}>{t("calendar.remnant.duration", { n: len })}</span>
                        ) : (
                          <>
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
                          </>
                        )}
                      </span>
                      {b.real && !b.remnant && <span className={styles.rail} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
