import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { InfoNote } from "../components/InfoNote/InfoNote";
import { useCopy } from "../lib/useCopy";
import type { CopyKey } from "../copy/it";
import { PlainFrame } from "./frames";
import styles from "./Page.module.css";

interface Section {
  id?: string;
  title: CopyKey;
  paragraphs: CopyKey[];
}

function LegalPage({ title, sections }: { title: CopyKey; sections: Section[] }) {
  const t = useCopy();
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const el = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!el || typeof el.scrollIntoView !== "function") return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [hash]);
  return (
    <PlainFrame>
      <h1 className={styles.title}>{t(title)}</h1>
      <InfoNote>{t("legal.draft")}</InfoNote>
      {sections.map((s) => (
        <section key={s.title} id={s.id} className={styles.section}>
          <h2 className={styles.heading}>{t(s.title)}</h2>
          <div className={styles.stack}>
            {s.paragraphs.map((p) => (
              <p key={p}>{t(p)}</p>
            ))}
          </div>
        </section>
      ))}
    </PlainFrame>
  );
}

const terms: Section[] = [
  { title: "legal.terms.s1.title", paragraphs: ["legal.terms.s1.p1", "legal.terms.s1.p2"] },
  { title: "legal.terms.s2.title", paragraphs: ["legal.terms.s2.p1", "legal.terms.s2.p2"] },
  { title: "legal.terms.s3.title", paragraphs: ["legal.terms.s3.p1", "legal.terms.s3.p2"] },
  { title: "legal.terms.s4.title", paragraphs: ["legal.terms.s4.p1"] },
  { title: "legal.terms.s5.title", paragraphs: ["legal.terms.s5.p1"] },
];

const privacy: Section[] = [
  { title: "legal.privacy.s1.title", paragraphs: ["legal.privacy.s1.p1"] },
  { title: "legal.privacy.s2.title", paragraphs: ["legal.privacy.s2.p1"] },
  { title: "legal.privacy.s3.title", paragraphs: ["legal.privacy.s3.p1", "legal.privacy.s3.p2"] },
  { title: "legal.privacy.s4.title", paragraphs: ["legal.privacy.s4.p1"] },
  { title: "legal.privacy.s9.title", paragraphs: ["legal.privacy.s9.p1", "legal.privacy.s9.p2"] },
  { title: "legal.privacy.s7.title", paragraphs: ["legal.privacy.s7.p1"] },
  { title: "legal.privacy.s8.title", paragraphs: ["legal.privacy.s8.p1", "legal.privacy.s8.p2", "legal.privacy.s8.p3"] },
  { title: "legal.privacy.s5.title", paragraphs: ["legal.privacy.s5.p1"] },
  {
    id: "adesione-strutture",
    title: "legal.privacy.s10.title",
    paragraphs: [
      "legal.privacy.s10.p1",
      "legal.privacy.s10.p2",
      "legal.privacy.s10.p3",
      "legal.privacy.s10.p4",
      "legal.privacy.s10.p5",
    ],
  },
  { title: "legal.privacy.s6.title", paragraphs: ["legal.privacy.s6.p1"] },
];

/** Termini di servizio (`/termini`): bozza pubblica in attesa di revisione legale. */
export const Terms = () => <LegalPage title="legal.terms.title" sections={terms} />;

/** Informativa privacy (`/privacy`): bozza pubblica in attesa di revisione legale. */
export const Privacy = () => <LegalPage title="legal.privacy.title" sections={privacy} />;
