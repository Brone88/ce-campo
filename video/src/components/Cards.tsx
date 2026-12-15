import React from "react";
import { C, FONT, R } from "../theme";
import { TEXT } from "../script";
import { clamp, easeOut, ramp } from "../anim";

const card: React.CSSProperties = {
  background: "#fff",
  border: `1px solid ${C.line}`,
  borderRadius: R.card,
  boxSizing: "border-box",
  padding: 20,
  fontFamily: FONT,
  color: C.text,
};

export const PillBox: React.FC<{ bg: string; fg: string; children: React.ReactNode; style?: React.CSSProperties }> = ({ bg, fg, children, style }) => (
  <div style={{ display: "inline-block", background: bg, color: fg, fontWeight: 700, fontSize: 18, padding: "6px 14px", borderRadius: 999, whiteSpace: "nowrap", ...style }}>{children}</div>
);

export const SummaryCard: React.FC<{ tapT: number; t: number }> = ({ tapT, t }) => {
  const s = TEXT.summary;
  const press = t < tapT ? 1 : t < tapT + 3 / 30 ? 1 - 0.04 * ((t - tapT) / (3 / 30)) : 0.96 + 0.04 * ramp(t, tapT + 3 / 30, tapT + 6 / 30);
  const dotK = clamp((t - tapT) / (8 / 30));
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ fontSize: 26, fontWeight: 700 }}>{s.title}</div>
      {s.rows.map((r) => (
        <div key={r} style={{ fontSize: 22, color: C.text2 }}>
          {r}
        </div>
      ))}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 22 }}>
        <span style={{ color: C.text2 }}>{s.pickLabel}</span>
        <PillBox bg={C.panel} fg={C.text} style={{ fontSize: 20 }}>
          {s.pickValue}
        </PillBox>
      </div>
      <div
        style={{
          position: "relative",
          marginTop: 6,
          height: 64,
          borderRadius: 32,
          background: C.primary,
          color: "#fff",
          fontWeight: 700,
          fontSize: 22,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transform: `scale(${press})`,
        }}
      >
        {s.button}
        {dotK > 0 && dotK < 1 && (
          <div
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: 56,
              height: 56,
              marginLeft: -28,
              marginTop: -28,
              borderRadius: 28,
              background: C.lime,
              opacity: 0.25 * (1 - dotK),
              transform: `scale(${easeOut(dotK)})`,
            }}
          />
        )}
      </div>
    </div>
  );
};

/** Card del risultato: pill Da chiedere -> Verifica in corso -> Prenotato. */
export const BAR_H = 50;
/** Altezza della riga barra (0..1) in funzione del tempo: cresce alla verifica, si chiude al Prenotato (12 frame). */
export const barOpen = (t: number, tCheck: number, tBooked: number) => {
  const g = 12 / 30;
  return easeOut(clamp((t - tCheck) / g)) * (1 - easeOut(clamp((t - tBooked) / g)));
};

export const ResultCard: React.FC<{ t: number; tCheck: number; tBooked: number; full?: boolean }> = ({ t, tCheck, tBooked, full }) => {
  const open = full ? 1 : barOpen(t, tCheck, tBooked);
  const r = TEXT.result;
  const x = 8 / 30;
  const pop = (at: number) => {
    const k = clamp((t - at) / x);
    return 1 + 0.08 * Math.sin(Math.PI * k);
  };
  const askO = 1 - clamp((t - tCheck) / x);
  const checkO = clamp((t - tCheck) / x) * (1 - clamp((t - tBooked) / x));
  const bookedO = clamp((t - tBooked) / x);
  const barVisible = clamp((t - tCheck) / x) * (1 - clamp((t - tBooked) / x));
  const progress = clamp((t - tCheck) / 4.5);
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 26, fontWeight: 700 }}>{r.name}</div>
      <div style={{ fontSize: 22, color: C.text2 }}>{r.meta}</div>
      <div style={{ position: "relative", height: 36, marginTop: 4 }}>
        <PillBox bg={C.pillAsk.bg} fg={C.pillAsk.fg} style={{ position: "absolute", left: 0, top: 0, opacity: askO }}>
          {r.ask}
        </PillBox>
        <PillBox bg={C.pillCheck.bg} fg={C.pillCheck.fg} style={{ position: "absolute", left: 0, top: 0, opacity: checkO, transform: `scale(${pop(tCheck)})`, transformOrigin: "left center" }}>
          {r.check}
        </PillBox>
        <PillBox bg={C.pillBooked.bg} fg={C.pillBooked.fg} style={{ position: "absolute", left: 0, top: 0, opacity: bookedO, transform: `scale(${pop(tBooked)})`, transformOrigin: "left center" }}>
          {r.booked}
        </PillBox>
      </div>
      <div style={{ height: 40 * open, marginTop: -10 * (1 - open), overflow: "hidden", opacity: barVisible, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 20, color: C.text2 }}>{r.attempt}</div>
        <div style={{ height: 6, borderRadius: 3, background: C.panel }}>
          <div style={{ height: 6, borderRadius: 3, width: `${20 + 60 * progress}%`, background: `linear-gradient(90deg, ${C.barFrom}, ${C.barTo})` }} />
        </div>
      </div>
    </div>
  );
};

export const ConfirmCard: React.FC = () => {
  const c = TEXT.confirm;
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }}>
      <div>
        <PillBox bg={C.pillBooked.bg} fg={C.pillBooked.fg}>
          {c.pill}
        </PillBox>
      </div>
      <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: 1, marginTop: 4 }}>{c.code}</div>
      <div style={{ fontSize: 22, fontWeight: 700 }}>{c.place}</div>
      <div style={{ fontSize: 22, color: C.text2 }}>{c.when}</div>
      <div style={{ fontSize: 22, color: C.text2 }}>{c.what}</div>
    </div>
  );
};
