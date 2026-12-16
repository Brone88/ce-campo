import React from "react";
import { C } from "../theme";
import { easeOut, mix } from "../anim";

export const HandsetPath =
  "M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1.02l-2.2 2.2z";

export const Handset: React.FC<{ size: number; color: string; rotate?: number }> = ({ size, color, rotate = 0 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ transform: `rotate(${rotate}deg)` }}>
    <path d={HandsetPath} fill={color} />
  </svg>
);

const JERSEY_PATH =
  "M80 94 L38 116 L50 148 L66 139 L66 200 L134 200 L134 139 L150 148 L162 116 L120 94 Q100 122 80 94 Z";

/** Giocatore: cerchio lime, testa tonda e maglia da calcetto con collo e bordi manica bianchi e il «10» lime sul petto. */
export const PlayerIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 200 200">
    <defs>
      <clipPath id="player-circle">
        <circle cx="100" cy="100" r="100" />
      </clipPath>
      <clipPath id="player-jersey">
        <path d={JERSEY_PATH} />
      </clipPath>
    </defs>
    <circle cx="100" cy="100" r="100" fill={C.lime} />
    <g clipPath="url(#player-circle)">
      <circle cx="100" cy="58" r="24" fill={C.primary} />
      <path d={JERSEY_PATH} fill={C.primary} stroke={C.primary} strokeWidth="6" strokeLinejoin="round" />
      {/* collo e bordi manica a contrasto */}
      <g clipPath="url(#player-jersey)" fill="none" stroke={C.white}>
        <path d="M80 94 Q100 122 120 94" strokeWidth="13" />
        <path d="M38 116 L50 148" strokeWidth="15" />
        <path d="M162 116 L150 148" strokeWidth="15" />
      </g>
      {/* numero 10 */}
      <g fill="none" stroke={C.lime} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M82 152 L89 146 L89 178" />
        <rect x="101" y="146" width="19" height="32" rx="9.5" />
      </g>
    </g>
  </svg>
);

/** Sagoma del giocatore (testa e maglia) su un disco piatto: gli «altri giocatori» del montaggio. */
export const PlayerAvatar: React.FC<{ size: number; fill: string }> = ({ size, fill }) => (
  <svg width={size} height={size} viewBox="0 0 200 200" style={{ display: "block" }}>
    <defs>
      <clipPath id={`avatar-${fill.slice(1)}`}>
        <circle cx="100" cy="100" r="97" />
      </clipPath>
    </defs>
    <circle cx="100" cy="100" r="97" fill={fill} stroke="#d4dbcb" strokeWidth="7" />
    <g clipPath={`url(#avatar-${fill.slice(1)})`}>
      <circle cx="100" cy="58" r="24" fill={C.primary} />
      <path d={JERSEY_PATH} fill={C.primary} stroke={C.primary} strokeWidth="6" strokeLinejoin="round" />
    </g>
  </svg>
);

const JokerHorn: React.FC = () => (
  <>
    <path
      d="M102 102 C102 58 82 30 55 32 C33 34 22 58 27 94 C34 74 45 66 54 70 C62 74 64 88 62 102 Z"
      fill={C.lime}
      stroke={C.primary}
      strokeWidth="4"
      strokeLinejoin="round"
    />
    <circle cx="28" cy="103" r="12" fill={C.lime} stroke={C.primary} strokeWidth="4" />
  </>
);

/** Joker: cerchio scuro, cappello da giullare a due corna ricurve che ricadono ai lati con un sonaglio in punta, viso tondo con occhi e sorriso. */
export const JokerIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 200 200">
    <circle cx="100" cy="100" r="100" fill={C.primary} />
    <circle cx="100" cy="134" r="40" fill={C.lime} />
    <JokerHorn />
    <g transform="translate(200 0) scale(-1 1)">
      <JokerHorn />
    </g>
    <rect x="56" y="96" width="88" height="16" rx="8" fill={C.lime} stroke={C.primary} strokeWidth="4" />
    <circle cx="85" cy="132" r="5" fill={C.primary} />
    <circle cx="115" cy="132" r="5" fill={C.primary} />
    <path d="M82 148 Q100 164 118 148" fill="none" stroke={C.primary} strokeWidth="5" strokeLinecap="round" />
  </svg>
);

export type Mood = "neutral" | "busy" | "smile" | "smile1" | "smile2" | "smile3" | "smile4" | "sad";

const Face: React.FC<{ mood: Mood }> = ({ mood }) => {
  const w = { fill: "none", stroke: C.white, strokeWidth: 5, strokeLinecap: "round" as const };
  switch (mood) {
    case "busy":
      return (
        <>
          <circle cx="84" cy="87" r="5" fill={C.white} />
          <circle cx="116" cy="87" r="5" fill={C.white} />
          <path d="M88 104 L112 104" {...w} />
        </>
      );
    case "smile":
    case "smile1":
      return (
        <>
          <path d="M77 82 Q84 73 91 82" {...w} />
          <path d="M109 82 Q116 73 123 82" {...w} />
          <path d="M84 100 Q100 118 116 100" {...w} />
        </>
      );
    case "smile2":
      return (
        <>
          <path d="M76 82 Q84 71 92 82" {...w} />
          <path d="M108 82 Q116 71 124 82" {...w} />
          <path d="M80 99 Q100 124 120 99" {...w} />
        </>
      );
    case "smile3":
      return (
        <>
          <path d="M75 82 Q84 69 93 82" {...w} />
          <path d="M107 82 Q116 69 125 82" {...w} />
          <path d="M78 98 Q100 130 122 98 Z" {...w} fill={C.white} strokeLinejoin="round" />
        </>
      );
    case "smile4":
      return (
        <>
          <path d="M73 82 Q84 66 95 82" {...w} strokeWidth={6} />
          <path d="M105 82 Q116 66 127 82" {...w} strokeWidth={6} />
          <path d="M74 96 Q100 138 126 96 Z" {...w} fill={C.white} strokeLinejoin="round" />
        </>
      );
    case "sad":
      return (
        <>
          <circle cx="84" cy="86" r="5" fill={C.white} />
          <circle cx="116" cy="86" r="5" fill={C.white} />
          <path d="M72 76 L92 68" {...w} strokeWidth={4} />
          <path d="M128 76 L108 68" {...w} strokeWidth={4} />
          <path d="M86 114 Q100 96 114 114" {...w} />
          <path d="M120 96 Q125 103 120 108 Q115 103 120 96 Z" fill="#cfe3ee" />
        </>
      );
    default:
      return (
        <>
          <circle cx="84" cy="80" r="5" fill={C.white} />
          <circle cx="116" cy="80" r="5" fill={C.white} />
          <path d="M88 104 L112 104" {...w} />
        </>
      );
  }
};

/**
 * Gestore v2 (SPEC §C): busto con cordino e fischietto, viso bianco sulla testa scura.
 * `prev`/`k`: dissolvenza tra due espressioni; `sad` 0..1: testa inclinata e disco spento. `uid` rende unico il clipPath.
 */
export const ManagerIcon: React.FC<{ size: number; mood?: Mood; prev?: Mood; k?: number; sad?: number; uid?: string; tilt?: number; sparkle?: number; mouth?: number }> = ({ size, mood = "neutral", prev, k = 1, sad = 0, uid = "m", tilt = 0, sparkle = 0, mouth = 0 }) => (
  <svg width={size} height={size} viewBox="0 0 200 200" style={{ overflow: "visible" }}>
    <defs>
      <clipPath id={`mgr-clip-${uid}`}>
        <circle cx="100" cy="100" r="97" />
      </clipPath>
    </defs>
    <circle cx="100" cy="100" r="97" fill={mix(C.white, "#e4e8dc", sad)} />
    <g clipPath={`url(#mgr-clip-${uid})`}>
      <path d="M30 200 Q30 140 100 132 Q170 140 170 200 Z" fill={C.primary} />
      <path d="M80 138 L100 166 L120 138" fill="none" stroke={C.lime} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="100" cy="172" r="9" fill={C.lime} />
      <g transform={`rotate(${-6 * sad + tilt} 100 130)`}>
        <circle cx="100" cy="84" r="46" fill={C.primary} />
        {prev && k < 1 && (
          <g opacity={1 - k}>
            <Face mood={prev} />
          </g>
        )}
        <g opacity={prev ? k : 1}>
          <Face mood={mood} />
        </g>
        {mouth > 0 && <ellipse cx="100" cy="106" rx={9 + 3 * mouth} ry={2 + 10 * mouth} fill={C.primary} stroke={C.white} strokeWidth="4" />}
      </g>
    </g>
    <circle cx="100" cy="100" r="97" fill="none" stroke={C.primary} strokeWidth="3" />
    {sparkle > 0 &&
      [40, 160].map((x) => (
        <path key={x} d="M0 -7 L2 -2 L7 0 L2 2 L0 7 L-2 2 L-7 0 L-2 -2 Z" fill={C.lime} transform={`translate(${x} 52) scale(${sparkle})`} />
      ))}
  </svg>
);

/** Telefono del gestore (S4): 96x168, schermo lime con cornetta scura. */
export const ManagerPhoneIcon: React.FC = () => (
  <div
    style={{
      width: 96,
      height: 168,
      borderRadius: 20,
      background: C.bg,
      border: `3px solid ${C.primary}`,
      boxSizing: "border-box",
      padding: 10,
    }}
  >
    <div style={{ width: "100%", height: "100%", borderRadius: 12, background: C.lime, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Handset size={44} color={C.primary} />
    </div>
  </div>
);

// Tracciati di Simple Icons v16.41.0 (https://simpleicons.org, CC0), non modificati, viewBox 24. I marchi restano dei titolari: uso nominativo.
export const SI_WHATSAPP =
  "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z";
export const SI_TELEGRAM =
  "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z";
export const CH_COLOR = { wa: "#25D366", tg: "#26A5E4" } as const;

export const ChannelGlyph: React.FC<{ kind: "wa" | "tg"; size: number }> = ({ kind, size }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
    <path d={kind === "wa" ? SI_WHATSAPP : SI_TELEGRAM} fill={CH_COLOR[kind]} />
  </svg>
);

/** Badge del canale: disco 48 bianco con anello 3 px nel colore del pannello, in alto a destra del nodo (+53,-53 dal centro). */
export const ChannelBadge: React.FC<{ kind: "wa" | "tg" | "call"; ring: string }> = ({ kind, ring }) => (
  <div
    style={{
      position: "absolute",
      left: 53 - 24,
      top: -53 - 24,
      width: 48,
      height: 48,
      borderRadius: 24,
      boxSizing: "border-box",
      border: `3px solid ${ring}`,
      background: kind === "call" ? C.lime : C.white,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    }}
  >
    {kind === "call" ? <Handset size={26} color={C.primary} /> : <ChannelGlyph kind={kind} size={30} />}
  </div>
);

/** Pagina del libro mastro nelle coordinate della pagina destra (68..128); la sinistra la specchia. `k` fa variare le voci scritte. */
const Page: React.FC<{ k: number; fill: string }> = ({ k, fill }) => {
  const rows = [16, 26, 36, 46, 56];
  const marks: { y: number; x: number; w: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const r = (k * 7 + i * 3 + 1) % 5;
    marks.push({ y: rows[r], x: 74 + ((k * 5 + i * 11) % 14), w: 10 + ((k * 3 + i * 5) % 22) });
  }
  return (
    <g>
      <rect x="68" y="5" width="60" height="66" rx="3" fill={fill} />
      {rows.map((y) => (
        <line key={y} x1="68" y1={y} x2="128" y2={y} stroke={C.line} strokeWidth="1.5" />
      ))}
      <line x1="120" y1="5" x2="120" y2="71" stroke="#c9962a" strokeWidth="1.5" />
      {marks.map((m, i) => (
        <line key={i} x1={m.x} y1={m.y - 2} x2={m.x + m.w} y2={m.y - 2} stroke={C.text2} strokeWidth="2" strokeLinecap="round" />
      ))}
    </g>
  );
};

/** Libro mastro 132x76. `flips`: istanti dei giri di pagina; il giro dura 12 frame. */
export const Ledger: React.FC<{ t: number; flips: number[] }> = ({ t, flips }) => {
  const D = 12 / 30;
  let n = 0;
  let p = -1;
  for (const f of flips) {
    if (t >= f + D) n++;
    else if (t >= f) p = (t - f) / D;
  }
  const e = p >= 0 ? easeOut(Math.min(1, p)) : 0;
  const sx = Math.cos(Math.PI * e);
  const skew = -8 * Math.sin(Math.PI * e);
  const flipFill = mix("#fbf8ee", "#e9e2cf", 1 - Math.abs(sx));
  return (
    <svg width="132" height="76" viewBox="0 0 132 76" style={{ display: "block", overflow: "visible" }}>
      <rect x="0" y="0" width="132" height="76" rx="6" fill="#776138" />
      <g transform="translate(132 0) scale(-1 1)">
        <Page k={n} fill="#fbf8ee" />
      </g>
      <Page k={n + (p >= 0 ? 2 : 1)} fill="#fbf8ee" />
      {p >= 0 && (
        <g transform={`translate(66 0) skewY(${skew}) scale(${sx} 1) translate(-66 0)`}>
          <Page k={n + 1} fill={flipFill} />
        </g>
      )}
      <rect x="65" y="3" width="2" height="70" fill="#5a4a2a" />
    </svg>
  );
};

/** Goccia di sudore 12x18 (bianca, bordo 2 px scuro). */
export const SweatDrop: React.FC = () => (
  <svg width="12" height="18" viewBox="0 0 12 18" style={{ display: "block" }}>
    <path d="M6 1 C6 1 1.5 8 1.5 11.5 A4.5 4.5 0 0 0 10.5 11.5 C10.5 8 6 1 6 1 Z" fill={C.white} stroke={C.primary} strokeWidth="2" strokeLinejoin="round" />
  </svg>
);

/** Glifi dei chip di volo. */
export const ChipGlyph: React.FC<{ kind: "msg" | "call" | "no" | "check" | "notice" }> = ({ kind }) => {
  if (kind === "msg" || kind === "notice")
    return (
      <svg width="30" height="12" viewBox="0 0 30 12">
        {[5, 15, 25].map((x) => (
          <circle key={x} cx={x} cy="6" r="3.5" fill={C.primary} />
        ))}
      </svg>
    );
  if (kind === "call") return <Handset size={26} color={C.primary} />;
  return <span style={{ color: C.primary, fontWeight: 700, fontSize: 28, lineHeight: 1 }}>{kind === "no" ? "✕" : "✓"}</span>;
};
