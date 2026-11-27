import { useEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { NoticeList, type Notice } from "../NoticeList/NoticeList";
import { StructureCard, type StructureVisual } from "./StructureCard";
import styles from "./StructureList.module.css";

export interface StructureListItem {
  id: string;
  title: string;
  /** «N campi · prezzo»; le Preferenze passano qui il sottotitolo intero e nessuna etichetta. */
  meta?: string;
  visual?: StructureVisual;
  checked: boolean;
  /** Non si sposta né si toglie (solo il vecchio selettore di chat). */
  locked?: boolean;
  /** Avvisi attivi della struttura (e dei suoi campi): sotto la riga, spenti con lei. */
  notices?: Notice[];
  /** Struttura non scegliibile in questo orario («Chiuso», «Non disponibile»): è il sottotitolo intero, al posto di etichetta e meta. */
  status?: string;
}

interface StructureListProps {
  /** Lista controllata, nell'ordine in cui si mostra. */
  items: StructureListItem[];
  onChange?: (items: StructureListItem[]) => void;
  /** Sottotitolo vivo: la prima spuntata è «first», le altre spuntate «other», le non spuntate «excluded». */
  labels?: { first: string; other: string; excluded: string };
  /** `checked`: contano solo le spuntate (le altre non hanno numero); `all`: ogni riga ha il numero della sua posizione. */
  numbering?: "checked" | "all";
  /** Nessun controllo. */
  readOnly?: boolean;
  /** Controlli visibili ma spenti (richiesta in corso, messaggio passato). */
  disabled?: boolean;
}

type Dir = "up" | "down";

/** Elenco di strutture con frecce ↑ ↓, drag-and-drop e casella: ordine e inclusione si decidono qui (ricerca e preferenze). */
export function StructureList({ items, onChange, labels, numbering = "checked", readOnly, disabled }: StructureListProps) {
  const t = useCopy();
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const refs = useRef(new Map<string, HTMLButtonElement | null>());
  const pendingFocus = useRef<{ id: string; dir: Dir } | null>(null);
  const editable = !readOnly && !!onChange;

  // dopo uno spostamento il focus resta sulla stessa freccia della riga spostata; se ora è spenta, passa all'altra
  useEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    pendingFocus.current = null;
    const same = refs.current.get(`${p.id}:${p.dir}`);
    const other = refs.current.get(`${p.id}:${p.dir === "up" ? "down" : "up"}`);
    (same && !same.disabled ? same : other)?.focus();
  }, [items]);

  const move = (from: number, to: number, dir?: Dir) => {
    const a = items[from];
    const b = items[to];
    if (!onChange || !a || !b || from === to || a.locked || b.locked) return;
    const next = [...items];
    next.splice(from, 1);
    next.splice(to, 0, a);
    if (dir) pendingFocus.current = { id: a.id, dir };
    setAnnounce(t("structures.moved", { name: a.title, n: to + 1, total: items.length }));
    onChange(next);
  };
  const toggle = (i: number) => {
    const it = items[i];
    if (!onChange || !it || it.locked) return;
    onChange(items.map((x, k) => (k === i ? { ...x, checked: !x.checked } : x)));
  };

  let checkedSoFar = 0;
  return (
    <>
      <ol className={styles.list}>
        {items.map((it, i) => {
          if (it.checked) checkedSoFar += 1;
          const number = numbering === "all" ? i + 1 : it.checked ? checkedSoFar : undefined;
          const tag = labels ? (it.checked ? (checkedSoFar === 1 ? labels.first : labels.other) : labels.excluded) : undefined;
          const canDrag = editable && !disabled && !it.locked;
          return (
            <li
              key={it.id}
              draggable={canDrag}
              className={cx(canDrag && styles.draggable, dragging === i && styles.dragging, canDrag && dragging !== null && over === i && dragging !== i && styles.dropTarget)}
              onDragStart={canDrag ? () => setDragging(i) : undefined}
              onDragOver={canDrag ? (e) => { e.preventDefault(); setOver(i); } : undefined}
              onDrop={canDrag ? () => {
                if (dragging !== null) move(dragging, i);
                setDragging(null);
                setOver(null);
              } : undefined}
              onDragEnd={canDrag ? () => { setDragging(null); setOver(null); } : undefined}
            >
              <StructureCard
                title={it.title}
                subtitle={it.status ?? ([tag, it.meta].filter(Boolean).join(" · ") || undefined)}
                visual={it.visual}
                checked={it.checked}
                number={number}
                controls={
                  editable
                    ? {
                        canUp: i > 0 && !it.locked && !items[i - 1]?.locked,
                        canDown: i < items.length - 1 && !it.locked && !items[i + 1]?.locked,
                        onUp: () => move(i, i - 1, "up"),
                        onDown: () => move(i, i + 1, "down"),
                        onToggle: () => toggle(i),
                        disabled,
                        checkLocked: it.locked,
                        upRef: (el) => void refs.current.set(`${it.id}:up`, el),
                        downRef: (el) => void refs.current.set(`${it.id}:down`, el),
                      }
                    : undefined
                }
              />
              {it.notices && it.notices.length > 0 && (
                <div className={cx(styles.notices, !it.checked && styles.noticesOff)}>
                  <NoticeList notices={it.notices} max={2} clamp />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {editable && (
        <span className={styles.srOnly} role="status">
          {announce}
        </span>
      )}
    </>
  );
}
