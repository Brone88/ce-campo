/**
 * Forme del nome dell'agente (variabile d'ambiente AGENT_NAME): il nome può cominciare con un articolo
 * («Il Joker», «La Volpe», «L'Oracolo»), e i testi lo usano in posizioni diverse della frase.
 * Senza articolo («Orietta») ogni forma resta quella di un nome proprio.
 */
export type AgentGender = "m" | "f";

export type AgentForms = {
  /** Nome come scritto: inizio frase, etichette («Il Joker», «Orietta»). */
  agentName: string;
  /** A metà frase: articolo in minuscolo («il Joker», «Orietta»). */
  agentNameMid: string;
  /** «a …» («al Joker», «a Orietta»). */
  alAgent: string;
  /** «di …» («del Joker», «di Orietta»). */
  delAgent: string;
  /** «con …» («con il Joker», «con Orietta»). */
  conAgent: string;
  /** Desinenza di genere («o» / «a»): «attiv{agentO}». */
  agentO: "o" | "a";
};

/** Articolo (minuscolo) → preposizioni articolate semplici; il genere vale solo dove l'articolo lo determina. */
const ARTICLES: Record<string, { al: string; del: string; gender?: AgentGender }> = {
  il: { al: "al", del: "del", gender: "m" },
  lo: { al: "allo", del: "dello", gender: "m" },
  la: { al: "alla", del: "della", gender: "f" },
  "l'": { al: "all", del: "dell" },
  i: { al: "ai", del: "dei", gender: "m" },
  gli: { al: "agli", del: "degli", gender: "m" },
  le: { al: "alle", del: "delle", gender: "f" },
};

const ARTICLE_RE = /^(il|lo|la|i|gli|le)(\s+)(?=\S)|^(l)(['’])(?=\S)/i;

export function agentForms(rawName: string, gender: AgentGender = "f"): AgentForms {
  const name = rawName.trim().replace(/\s+/g, " ");
  const m = ARTICLE_RE.exec(name);
  if (!m) {
    return {
      agentName: name,
      agentNameMid: name,
      alAgent: `a ${name}`,
      delAgent: `di ${name}`,
      conAgent: `con ${name}`,
      agentO: gender === "m" ? "o" : "a",
    };
  }
  const apostrophe = m[3] !== undefined;
  const article = (apostrophe ? `${m[3]}'` : m[1]!).toLowerCase();
  const sep = apostrophe ? m[4]! : m[2]!;
  const rest = name.slice(m[0].length);
  const a = ARTICLES[article]!;
  const g = a.gender ?? gender;
  // «il Joker», «l'Oracolo» (l'apostrofo resta quello scritto), «con il Joker»
  const mid = `${apostrophe ? m[3]!.toLowerCase() : m[1]!.toLowerCase()}${sep}${rest}`;
  const glue = apostrophe ? sep : " ";
  return {
    agentName: name,
    agentNameMid: mid,
    alAgent: `${a.al}${glue}${rest}`,
    delAgent: `${a.del}${glue}${rest}`,
    conAgent: `con ${mid}`,
    agentO: g === "m" ? "o" : "a",
  };
}
