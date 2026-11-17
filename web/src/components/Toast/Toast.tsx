import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useCopy } from "../../lib/useCopy";
import { Icon } from "../Icon/Icon";
import styles from "./Toast.module.css";

interface ToastItem {
  id: number;
  message: string;
}

const ToastContext = createContext<(message: string) => void>(() => undefined);

export const useToast = () => useContext(ToastContext);

const LIFETIME_MS = 4500;

export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useCopy();
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setItems((cur) => cur.filter((i) => i.id !== id));
  }, []);

  const show = useCallback(
    (message: string) => {
      const id = nextId.current++;
      setItems((cur) => [...cur, { id, message }]);
      timers.current.set(id, window.setTimeout(() => dismiss(id), LIFETIME_MS));
    },
    [dismiss],
  );

  useEffect(() => {
    const live = timers.current;
    return () => live.forEach((h) => window.clearTimeout(h));
  }, []);

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className={styles.region} role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={styles.toast}>
            <span className={styles.message}>{item.message}</span>
            <button type="button" className={styles.close} onClick={() => dismiss(item.id)} aria-label={t("ui.dismiss")}>
              <span className={styles.glyph}><Icon name="close" /></span>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
