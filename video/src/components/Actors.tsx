import React from "react";
import { C } from "../theme";

export const HandsetPath =
  "M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 011 1V20a1 1 0 01-1 1C10.61 21 3 13.39 3 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1.02l-2.2 2.2z";

export const Handset: React.FC<{ size: number; color: string; rotate?: number }> = ({ size, color, rotate = 0 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ transform: `rotate(${rotate}deg)` }}>
    <path d={HandsetPath} fill={color} />
  </svg>
);

/** Giocatore: cerchio lime, testa tonda e maglia a maniche corte con collo a V. */
export const PlayerIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="50" fill={C.lime} />
    <circle cx="50" cy="33" r="13" fill={C.primary} />
    <path d="M26 92 L20 70 L33 56 L43 53 L50 64 L57 53 L67 56 L80 70 L74 92 L67 88 L67 100 L33 100 L33 88 Z" fill={C.primary} />
  </svg>
);

/** Joker: cerchio scuro, cappello da giullare a tre punte con palline, viso a mezzaluna con due occhi. */
export const JokerIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="50" fill={C.primary} />
    <path d="M28 46 L26 27 L39 38 L50 20 L61 38 L74 27 L72 46 Z" fill={C.lime} />
    <circle cx="26" cy="25" r="4.5" fill={C.lime} />
    <circle cx="50" cy="17" r="4.5" fill={C.lime} />
    <circle cx="74" cy="25" r="4.5" fill={C.lime} />
    <path d="M29 51 A21 21 0 0 0 71 51 Z" fill={C.lime} />
    <circle cx="42" cy="58" r="2.6" fill={C.primary} />
    <circle cx="58" cy="58" r="2.6" fill={C.primary} />
  </svg>
);

/** Gestore: cerchio bianco con bordo, busto con colletto, badge lime con mini campo. */
export const ManagerIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size * 1.0} height={size * 1.0} viewBox="0 0 100 100" style={{ overflow: "visible" }}>
    <defs>
      <clipPath id="mgr-clip">
        <circle cx="50" cy="50" r="48.5" />
      </clipPath>
    </defs>
    <circle cx="50" cy="50" r="48.5" fill="#fff" />
    <g clipPath="url(#mgr-clip)">
      <circle cx="50" cy="36" r="13" fill={C.primary} />
      <path d="M20 100 Q20 62 50 58 Q80 62 80 100 Z" fill={C.primary} />
      <path d="M41 59 L50 72 L59 59 Z" fill="#fff" />
    </g>
    <circle cx="50" cy="50" r="48.5" fill="none" stroke={C.primary} strokeWidth="1.5" />
    {/* badge */}
    <circle cx="80" cy="80" r="16" fill={C.lime} />
    <rect x="68.5" y="73" width="23" height="14" rx="1.5" fill="none" stroke={C.primary} strokeWidth="1.5" />
    <line x1="80" y1="73" x2="80" y2="87" stroke={C.primary} strokeWidth="1.5" />
    <circle cx="80" cy="80" r="3.2" fill="none" stroke={C.primary} strokeWidth="1.5" />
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

/** Glifi dei chip di volo. */
export const ChipGlyph: React.FC<{ kind: "msg" | "q" | "call" | "check" }> = ({ kind }) => {
  if (kind === "msg")
    return (
      <svg width="30" height="12" viewBox="0 0 30 12">
        {[5, 15, 25].map((x) => (
          <circle key={x} cx={x} cy="6" r="3.5" fill={C.primary} />
        ))}
      </svg>
    );
  if (kind === "call") return <Handset size={26} color={C.primary} />;
  return (
    <span style={{ color: C.primary, fontWeight: 700, fontSize: 28, lineHeight: 1 }}>{kind === "q" ? "?" : "✓"}</span>
  );
};
