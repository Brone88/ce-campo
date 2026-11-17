import type { ReactNode } from "react";
import { useCopy } from "../../lib/useCopy";
import styles from "./TermsConsent.module.css";

interface TermsConsentProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** Accettazione di termini e informativa: la frase è quella del design, con le due parole che portano alle pagine. */
export function TermsConsent({ checked, onChange }: TermsConsentProps) {
  const t = useCopy();
  const sentence = t("register.accetta-termini-e-informativa-privac");
  const links = [
    { text: t("legal.consent.terms"), href: "/termini" },
    { text: t("legal.consent.privacy"), href: "/privacy" },
  ];

  // spezza la frase alla prima occorrenza di ciascuna parola; se manca, resta testo semplice
  const parts: ReactNode[] = [];
  let rest = sentence;
  for (const [i, link] of links.entries()) {
    const at = rest.indexOf(link.text);
    if (at < 0) continue;
    parts.push(rest.slice(0, at));
    parts.push(
      <a key={i} href={link.href} target="_blank" rel="noopener noreferrer">
        {link.text}
      </a>,
    );
    rest = rest.slice(at + link.text.length);
  }
  parts.push(rest);

  return (
    <label className={styles.check}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{parts}</span>
    </label>
  );
}
