import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import type { CalendarResponse } from "@cecampo/shared";
import type { CopyKey } from "../../copy/it";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon/Icon";
import { InfoTip } from "../InfoTip/InfoTip";
import { useCopy } from "../../lib/useCopy";
import styles from "./CalendarGrid.module.css";

/** I 7 stati della legenda (UC18 / UC36). */
export const CELL_STATES = ["unknown", "open", "service", "external", "move", "closed", "conflict"] as const;
export type CellState = (typeof CELL_STATES)[number];

const LEGEND_KEY: Record<CellState, CopyKey> = {
  unknown: "calendar.legend.unknown",
  open: "calendar.legend.open",
  service: "calendar.legend.service",
  external: "calendar.legend.external",
  move: "calendar.legend.move",
  closed: "calendar.legend.closed",
  conflict: "calendar.legend.conflict",
};

/** Stati che si selezionano di per sé. */
const SELECTABLE = new Set<CellState>(["unknown", "open", "service", "external", "move", "closed", "conflict"]);

/** Stato di visualizzazione di uno slot di GET /api/gestore/calendar. */
export const SLOT_CELL_STATE: Record<CalendarResponse["slots"][number]["state"], CellState> = {
  UNKNOWN: "unknown",
  CHECKING: "unknown",
  VERIFIED_FREE: "open",
  // un vecchio server può ancora mandarlo: per il gestore è Aperto
  DELEGATED_FREE: "open",
  BOOKED: "service",
  EXTERNAL_BUSY: "external",
  CLOSED: "closed",
  CONFLICT_REPORTED: "conflict",
};

/** Stato di una cella: un blocco di spostamento (EXTERNAL_BUSY con `moveHold`) ha il suo stato; lo stato salvato dello slot non cambia. */
export const slotCellState = (slot: Pick<CalendarResponse["slots"][number], "state" | "moveHold">): CellState => (slot.moveHold && slot.state === "EXTERNAL_BUSY" ? "move" : SLOT_CELL_STATE[slot.state]);

/** Chi ha chiesto lo spostamento in sospeso di una prenotazione: dà il testo accessibile della cella. */
export type MoveBy = "player" | "gestore";
const MOVE_BADGE_KEY: Record<MoveBy, CopyKey> = {
  player: "gestore.move.badge.player",
  gestore: "gestore.move.badge.gestore",
};

/** Stati che mostrano il segno di selezione: gli altri tengono il proprio riempimento e il proprio simbolo sotto l'anello. */
const CHECKABLE = new Set<CellState>(["unknown", "open"]);

export const cellKey = (columnId: string, rowId: string) => `${columnId}|${rowId}`;
/** Chiave dell'intestazione di colonna nel focus: riga −1 della griglia. */
const headKey = (columnId: string) => `head:${columnId}`;

/** Con `remnant` la legenda ha l'ottavo riquadro, «Ritaglio» (griglia ancorata del Calendario del gestore, #117). */
export function CalendarLegend({ remnant = false }: { remnant?: boolean }) {
  const t = useCopy();
  return (
    <ul className={styles.legend}>
      {CELL_STATES.map((s) => (
        <li key={s} className={cx(styles.legendItem, styles[s])}>
          {t(LEGEND_KEY[s])}
        </li>
      ))}
      {remnant && (
        <li className={cx(styles.legendItem, styles.remnant, styles.legendTip)}>
          {t("calendar.legend.remnant")}
          <InfoTip title={t("calendar.legend.remnant")}>{t("calendar.remnant.tip")}</InfoTip>
        </li>
      )}
    </ul>
  );
}

interface Axis {
  id: string;
  label: string;
  /** Nome esteso, per l'etichetta accessibile del pulsante di colonna (di default `label`). */
  name?: string;
}

interface CalendarGridProps {
  /** Colonne: i giorni. */
  columns: Axis[];
  rows: Axis[];
  states: Record<string, CellState>;
  selected?: ReadonlySet<string>;
  onSelectionChange?: (next: Set<string>) => void;
  /** Solo lettura: celle non interattive (né focus né click), la legenda resta. */
  readOnly?: boolean;
  label?: string;
  showLegend?: boolean;
  /** Colonne selezionate per intero (es. giorni interi): ogni cella porta l'anello di selezione. */
  selectedColumns?: ReadonlySet<string>;
  /** Con questa funzione l'intestazione di colonna diventa un pulsante (solo se non readOnly). */
  onColumnToggle?: (id: string) => void;
  /** Colonne il cui pulsante non si può usare (es. giorni passati). */
  disabledColumns?: ReadonlySet<string>;
  /** Celle di una colonna selezionata che ne restano fuori (giorno parziale): niente anello, aspetto normale. */
  excludedKeys?: ReadonlySet<string>;
  /** Celle già finite: dentro una colonna selezionata non si toccano e tengono l'anello. */
  endedKeys?: ReadonlySet<string>;
  /** Dentro una colonna selezionata un tocco su una cella la toglie dal giorno o la rimette (al posto del dettaglio). */
  onColumnCellToggle?: (key: string) => void;
  /** Celle prenotate con uno spostamento in sospeso: tengono il riempimento ma mostrano «⇄», e dicono chi l'ha chiesto. */
  moveKeys?: ReadonlyMap<string, MoveBy>;
}

const NO_SELECTION: ReadonlySet<string> = new Set();
const NO_MOVES: ReadonlyMap<string, MoveBy> = new Map();

/**
 * Griglia di selezione multipla (UC36). Tastiera: frecce per spostare il focus,
 * Spazio / Invio per selezionare, Home / End per i bordi della riga. Un solo tab stop.
 */
export function CalendarGrid({ columns, rows, states, selected = NO_SELECTION, onSelectionChange, readOnly = false, label, showLegend = true, selectedColumns = NO_SELECTION, onColumnToggle, disabledColumns = NO_SELECTION, excludedKeys = NO_SELECTION, endedKeys = NO_SELECTION, onColumnCellToggle, moveKeys = NO_MOVES }: CalendarGridProps) {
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
    if (!SELECTABLE.has(state)) return;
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
                    <span className={styles.colHeadLabel}>{col.label}</span>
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
                // solo da verificare e aperti mostrano la spunta; gli altri tengono il proprio simbolo sotto l'anello
                const showCheck = CHECKABLE.has(state) && (selected.has(key) || included);
                const legend = t(LEGEND_KEY[state]);
                const [stateGlyph = "", ...rest] = legend.split(" ");
                const moveBy = moveKeys.get(key);
                // prenotata con uno spostamento in sospeso: «⇄» al posto di «●»
                const glyph = moveBy ? (t(LEGEND_KEY.move).split(" ")[0] ?? stateGlyph) : stateGlyph;
                const name = `${col.label} ${row.label} ${rest.join(" ")}${moveBy ? ` · ${t(MOVE_BADGE_KEY[moveBy])}` : ""}`;
                if (readOnly) {
                  return (
                    <div key={key} className={styles.cellWrap} role="gridcell" aria-label={name}>
                      <span className={cx(styles.cell, styles[state])}>{glyph}</span>
                    </div>
                  );
                }
                const interactive = dayMode ? !endedKeys.has(key) : !daySelected && SELECTABLE.has(state);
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
