import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import type { CalendarResponse } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon/Icon";
import { useCopy } from "../../lib/useCopy";
import styles from "./CalendarGrid.module.css";

/** I 7 stati della legenda (UC18 / UC36). */
export const CELL_STATES = ["unknown", "verified", "delegated", "service", "external", "closed", "conflict"] as const;
export type CellState = (typeof CELL_STATES)[number];

const LEGEND_KEY: Record<CellState, CopyKey> = {
  unknown: "calendar.legend.unknown",
  verified: "calendar.legend.verified",
  delegated: "calendar.legend.delegated",
  service: "calendar.legend.service",
  external: "calendar.legend.external",
  closed: "calendar.legend.closed",
  conflict: "calendar.legend.conflict",
};

/** Solo questi stati possono essere affidati: gli altri sono esclusi dalla selezione. */
const SELECTABLE = new Set<CellState>(["unknown", "verified", "service"]);

/** Stato di visualizzazione di uno slot di GET /api/gestore/calendar. */
export const SLOT_CELL_STATE: Record<CalendarResponse["slots"][number]["state"], CellState> = {
  UNKNOWN: "unknown",
  CHECKING: "unknown",
  VERIFIED_FREE: "verified",
  DELEGATED_FREE: "delegated",
  BOOKED: "service",
  EXTERNAL_BUSY: "external",
  CLOSED: "closed",
  CONFLICT_REPORTED: "conflict",
};

/** Stati che aprono il dettaglio (prenotazione o evento) invece di entrare nella selezione. */
const OPENABLE = new Set<CellState>(["service", "external", "closed", "conflict"]);

/** Stati che mostrano il segno di selezione sotto l'anello: gli altri tengono il proprio riempimento e il proprio simbolo. */
const CHECKABLE = new Set<CellState>(["unknown", "verified"]);

export const cellKey = (columnId: string, rowId: string) => `${columnId}|${rowId}`;
/** Chiave dell'intestazione di colonna nel focus: riga −1 della griglia. */
const headKey = (columnId: string) => `head:${columnId}`;

export function CalendarLegend() {
  const t = useCopy();
  return (
    <ul className={styles.legend}>
      {CELL_STATES.map((s) => (
        <li key={s} className={cx(styles.legendItem, styles[s])}>
          {t(LEGEND_KEY[s])}
        </li>
      ))}
    </ul>
  );
}

interface Axis {
  id: string;
  label: string;
  /** Nome esteso, per l'etichetta accessibile del pulsante di colonna (di default `label`). */
  name?: string;
  /** Testo visibile del pulsante di colonna (di default `label`): `label` resta il nome nelle etichette delle celle. */
  headLabel?: string;
}

interface CalendarGridProps {
  /** Colonne: campi nella vista giorno, giorni nella vista settimana. */
  columns: Axis[];
  rows: Axis[];
  states: Record<string, CellState>;
  selected?: ReadonlySet<string>;
  onSelectionChange?: (next: Set<string>) => void;
  /** Solo lettura: celle non interattive (né focus né click), la legenda resta. */
  readOnly?: boolean;
  /** Prenotazione, evento esterno o conflitto: invece di selezionare, apre il dettaglio (solo se non readOnly). */
  onOpen?: (key: string, state: CellState) => void;
  label?: string;
  showLegend?: boolean;
  /** Colonne selezionate per intero (es. giorni interi): ogni cella porta l'anello di selezione. */
  selectedColumns?: ReadonlySet<string>;
  /** Con questa funzione l'intestazione di colonna diventa un pulsante (solo se non readOnly). */
  onColumnToggle?: (id: string) => void;
  /** Colonne il cui pulsante non si può usare (es. giorni passati). */
  disabledColumns?: ReadonlySet<string>;
  /** Celle che entrano nella selezione anche se il loro stato apre il dettaglio o non è selezionabile (es. chiuso per tutta la struttura). */
  selectableKeys?: ReadonlySet<string>;
  /** Celle di una colonna selezionata che ne restano fuori (giorno parziale): niente anello, aspetto normale. */
  excludedKeys?: ReadonlySet<string>;
  /** Celle già finite: dentro una colonna selezionata non si toccano e tengono l'anello. */
  endedKeys?: ReadonlySet<string>;
  /** Dentro una colonna selezionata un tocco su una cella la toglie dal giorno o la rimette (al posto del dettaglio). */
  onColumnCellToggle?: (key: string) => void;
}

const NO_SELECTION: ReadonlySet<string> = new Set();

/**
 * Griglia di selezione multipla (UC36). Tastiera: frecce per spostare il focus,
 * Spazio / Invio per selezionare, Home / End per i bordi della riga. Un solo tab stop.
 */
export function CalendarGrid({ columns, rows, states, selected = NO_SELECTION, onSelectionChange, readOnly = false, onOpen, label, showLegend = true, selectedColumns = NO_SELECTION, onColumnToggle, disabledColumns = NO_SELECTION, selectableKeys = NO_SELECTION, excludedKeys = NO_SELECTION, endedKeys = NO_SELECTION, onColumnCellToggle }: CalendarGridProps) {
  const t = useCopy();
  const headers = !!onColumnToggle && !readOnly;
  const [focusKey, setFocusKey] = useState(() => cellKey(columns[0]?.id ?? "", rows[0]?.id ?? ""));
  const refs = useRef(new Map<string, HTMLButtonElement>());
  // le colonne e le righe possono arrivare dopo il primo render (dati dal server): senza una cella valida il tab stop si perderebbe
  const firstKey = cellKey(columns[0]?.id ?? "", rows[0]?.id ?? "");
  const tabKey = columns.some((c) => (headers && headKey(c.id) === focusKey) || rows.some((r) => cellKey(c.id, r.id) === focusKey)) ? focusKey : firstKey;

  // r = −1 è l'intestazione di colonna (se è un pulsante)
  const moveTo = useCallback((c: number, r: number) => {
    const col = columns[Math.max(0, Math.min(columns.length - 1, c))];
    if (!col) return;
    const row = r < 0 ? null : rows[Math.min(rows.length - 1, r)];
    if (!row && !(r < 0 && headers)) return;
    const key = row ? cellKey(col.id, row.id) : headKey(col.id);
    setFocusKey(key);
    refs.current.get(key)?.focus();
  }, [columns, rows, headers]);

  const toggle = (key: string, state: CellState) => {
    // dentro un giorno selezionato un tocco include o esclude la cella, qualunque sia il suo stato
    if (onColumnCellToggle && selectedColumns.has(key.split("|")[0]!)) {
      if (!endedKeys.has(key)) onColumnCellToggle(key);
      return;
    }
    const extra = selectableKeys.has(key);
    if (!extra && onOpen && OPENABLE.has(state)) return onOpen(key, state);
    if (!extra && !SELECTABLE.has(state)) return;
    // un giorno selezionato per intero si toglie dalla sua intestazione, non da una cella
    if (selectedColumns.has(key.split("|")[0]!)) return;
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectionChange?.(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, c: number, r: number) => {
    switch (e.key) {
      case "ArrowRight": moveTo(c + 1, r); break;
      case "ArrowLeft": moveTo(c - 1, r); break;
      case "ArrowDown": moveTo(c, r + 1); break;
      case "ArrowUp": moveTo(c, r - 1); break;
      case "Home": moveTo(0, r); break;
      case "End": moveTo(columns.length - 1, r); break;
      default: return;
    }
    e.preventDefault();
  };

  const onHeaderKeyDown = (e: KeyboardEvent<HTMLElement>, c: number) => {
    switch (e.key) {
      case "ArrowRight": moveTo(c + 1, -1); break;
      case "ArrowLeft": moveTo(c - 1, -1); break;
      case "ArrowDown": moveTo(c, 0); break;
      case "Home": moveTo(0, -1); break;
      case "End": moveTo(columns.length - 1, -1); break;
      default: return; // Spazio e Invio: il clic nativo del pulsante
    }
    e.preventDefault();
  };

  return (
    <div>
      {showLegend && <CalendarLegend />}
      <div className={styles.scroll}>
        <div className={styles.grid} role="grid" aria-label={label ?? t("calendar.label")} aria-multiselectable={readOnly ? undefined : "true"} style={{ "--cols": columns.length } as React.CSSProperties}>
          <div className={styles.row} role="row">
            <span className={styles.corner} role="columnheader">
              {t("calendar.hours")}
            </span>
            {columns.map((col, c) => (
              <span key={col.id} className={styles.colHead} role="columnheader">
                {headers ? (
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) refs.current.set(headKey(col.id), el);
                      else refs.current.delete(headKey(col.id));
                    }}
                    className={styles.colHeadBtn}
                    tabIndex={headKey(col.id) === tabKey ? 0 : -1}
                    aria-pressed={selectedColumns.has(col.id) && rows.some((r) => excludedKeys.has(cellKey(col.id, r.id))) ? "mixed" : selectedColumns.has(col.id)}
                    aria-disabled={disabledColumns.has(col.id)}
                    aria-label={t("calendar.dayToggle", { day: col.name ?? col.label })}
                    onFocus={() => setFocusKey(headKey(col.id))}
                    onClick={() => {
                      if (!disabledColumns.has(col.id)) onColumnToggle?.(col.id);
                    }}
                    onKeyDown={(e) => onHeaderKeyDown(e, c)}
                  >
                    <span className={styles.colHeadLabel}>{col.headLabel ?? col.label}</span>
                  </button>
                ) : (
                  col.label
                )}
              </span>
            ))}
          </div>
          {rows.map((row, r) => (
            <div key={row.id} className={styles.row} role="row">
              <span className={styles.rowHead} role="rowheader">
                {row.label}
              </span>
              {columns.map((col, c) => {
                const key = cellKey(col.id, row.id);
                const state = states[key] ?? "unknown";
                const daySelected = selectedColumns.has(col.id);
                const dayMode = daySelected && !!onColumnCellToggle;
                const excluded = dayMode && excludedKeys.has(key) && !endedKeys.has(key);
                const included = daySelected && !excluded;
                const isSelected = selected.has(key) || included;
                // una cella selezionabile per eccezione (chiusa, affidata) tiene il proprio simbolo sotto l'anello
                const keepsGlyph = selectableKeys.has(key) && !CHECKABLE.has(state);
                const showCheck = !keepsGlyph && (selected.has(key) || (included && CHECKABLE.has(state)));
                const legend = t(LEGEND_KEY[state]);
                const [glyph = "", ...rest] = legend.split(" ");
                const name = `${col.label} ${row.label} ${rest.join(" ")}`;
                if (readOnly) {
                  return (
                    <div key={key} className={styles.cellWrap} role="gridcell" aria-label={name}>
                      <span className={cx(styles.cell, styles[state])}>{glyph}</span>
                    </div>
                  );
                }
                const interactive = dayMode ? !endedKeys.has(key) : (SELECTABLE.has(state) && !(daySelected && !(onOpen && OPENABLE.has(state)))) || (!!onOpen && OPENABLE.has(state)) || (selectableKeys.has(key) && !daySelected);
                return (
                  <div key={key} className={styles.cellWrap} role="gridcell" aria-selected={isSelected}>
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) refs.current.set(key, el);
                        else refs.current.delete(key);
                      }}
                      className={cx(styles.cell, styles[state], isSelected && styles.selected)}
                      tabIndex={key === tabKey ? 0 : -1}
                      aria-pressed={isSelected}
                      aria-disabled={!interactive}
                      aria-label={name}
                      onFocus={() => setFocusKey(key)}
                      onClick={() => toggle(key, state)}
                      onKeyDown={(e) => onKeyDown(e, c, r)}
                    >
                      {showCheck ? (
                        <span className={styles.selectedIcon}>
                          <Icon name="selected" />
                        </span>
                      ) : (
                        glyph
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
