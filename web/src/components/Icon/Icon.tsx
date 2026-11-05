import styles from "./Icon.module.css";

export type IconName = "mic" | "book" | "history" | "account" | "chat" | "calendar";

const PATHS: Record<IconName, string> = {
  mic: "M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0M12 16v4M9 20h6",
  book: "M5 5h14v14H5zM5 10h14M10 5v14",
  history: "M12 7v5l3 2M4 12a8 8 0 1 0 2.5-5.8M4 5v3.5h3.5",
  account: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
  chat: "M5 6h14v9H10l-4 3v-3H5z",
  calendar: "M5 7h14v12H5zM5 11h14M9 4v4M15 4v4",
};

/** Icona decorativa: la larghezza viene dal contesto, l'altezza da aspect-ratio. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
