import React from "react";
import { C, FONT } from "../theme";
import { FPS, clamp, easeOut } from "../anim";
import { Handset, Ledger, ManagerIcon, PlayerAvatar, SweatDrop, type Mood } from "../components/Actors";
import { TEXT, Timeline, ledgerFlips } from "../script-gestore";

/** Scena «Il vecchio modo» a tutto schermo (solo in S0): telefono, L'Airone che arriva di corsa, registro di carta, giocatori in fila. Fuori dall'app. */
const SLOT_X = [1010, 1210, 1410, 1610];
const AV = 84;
const AVY = 560;
const FILLS = ["#cfd6c4", "#b9c4ae", "#c2cbd0", "#d9d2bf"];
const AIRONE = { x: 500, y: 330, size: 220 };
const LEDGER = { x: 500, y: 640 };

const Pen: React.FC<{ t: number; at: number }> = ({ t, at }) => {
  const k = (t - (at - 0.1)) / 0.9;
  if (k < 0 || k > 1) return null;
  const x = LEDGER.x + 40 + 70 * k + 8 * Math.sin(k * 40);
  const y = LEDGER.y + 18 + 4 * Math.sin(k * 52);
  return (
    <svg width="60" height="60" viewBox="0 0 60 60" style={{ position: "absolute", left: x - 6, top: y - 52, opacity: Math.min(1, k * 8) * Math.min(1, (1 - k) * 8), transform: "scale(1.6)", transformOrigin: "6px 52px" }}>
      <g transform="rotate(35 6 54)">
        <rect x="2" y="2" width="9" height="46" rx="3" fill={C.primary} />
        <path d="M2 48 L11 48 L6.5 58 Z" fill="#c9962a" />
      </g>
    </svg>
  );
};

/** Quanti caratteri di `text` sono scritti dopo `k` (0…1) del tempo: spazi e punteggiatura costano di più, così la scrittura esita come a mano. */
const typedChars = (text: string, k: number, space: number, punct: number) => {
  const w = [...text].map((ch) => (ch === " " ? space : /[.,…!?]/.test(ch) ? punct : 1));
  const total = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < w.length; i++) {
    acc += w[i];
    if (acc > k * total) return i;
  }
  return w.length;
};

/** Registro chiuso: copertina rigida in tela scura con costa e angoli, taglio delle pagine, elastico, etichetta «REGISTRO PRENOTAZIONI 2027» e penna sul piatto. */
const BOOK = { w: 300, h: 236 };
const ClosedBook: React.FC = () => (
  <svg width={BOOK.w} height={BOOK.h} viewBox="0 0 300 236" style={{ display: "block", overflow: "visible" }}>
    <defs>
      <pattern id="cloth" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#6e3126" />
        <line x1="0" y1="0" x2="0" y2="6" stroke="#5a261d" strokeWidth="2" />
      </pattern>
      <pattern id="edge" width="4" height="4" patternUnits="userSpaceOnUse">
        <rect width="4" height="4" fill="#f4ecd2" />
        <line x1="0" y1="2" x2="4" y2="2" stroke="#cdbf94" strokeWidth="1" />
      </pattern>
    </defs>
    <ellipse cx="150" cy="226" rx="140" ry="8" fill="#000" opacity="0.18" />
    {/* taglio delle pagine: sotto e a destra */}
    <rect x="12" y="14" width="284" height="212" rx="6" fill="url(#edge)" stroke="#b9aa7c" />
    {/* copertina */}
    <rect x="0" y="0" width="286" height="214" rx="9" fill="url(#cloth)" stroke="#3d1912" strokeWidth="2" />
    {/* costa */}
    <rect x="0" y="0" width="36" height="214" rx="9" fill="#4c1e16" stroke="#3d1912" strokeWidth="2" />
    {[40, 90, 140, 180].map((y) => (
      <line key={y} x1="3" y1={y} x2="33" y2={y} stroke="#c9962a" strokeWidth="3" />
    ))}
    <line x1="36" y1="4" x2="36" y2="210" stroke="#3d1912" strokeWidth="3" />
    {/* angoli rinforzati */}
    {[[286, 0, -1, 1], [286, 214, -1, -1]].map(([x, y, sx, sy], i) => (
      <path key={i} d={`M${x} ${y} l${26 * sx} 0 l0 ${6 * sy} l${-20 * sx} ${20 * sy} l${-6 * sx} 0 z`} fill="#b88a2e" opacity="0.9" />
    ))}
    {/* etichetta */}
    <rect x="46" y="34" width="190" height="98" rx="4" fill="#f1e6c4" stroke="#b88a2e" strokeWidth="3" />
    <rect x="52" y="40" width="178" height="86" rx="2" fill="none" stroke="#b88a2e" strokeWidth="1" />
    <text x="141" y="82" textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontWeight="700" fontSize="27" fill="#4c1e16">{TEXT.ledger.book.title}</text>
    <text x="141" y="113" textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontWeight="700" fontSize="18" fill="#4c1e16">{TEXT.ledger.book.sub}</text>
    {/* elastico */}
    <rect x="250" y="-3" width="11" height="222" rx="3" fill="#24100c" />
    <rect x="246" y="150" width="19" height="14" rx="3" fill="#b88a2e" />
    {/* penna sul piatto */}
    <g transform="rotate(-8 150 182)">
      <rect x="62" y="176" width="150" height="11" rx="5" fill="#15352b" stroke="#0e241d" />
      <rect x="62" y="179" width="150" height="2.5" rx="1" fill="#2f6b57" />
      <path d="M212 176 L232 181.5 L212 187 Z" fill="#c9962a" />
      <rect x="84" y="174" width="3" height="15" rx="1" fill="#c9962a" />
    </g>
  </svg>
);

export const LedgerPanel: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const L = tl.ledger;
  const fin = clamp((t - tl.S0.from) / (12 / FPS));
  const fout = clamp((tl.S0.to - t) / (tl.S0.to - L.fadeFrom));
  const flips = ledgerFlips(tl);

  // arrivo de L'Airone: entra di corsa da fuori cornice (rimbalzi dei passi, dissolvenza, scala), poi resta col fiatone
  const ak = clamp((t - L.arriveFrom) / (L.arriveTo - L.arriveFrom));
  const here = t >= L.arriveFrom;
  const runX = -560 * Math.pow(1 - ak, 1.6);
  const hop = ak < 1 ? -26 * (1 - ak) * Math.abs(Math.sin(ak * Math.PI * 8)) : 0;
  const lean = -9 * (1 - ak) * Math.cos(ak * Math.PI * 8);
  const aScale = 0.8 + 0.2 * easeOut(ak);
  const panting = t >= L.pantAt && t < L.pantEnd + L.pantFade;
  const heaveAmp = panting ? L.heaveAmp * clamp((L.pantEnd + L.pantFade - t) / L.pantFade) * clamp((t - L.pantAt) / 0.3) : 0;
  const heave = Math.sin((t - L.pantAt) * Math.PI * 2 * L.heaveHz);
  // bocca: si apre e chiude a ritmo del respiro; mentre risponde si muove più in fretta
  const talkIv = tl.talk.find(([a, b]) => t >= a && t < b);
  const talking = !!talkIv;
  const mouth = talking ? Math.abs(Math.sin((t - talkIv![0]) * Math.PI * 2 * 3.1)) * (0.55 + 0.45 * Math.sin((t - talkIv![0]) * 7.3)) : panting ? heaveAmp / L.heaveAmp * (0.5 + 0.5 * heave) * 0.8 : 0;

  let mood: Mood = "busy";
  let prev: Mood | undefined;
  let mk = 1;
  let sad = 0;
  if (t >= L.sadAt) {
    prev = "busy";
    mood = "sad";
    mk = clamp((t - L.sadAt) / (6 / FPS));
    sad = clamp((t - L.sadAt) / (12 / FPS));
  } else if (t < L.openAt) {
    mood = "neutral";
  } else if (t < L.openAt + L.moodFade) {
    prev = "neutral";
    mk = clamp((t - L.openAt) / L.moodFade);
  }
  const sadStyle: React.CSSProperties = sad > 0 ? { filter: `saturate(${1 - 0.7 * sad})`, opacity: 1 - 0.2 * sad, transform: `translateY(${8 * sad}px)` } : {};
  const cyc = L.sweatCycle;
  const sweatPhase = (t - L.sweatAt) % cyc;
  const sweatOn = t >= L.sweatAt && sweatPhase < cyc / 2;

  // registro: chiuso sulla scrivania finché non lo apre
  const showK = clamp((t - L.openAt - L.openShow) / L.openShowFade);
  const coverO = 1 - clamp((t - L.openAt) / L.openFade);
  const ringing = t >= L.ringAt && t < L.ringEnd;
  // conta solo chi si vede già (il fumetto entra in 8 frame), esce 0.5 s dopo l'inizio della svolta
  const here_q = tl.queue.filter((q) => t >= q.at + 3 / FPS && t < (q.leaveAt ?? Infinity) + 0.5);
  const present = here_q.length;
  const pillX = present ? here_q.reduce((a, q) => a + SLOT_X[q.slot], 0) / present : SLOT_X[0];

  return (
    <div style={{ position: "absolute", inset: 0, opacity: fin * fout, fontFamily: FONT }}>
      <div style={{ position: "absolute", left: 60, top: 24, width: 1800, height: 862, borderRadius: 40, background: "#f3ecdc", border: `1px solid ${C.line}`, boxSizing: "border-box" }} />
      <div style={{ position: "absolute", left: 0, right: 0, top: 60, textAlign: "center", fontWeight: 700, fontSize: 22, letterSpacing: 1.5, color: C.text2 }}>
        <span style={{ color: C.accent }}>●</span> {TEXT.ledger.eyebrow}
      </div>

      {here && (
        <>
          <div style={{ position: "absolute", left: AIRONE.x - AIRONE.size / 2, top: AIRONE.y - AIRONE.size / 2, width: AIRONE.size, height: AIRONE.size, opacity: clamp(ak * 4), transform: `translate(${runX}px, ${hop + 3 * heaveAmp * 25 * heave}px) rotate(${lean}deg) scale(${(aScale * (1 - 0.5 * heaveAmp * heave)).toFixed(4)}, ${(aScale * (1 + heaveAmp * heave)).toFixed(4)})`, transformOrigin: "50% 100%" }}>
            <div style={{ width: AIRONE.size, height: AIRONE.size, ...sadStyle }}>
              <ManagerIcon size={AIRONE.size} mood={mood} prev={prev} k={mk} sad={sad} uid="airone" mouth={mouth} />
              {sweatOn && (
                <div style={{ position: "absolute", left: 50, top: 38 + (14 * sweatPhase) / (cyc / 2), opacity: 1 - sweatPhase / (cyc / 2), transform: "scale(1.5)", transformOrigin: "0 0" }}>
                  <SweatDrop />
                </div>
              )}
            </div>
          </div>
          <div style={{ position: "absolute", left: AIRONE.x - 200, width: 400, top: 456, textAlign: "center", fontWeight: 700, fontSize: 32, color: C.text, opacity: clamp((t - L.arriveTo + 0.2) / 0.3) }}>{TEXT.ledger.name}</div>
        </>
      )}

      {coverO > 0 && (
        <div style={{ position: "absolute", left: LEDGER.x - BOOK.w / 2, top: LEDGER.y + 20 - BOOK.h / 2, opacity: coverO, transform: `scale(${1.3 + 0.05 * (1 - coverO)})`, transformOrigin: "50% 50%" }}>
          <ClosedBook />
        </div>
      )}
      {showK > 0 && (
        <div style={{ position: "absolute", left: LEDGER.x - 66, top: LEDGER.y - 38, width: 132, height: 76, opacity: showK, transform: `scale(${2.6 * (0.94 + 0.06 * showK)})`, transformOrigin: "50% 50%" }}>
          <Ledger t={t} flips={flips} />
        </div>
      )}
      <Pen t={t} at={L.pen1} />
      <Pen t={t} at={L.pen2} />

      {tl.queue.map((q, i) => {
        const leave = q.leaveAt ?? Infinity;
        const out = clamp((leave + 0.5 - t) / 0.5);
        const inK = easeOut(clamp((t - (q.phone ? L.ringAt : q.at)) / (8 / FPS)));
        const bubbleK = easeOut(clamp((t - q.at) / (8 / FPS)));
        if (inK <= 0 || out <= 0) return null;
        const x = SLOT_X[q.slot];
        const turning = t >= leave ? clamp((t - leave) / 0.5) : 0;
        const dots = q.phone && t >= L.write1 ? Math.floor((t * 3) % 4) : -1;
        const shakeP = q.phone && ringing ? 10 * Math.sin(t * 60) : 0;
        return (
          <React.Fragment key={i}>
            {bubbleK > 0 && (
              <div style={{ position: "absolute", left: x - 88, top: 400, width: 176, opacity: bubbleK * out, transform: `translateY(${(1 - bubbleK) * 14}px)` }}>
                <div style={{ minHeight: 66, boxSizing: "border-box", padding: "10px 12px", borderRadius: 18, background: "#fff", border: `1px solid ${C.line}`, color: C.text, fontWeight: 700, fontSize: 18, lineHeight: "22px", textAlign: "center", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                  {q.text}
                  {dots >= 0 && (
                    <div style={{ height: 10, display: "flex", justifyContent: "center", gap: 5, marginTop: 4 }}>
                      {[0, 1, 2].map((d) => (
                        <span key={d} style={{ width: 8, height: 8, borderRadius: 4, background: C.text2, opacity: d < dots ? 1 : 0.2 }} />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            {t >= q.reply.at && (
              <div style={{ position: "absolute", left: x - 88, top: 622, width: 176, opacity: easeOut(clamp((t - q.reply.at) / (8 / FPS))) * out, transform: `translateX(${(1 - easeOut(clamp((t - q.reply.at) / (8 / FPS)))) * 10}px)` }}>
                <div style={{ position: "relative", boxSizing: "border-box", padding: "7px 12px", borderRadius: 16, background: "#e1ecd0", border: `1px solid ${C.line}`, color: C.text, fontWeight: 700, fontSize: 18, lineHeight: "22px", textAlign: "left" }}>
                  <div style={{ position: "absolute", left: -6, top: 16, width: 10, height: 10, background: "#e1ecd0", borderLeft: `1px solid ${C.line}`, borderBottom: `1px solid ${C.line}`, transform: "rotate(45deg)" }} />
                  {i === 0 && <div style={{ fontSize: 13, lineHeight: "15px", letterSpacing: 1, color: C.primary, textTransform: "uppercase" }}>{TEXT.ledger.name}</div>}
                  {(() => {
                    const k = clamp((t - q.reply.at) / q.reply.dur);
                    const n = typedChars(q.reply.text, k, L.replySpace, L.replyPunct);
                    const caret = k < 1;
                    return (
                      <>
                        {/* Parola per parola in span nowrap: si va a capo solo tra le parole, come nel testo finito, quindi nessuna lettera salta di riga mentre scrive. */}
                        {q.reply.text.split(" ").map((word, wi, words) => {
                          const start = words.slice(0, wi).reduce((acc, w) => acc + w.length + 1, 0);
                          const shown = clamp(n - start, 0, word.length);
                          const here = caret && n >= start && n <= start + word.length;
                          return (
                            <React.Fragment key={wi}>
                              {wi > 0 && " "}
                              <span style={{ whiteSpace: "nowrap" }}>
                                {word.slice(0, shown)}
                                {here && (
                                  <span style={{ position: "relative" }}>
                                    <span style={{ position: "absolute", left: 0, top: 1, width: 2, height: 18, background: C.text }} />
                                  </span>
                                )}
                                <span style={{ color: "transparent" }}>{word.slice(shown)}</span>
                              </span>
                            </React.Fragment>
                          );
                        })}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}
            <div style={{ position: "absolute", left: x - AV / 2, top: AVY - AV / 2, width: AV, height: AV, opacity: q.phone ? 1 : inK * out, transform: `scaleX(${1 - turning})` }}>
              {q.phone ? (
                <div style={{ width: AV, height: AV, borderRadius: "50%", background: C.primary, display: "flex", alignItems: "center", justifyContent: "center", transform: `rotate(${shakeP}deg)` }}>
                  <Handset size={46} color={C.white} />
                </div>
              ) : (
                <PlayerAvatar size={AV} fill={FILLS[i % 4]} />
              )}
            </div>
          </React.Fragment>
        );
      })}
      {t >= L.ringAt && t < L.askAt && (
        <div style={{ position: "absolute", left: SLOT_X[0] - AV / 2 - 14, top: AVY - AV / 2 - 14, width: AV + 28, height: AV + 28, borderRadius: "50%", boxSizing: "border-box", border: `3px solid ${C.primary}`, opacity: 0.5 * (1 - ((t - L.ringAt) % 0.5) / 0.5), transform: `scale(${1 + 0.3 * (((t - L.ringAt) % 0.5) / 0.5)})` }} />
      )}
      {t >= L.openAt && present > 0 && (
        <div style={{ position: "absolute", left: pillX - 250, width: 500, top: 732, textAlign: "center" }}>
          <span style={{ display: "inline-block", padding: "10px 24px", borderRadius: 999, background: "#e4e8dc", border: `1px solid ${C.line}`, color: C.text2, fontWeight: 700, fontSize: 22 }}>{TEXT.ledger.waiting(present)}</span>
        </div>
      )}
    </div>
  );
};
