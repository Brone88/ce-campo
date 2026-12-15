import { Link } from "react-router-dom";

/** `[etichetta](/percorso)`: solo percorsi interni (una sola barra iniziale, nessun protocollo). */
const LINK = /\[([^\]\n]+)\]\((\/(?!\/)[^)\s]*)\)/g;

/** Il testo di un messaggio dell'agente: i collegamenti interni diventano link dell'app, tutto il resto resta testo. */
export function MessageText({ text }: { text: string }) {
  const parts: Array<string | { label: string; to: string }> = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push({ label: m[1]!, to: m[2]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : (
          <Link key={i} to={p.to}>
            {p.label}
          </Link>
        ),
      )}
    </>
  );
}
