import type { ReactNode } from "react";
import { InfoNote } from "../components/InfoNote/InfoNote";
import { it, type CopyKey } from "../copy/it";
import { useCopy } from "../lib/useCopy";
import { GestoreFrame, PlainFrame, PlayerFrame } from "./frames";
import styles from "./Page.module.css";

export type FrameKind = "player" | "gestore" | "plain";

interface StubPageProps {
  /** Prefisso del catalogo: la prima voce è il titolo, le altre sono mostrate come note. */
  ns?: string;
  title?: CopyKey;
  frame: FrameKind;
}

/**
 * Segnaposto di una route: titolo e testi del catalogo per il suo caso d'uso.
 * Sarà sostituito dalla schermata collegata alle API.
 */
export function StubPage({ ns, title, frame }: StubPageProps) {
  const t = useCopy();
  const keys = ns ? (Object.keys(it).filter((k) => k.startsWith(`${ns}.`)) as CopyKey[]) : [];
  const heading = title ?? keys[0];
  const body = keys.filter((k) => k !== heading && !k.startsWith("action."));

  const content: ReactNode = (
    <>
      <h1 className={styles.title}>{heading ? t(heading) : t("page.soon")}</h1>
      <div className={styles.stack}>
        {body.map((k) => (
          <InfoNote key={k}>
            {t(k)}
          </InfoNote>
        ))}
      </div>
    </>
  );

  if (frame === "gestore") return <GestoreFrame>{content}</GestoreFrame>;
  if (frame === "player") return <PlayerFrame>{content}</PlayerFrame>;
  return <PlainFrame>{content}</PlainFrame>;
}
