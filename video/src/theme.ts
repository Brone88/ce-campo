// Token di design. Origine: web/src/styles/tokens.css (valori fissati in video/SPEC.md §C).
export const C = {
  bg: "#f6f6ef",
  text: "#15352b",
  text2: "#52665d",
  primary: "#123c2e",
  lime: "#d4ef7c",
  accent: "#718b3e",
  panel: "#e9edde",
  bubbleJoker: "#f8faef",
  bubblePlayer: "#e9edde",
  line: "#d4dbcb",
  white: "#ffffff",
  green: "#3a6745",
  hangup: "#992626",
  phoneBody: "#15352b",
  pillAsk: { bg: "#efe9da", fg: "#776138" },
  pillCheck: { bg: "#e9edde", fg: "#40513b" },
  pillBooked: { bg: "#e3efd4", fg: "#3a6745" },
  barFrom: "#80a15c",
  barTo: "#3a6745",
} as const;

export const FONT = "Arial, Helvetica, sans-serif";

export const R = { bubble: 28, bubbleTail: 7, card: 28, chip: 20 } as const;

/** Colori della chat in stile WhatsApp (S5w del video giocatore): toni verdi, nessun marchio. */
export const WA = { header: "#0f6b5c", headerSub: "#cfe6dd", wall: "#ece5dd", inBubble: "#ffffff", outBubble: "#d9fdd3", text: "#15352b", meta: "#6b7a72", tick: "#4fa3d1", chip: "#dde6dc", send: "#1f8f6b", field: "#ffffff", hint: "#8a958d" } as const;
