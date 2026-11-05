import type { ReactNode } from "react";
import styles from "./Screen.module.css";

interface ScreenProps {
  header?: ReactNode;
  bottom?: ReactNode;
  children: ReactNode;
}

/** Intestazione fissa, contenuto scorrevole, area inferiore persistente. */
export function Screen({ header, bottom, children }: ScreenProps) {
  return (
    <div className={styles.screen}>
      {header}
      <main className={styles.content}>{children}</main>
      {bottom}
    </div>
  );
}
