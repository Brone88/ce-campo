import type { ReactNode } from "react";
import styles from "./InfoNote.module.css";

/** «Informazione contestuale». */
export function InfoNote({ children }: { children: ReactNode }) {
  return (
    <p className={styles.note} role="note">
      {children}
    </p>
  );
}
