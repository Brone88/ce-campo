import React from "react";
import { C, FONT } from "../theme";
import { FPS, appearStyle, clamp, easeOut } from "../anim";
import { TEXT, Timeline } from "../script";
import { ChannelGlyph, Handset } from "./Actors";
import { MsgCard } from "./Overlays";
import { NODE } from "./Flight";

const D = 1 / FPS;
const RED = "#d33f3f";

/** Richieste parallele (S5c/S5d): le card nuove della Roggia (WhatsApp) e dell'Airone (Telegram) sostituiscono la precedente nello stesso spazio. */
export const RequestCards: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const { roggia, airone } = tl.parallel;
  const sadAt = tl.ledger.sadAt;
  return (
    <>
      {roggia.map((r, i) => (
        <MsgCard
          key={`r${i}`}
          t={t}
          kind="wa"
          channel="WhatsApp"
          structure={TEXT.structures.mWa}
          at={r.at}
          glyph={<ChannelGlyph kind="wa" size={22} />}
          cy={NODE.mWa.y}
          when={r.when}
          count={1}
          tapNo={r.reply ? r.tap : undefined}
          tapWhich={r.reply ?? "yes"}
          until={i + 1 < roggia.length ? roggia[i + 1].at + 2 * D : tl.roggiaRec.msg + 2 * D}
        />
      ))}
      {airone.map((r, i) => (
        <MsgCard
          key={`a${i}`}
          t={t}
          kind="tg"
          channel="Telegram"
          structure={TEXT.structures.mTg}
          at={r.at}
          glyph={<ChannelGlyph kind="tg" size={22} />}
          cy={NODE.mTg.y + 18}
          when={r.when}
          count={i + 1}
          behind={i}
          offAt={i === airone.length - 1 ? sadAt : undefined}
          until={i + 1 < airone.length ? airone[i + 1].at + 2 * D : undefined}
        />
      ))}
    </>
  );
};

const tagPill: React.CSSProperties = { position: "absolute", fontFamily: FONT, fontWeight: 700, whiteSpace: "nowrap", transform: "translate(-50%,-50%)", borderRadius: 999 };

/** Etichette della Roggia a sinistra del nodo e sopra: «+N partite» (scala fissa 1.0, senza pioggia) e «Risposte date: n» (sparisce quando delega). */
export const RoggiaTags: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const { roggia } = tl.parallel;
  const done = roggia.filter((r) => r.reply && t >= r.replyAt);
  const wins = done.filter((r) => r.reply === "yes");
  const nWin = wins.length;
  const nRep = done.length;
  const out = 1 - clamp((t - (tl.roggiaRec.yes - 0.35)) / (6 * D));
  const lastWin = nWin ? wins[wins.length - 1].replyAt : 0;
  const lastRep = nRep ? done[done.length - 1].replyAt : 0;
  const popW = nWin ? 1 + 0.15 * Math.sin(Math.PI * clamp((t - lastWin) / (6 * D))) : 1;
  const popR = nRep ? 1 + 0.1 * Math.sin(Math.PI * clamp((t - lastRep) / (6 * D))) : 1;
  const winAp = nWin ? appearStyle(t, wins[0].replyAt) : { opacity: 0 };
  const repAp = nRep ? appearStyle(t, done[0].replyAt) : { opacity: 0 };
  return (
    <>
      {nWin > 0 && (
        <div style={{ ...tagPill, left: 1172, top: 186, padding: "6px 14px", background: C.lime, color: C.primary, fontSize: 18, lineHeight: "18px", opacity: winAp.opacity as number, transform: `translate(-50%,-50%) scale(${popW})` }}>{TEXT.tags.win(nWin)}</div>
      )}
      {nRep > 0 && out > 0 && (
        <div style={{ ...tagPill, left: 1330, top: 96, padding: "5px 14px", background: "#fff", border: `1px solid ${C.line}`, color: C.text2, fontSize: 17, lineHeight: "20px", opacity: (repAp.opacity as number) * out, transform: `translate(-50%,-50%) scale(${popR})` }}>{TEXT.tags.replies(nRep)}</div>
      )}
    </>
  );
};

/** Chiamata del Joker all'Airone, rifiutata: banner che vibra, notifiche neutre che si accumulano, conteggio rosso sul banner, tocco sul rosso,
 *  «Chiamata rifiutata» tenuta (decline -> end >= 2 s) senza altri cambi in scena. Nessun glifo di canale: il caos non è di un canale. */
export const RejectedCall: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const c = tl.parallel.call;
  const t0 = c.ring;
  const pre = t0 - c.lead;
  if (t < pre || t >= c.end + 8 * D) return null;
  const out = 1 - clamp((t - c.end) / (8 * D));
  const declined = t >= c.decline;
  const ringing = t >= t0 && !declined;
  const wob = ringing ? 6 * Math.sin(2 * Math.PI * 20 * t) : 0;
  const ap = appearStyle(t, t0);
  const tapK = clamp((t - c.decline) / (8 * D));
  const sw = declined ? clamp((t - c.decline) / (6 * D)) : 0;
  const toasts = [0, 1, 2].filter((i) => t >= pre + c.toastStep * i);
  const count = Math.min(c.countMax, c.countFrom + Math.floor((t - pre) / c.countStep));
  const bump = count < c.countMax && !declined ? 1 + 0.15 * Math.sin(Math.PI * clamp(((t - pre) % c.countStep) / c.countStep)) : 1;
  const cx = 1114;
  const cy = 706;
  const W = 262;
  const btn = (bg: string, rot: number, key: string): React.ReactNode => (
    <div key={key} style={{ position: "relative", width: 42, height: 42, borderRadius: 21, background: bg, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Handset size={24} color="#fff" rotate={rot} />
      {key === "red" && tapK > 0 && tapK < 1 && <div style={{ position: "absolute", left: "50%", top: "50%", width: 60, height: 60, marginLeft: -30, marginTop: -30, borderRadius: 30, background: C.primary, opacity: 0.3 * (1 - tapK), transform: `scale(${easeOut(tapK)})` }} />}
    </div>
  );
  return (
    <div style={{ opacity: out }}>
      {/* notifiche neutre che si accumulano (nessun testo, nessun canale) */}
      {toasts.map((i) => {
        const a = appearStyle(t, pre + c.toastStep * i);
        return (
          <div key={i} style={{ position: "absolute", left: cx - W / 2, top: 752 + 29 * i, width: W, height: 24, boxSizing: "border-box", padding: "0 10px", display: "flex", alignItems: "center", gap: 8, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 12, opacity: a.opacity as number, transform: a.transform }}>
            <div style={{ width: 10, height: 10, borderRadius: 5, background: C.text2 }} />
            <div style={{ width: 84 + 22 * ((i * 2) % 3), height: 6, borderRadius: 3, background: "#cfd6c4" }} />
            <div style={{ width: 36, height: 6, borderRadius: 3, background: "#e4e8dc" }} />
          </div>
        );
      })}
      {/* chiamata in arrivo / rifiutata */}
      {t >= t0 && (
        <div style={{ position: "absolute", left: cx - W / 2, top: cy - 36, width: W, height: 72, borderRadius: 36, boxSizing: "border-box", padding: "0 12px 0 18px", display: "flex", alignItems: "center", gap: 10, background: declined ? C.hangup : "#fff", border: declined ? "none" : `1.5px solid ${C.primary}`, fontFamily: FONT, color: declined ? "#fff" : C.text, opacity: ap.opacity as number, transform: `translate(${wob}px,0) ${ap.transform}`, boxShadow: "0 4px 14px rgba(18,60,46,0.18)" }}>
          {declined ? (
            <>
              <Handset size={28} color="#fff" rotate={135} />
              <span style={{ fontSize: 21, fontWeight: 700, opacity: sw, whiteSpace: "nowrap" }}>{TEXT.call.rejected}</span>
            </>
          ) : (
            <>
              <div style={{ flex: 1, lineHeight: 1.15 }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{TEXT.call.caller}</div>
                <div style={{ fontSize: 15, color: C.text2 }}>{TEXT.call.callerSub}</div>
              </div>
              {btn(C.hangup, 135, "red")}
              {btn(C.green, 0, "green")}
            </>
          )}
          {/* conteggio rosso sull'angolo del banner (non sul badge del canale) */}
          <div style={{ position: "absolute", right: -6, top: -12, width: 36, height: 36, borderRadius: 18, boxSizing: "border-box", border: `3px solid ${C.panel}`, background: RED, color: "#fff", fontFamily: FONT, fontWeight: 700, fontSize: 17, lineHeight: "30px", textAlign: "center", transform: `scale(${bump})` }}>{count}</div>
        </div>
      )}
    </div>
  );
};

/** S5g: la Roggia delega su WhatsApp con il flusso scritto vero (messaggio, scheda «Segna disponibile» ricorrente, «Sì»). */
export const WaDelegation: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const r = tl.roggiaRec;
  const rc = TEXT.roggiaRec;
  if (t < r.msg) return null;
  const ap = appearStyle(t, r.msg);
  const propose = t >= r.propose;
  const yes = t >= r.yes;
  const pa = appearStyle(t, r.propose);
  const ya = appearStyle(t, r.yes);
  const bubble: React.CSSProperties = { marginLeft: "auto", maxWidth: 270, boxSizing: "border-box", padding: "8px 14px", borderRadius: 16, borderBottomRightRadius: 4, background: C.lime, color: C.primary, fontWeight: 700, fontSize: 17, lineHeight: 1.3 };
  const btn: React.CSSProperties = { height: 34, borderRadius: 17, boxSizing: "border-box", border: `1.5px solid ${C.primary}`, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 15, color: C.primary, opacity: yes ? 0.4 : 1 };
  return (
    <div style={{ position: "absolute", left: 1436, top: NODE.mWa.y, width: 348, height: 232, transform: "translateY(-50%)" }}>
      <div style={{ ...ap, position: "relative", height: 232, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 20, padding: 16, boxSizing: "border-box", fontFamily: FONT, color: C.text }}>
        <div style={{ height: 28, display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ width: 22, height: 22 }}>
            <ChannelGlyph kind="wa" size={22} />
          </div>
          <span style={{ fontSize: 16, fontWeight: 700, color: C.text2 }}>WhatsApp</span>
          <span style={{ fontSize: 14, color: C.text2 }}>{TEXT.check.head}</span>
        </div>
        {!propose && <div style={{ ...bubble, marginTop: 24 }}>{rc.message}</div>}
        {propose && (
          <div style={{ opacity: pa.opacity as number, transform: pa.transform }}>
            <div style={{ marginTop: 8, background: "#f3f5ec", border: `1px solid ${C.line}`, borderRadius: 14, padding: "10px 12px" }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{rc.cardTitle}</div>
              <div style={{ fontSize: 14.5, lineHeight: 1.3, color: C.text2, marginTop: 4 }}>{rc.rule}</div>
            </div>
            <div style={{ marginTop: 8, display: "flex", gap: 10 }}>
              <div style={{ ...btn, width: 196 }}>{rc.confirm}</div>
              <div style={{ ...btn, width: 96 }}>{rc.cancel}</div>
            </div>
          </div>
        )}
        {yes && (
          <div style={{ position: "absolute", right: 16, bottom: 14, opacity: ya.opacity as number, transform: ya.transform }}>
            <div style={{ ...bubble, padding: "6px 18px" }}>{rc.yes}</div>
          </div>
        )}
      </div>
    </div>
  );
};
