import styles from "./LoadingDots.module.css";

/**
 * Tre puntini che compaiono in sequenza, in ciclo: chiudono un testo di attesa
 * («… sta scrivendo»). Solo decorativi: chi usa un lettore di schermo sente il testo.
 */
export function LoadingDots() {
  return (
    <span className={styles.dots} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}
