// Clip del tutorial del giocatore (#64). Ogni scena è una funzione del tempo `t` (s) guidata da una mini-timeline propria.
import React, { useLayoutEffect, useRef, useState } from "react";
import { useDelayRender } from "remotion";
import { Screen } from "../../../web/src/components/Screen/Screen";
import { AppHeader } from "../../../web/src/components/AppHeader/AppHeader";
import { ChatFormTabs } from "../../../web/src/components/ChatFormTabs/ChatFormTabs";
import { Composer } from "../../../web/src/components/Composer/Composer";
import { ChatBubble } from "../../../web/src/components/ChatBubble/ChatBubble";
import { ResultCard } from "../../../web/src/components/ResultCard/ResultCard";
import { StructureList, type StructureListItem } from "../../../web/src/components/StructureList/StructureList";
import { CheckField } from "../../../web/src/components/CheckField/CheckField";
import { ActionButton } from "../../../web/src/components/ActionButton/ActionButton";
import { InfoTip } from "../../../web/src/components/InfoTip/InfoTip";
import { InfoNote } from "../../../web/src/components/InfoNote/InfoNote";
import { ChatEmptyState } from "../../../web/src/components/ChatEmptyState/ChatEmptyState";
import { Icon } from "../../../web/src/components/Icon/Icon";
import { BackLink } from "../../../web/src/components/BackLink/BackLink";
import ledgerUrl from "../../../web/src/assets/ledger.webp";
import { useBrandVars, useCopy } from "../../../web/src/lib/useCopy";
import { ChannelGlyph } from "../components/Actors";
import rc from "../../../web/src/components/ResultCard/ResultCard.module.css";
import styles from "../../../web/src/core/chat/Chat.module.css";
import ps from "../../../web/src/core/chat/PinnedStatus.module.css";
import toastCss from "../../../web/src/components/Toast/Toast.module.css";
import grid from "../../../web/src/components/CalendarGrid/CalendarGrid.module.css";
import cal from "../../../web/src/pages/player/StructureCalendar.module.css";
import form from "../../../web/src/pages/player/Form.module.css";
import page from "../../../web/src/pages/Page.module.css";
import { TEXT } from "../script-common";
import { FPS, appearStyle, clamp, easeInOut, easeOut } from "../anim";
import { DOTS_S } from "../script-common";
import { Pressable, Tap, TapAt, Thinking, typedText, centerOf, type Clip } from "./kit";

const noop = () => undefined;
const cx = (...a: (string | false | undefined)[]) => a.filter(Boolean).join(" ");
const T = TEXT;

/** Sfondo del punto di arrivo: aspetta il caricamento dell'immagine del registro. */
const useImage = (src: string) => {
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("img"));
  React.useEffect(() => {
    const img = new Image();
    const done = () => continueRender(handle);
    img.onload = done;
    img.onerror = done;
    img.src = src;
  }, [src, continueRender, handle]);
};

/** Intestazione dei clip: solo le linguette Chat / Calendario (senza logo, per dare spazio). */
const TabsHeader: React.FC = () => (
  <div style={{ padding: "var(--space-3) var(--gutter) var(--space-2)" }}>
    <ChatFormTabs />
  </div>
);

// ------------------------------------------------------------------ 1. chiedi (7 s)
const Chiedi: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  useImage(ledgerUrl);
  const send = 3.1;
  const typed = t < send ? typedText(T.player, t, 0.7, 2.7) : "";
  const empty = 1 - clamp((t - send) / (6 / FPS));
  const thinkAt = 3.6;
  const replyAt = thinkAt + DOTS_S;
  return (
    <Screen composer={<Composer key={typed} initialText={typed} placeholder={T.composerPlaceholder} />}>
      <>
        {empty > 0 && (
          <div style={{ position: "absolute", inset: 0, bottom: 70, zIndex: 2, display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 var(--gutter)", opacity: empty }}>
            <ChatEmptyState visible eyebrow={copy("player.home.emptyEyebrow")} title={copy("player.home.emptyTitle")} lede={copy("player.home.emptyLede")} />
          </div>
        )}
        <div className={styles.thread}>
          {t >= send && <div style={appearStyle(t, send)}><ChatBubble from="player">{T.player}</ChatBubble></div>}
          {t >= thinkAt && t < replyAt && <Thinking t={t} />}
          {t >= replyAt && <div style={appearStyle(t, replyAt)}><ChatBubble from="agent">{T.joker1}</ChatBubble></div>}
        </div>
      </>
    </Screen>
  );
};

// ------------------------------------------------------------------ 2. campi (8 s)
const SLIDE_OFFSET = [0, 0.45];
const Slide: React.FC<{ i: number; t: number; children: React.ReactNode }> = ({ i, t, children }) => {
  const p = ((t + SLIDE_OFFSET[i]) % 1.9) / 1.9;
  const k = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  return (
    <div style={{ ["--slide" as string]: `${-110 + 390 * k}%` }}>
      <style>{`.${rc.contactTrack} > span { transform: translateX(var(--slide, -110%)) !important; }`}</style>
      {children}
    </div>
  );
};

const Campi: React.FC<{ t: number }> = ({ t }) => {
  const s = T.summary;
  const tapT = 3.9;
  const [items] = useState<StructureListItem[]>(s.structures.map((x, i) => ({ id: `s${i}`, title: x.name, meta: x.meta, visual: { footballType: 5 }, checked: i < 2 })));
  const block = useRef<HTMLElement>(null);
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    if (block.current) setH(block.current.offsetHeight);
  }, []);
  const k = easeInOut(clamp((t - 4.5) / 0.7));
  const press = t < tapT || t > tapT + 0.25 ? 1 : 0.96;
  const sentAt = 5.0;
  const callAt = 6.2;
  return (
    <Screen>
      <div style={{ transform: `translateY(${-k * (h + 4)}px)` }}>
        <section ref={block} className={styles.block}>
          <h3 className={styles.title}>
            {s.title}
            <InfoTip title={s.title}>{s.hint}</InfoTip>
          </h3>
          <p className={styles.subtitle}>{s.subtitle}</p>
          <StructureList items={items} onChange={noop} labels={{ first: s.firstLabel, other: s.otherLabel, excluded: s.excludedLabel }} />
          <CheckField checked onChange={noop} label={s.auto} />
          <div className={styles.actions}>
            <Pressable t={t} at={[tapT]} block style={{ transform: `scale(${press})` }}>
              <ActionButton>{s.button}</ActionButton>
            </Pressable>
          </div>
        </section>
        <div className={styles.thread} style={{ marginTop: 20 }}>
          {t >= sentAt - 0.1 && (
            <>
              <div style={appearStyle(t, sentAt)}>
                <Slide i={0} t={t}>
                  <ResultCard state="pending" title={T.results[0].name} field={T.format} visual={{ footballType: 5 }} progress={{ label: t >= callAt ? T.progress.calling : T.progress.sending }} />
                </Slide>
              </div>
              <div style={appearStyle(t, sentAt + 0.25)}>
                <Slide i={1} t={t}>
                  <ResultCard state="pending" title={T.results[1].name} field={T.format} visual={{ footballType: 5 }} progress={{ label: t >= callAt + 0.3 ? T.progress.sent : T.progress.sending }} />
                </Slide>
              </div>
            </>
          )}
        </div>
      </div>
    </Screen>
  );
};

// ------------------------------------------------------------------ 3. modalita (8 s)
const Half: React.FC<{ t: number; at: number; pick: 0 | 1; result: number; children: React.ReactNode; top?: boolean }> = ({ t, at, pick, result, children, top }) => {
  const chosen = t >= at + 0.4;
  return (
    <div style={{ height: VH_HALF / 0.7, padding: "0 var(--gutter)", boxSizing: "border-box", display: "flex", flexDirection: "column", justifyContent: "center", gap: 10, borderBottom: top ? "1px solid var(--color-rule)" : undefined, zoom: 0.7, overflow: "hidden" }}>
      <div role="radiogroup" style={{ display: "flex", gap: 8 }}>
        {["Automatica", "Scelta manuale"].map((label, i) => (
          <Pressable key={label} t={t} at={i === pick ? [at] : []} block style={{ flex: 1 }}>
            <ActionButton variant="radio" selected={chosen && i === pick}>
              {label}
            </ActionButton>
          </Pressable>
        ))}
      </div>
      {t >= result - 0.05 && <div style={appearStyle(t, result)}>{children}</div>}
    </div>
  );
};
const VH_HALF = 244;
const Modalita: React.FC<{ t: number }> = ({ t }) => (
  <div style={{ width: "100%", height: "100%", background: "var(--color-bg)", overflow: "hidden" }}>
    <Half t={t} at={0.6} pick={0} result={1.8} top>
      <ResultCard state="booked" title={T.results[1].name} field={T.format} price="€ 55" visual={{ footballType: 5 }} />
    </Half>
    <Half t={t} at={3.8} pick={1} result={5.2}>
      <ResultCard state="available" title={T.results[1].name} field={T.format} price="€ 55" visual={{ footballType: 5 }}>
        <Pressable t={t} at={[]} block>
          <ActionButton size="sm">{useCopy()("action.si-prenota")}</ActionButton>
        </Pressable>
        <ActionButton size="sm" variant="secondary">
          {useCopy()("action.no-continua")}
        </ActionButton>
      </ResultCard>
    </Half>
  </div>
);

// ------------------------------------------------------------------ 4. segui (7 s)
const Segui: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const open = t >= 1.6 && t < 5.2;
  const booked = t >= 3.9;
  const state = booked ? "booked" : "available";
  const title = "Polisportiva Tre Pioppi · gio 21:00–22:30";
  const toast = t >= 4.2 && t < 6.4 ? easeOut(clamp((t - 4.2) / 0.2)) * clamp((6.4 - t) / 0.2) : 0;
  const bar = (
    <div className={ps.stack}>
      <section className={ps.pinned} data-open={open}>
        <Pressable t={t} at={[1.5]} block>
          <button type="button" className={ps.bar} data-state={state} aria-expanded={open}>
            <span className={ps.text}>
              <span className={ps.eyebrow}>{copy(booked ? "result.status.booked" : "result.status.available")}</span>
              <span className={ps.title}>{title}</span>
            </span>
            <span className={ps.chevron}>
              <Icon name="chevron-down" />
            </span>
          </button>
        </Pressable>
        {open && (
          <div className={ps.panel}>
            {booked ? (
              <ResultCard state="booked" title={T.results[0].name} field="Campo B" dateTime="Giovedì · 21:00–22:30" price="€ 60" visual={{ footballType: 5 }} />
            ) : (
              <>
                <ResultCard state="available" title={T.results[0].name} field="Campo B" dateTime="Giovedì · 21:00–22:30" price="€ 60" visual={{ footballType: 5 }}>
                  <Pressable t={t} at={[3.7]} block>
                    <ActionButton>{copy("action.si-prenota")}</ActionButton>
                  </Pressable>
                  <ActionButton variant="secondary">{copy("action.no-continua")}</ActionButton>
                </ResultCard>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
  return (
    <>
      <Screen header={<div style={{ height: 12 }} />} pinned={bar}>
        <div className={styles.thread}>
          <ChatBubble from="player">{T.player}</ChatBubble>
          <ChatBubble from="agent">{T.joker2}</ChatBubble>
        </div>
      </Screen>
      {toast > 0 && (
        <div style={{ position: "absolute", left: "var(--gutter)", right: "var(--gutter)", bottom: 16, zIndex: 40, opacity: toast, transform: `translateY(${(1 - toast) * 12}px)` }}>
          <div className={toastCss.toast}>
            <span className={toastCss.message}>{copy("result.simultaneous.ci-vediamo-in-campo")}</span>
            <span className={toastCss.close}>
              <span className={toastCss.glyph}>
                <Icon name="close" />
              </span>
            </span>
          </div>
        </div>
      )}
    </>
  );
};

// ------------------------------------------------------------------ 5. calendario (6 s)
const DAYS = [
  ["Lun", 11],
  ["Mar", 12],
  ["Mer", 13],
  ["Gio", 14],
  ["Ven", 15],
  ["Sab", 16],
  ["Dom", 17],
] as const;
const CHIPS: { time: string; s: "available" | "ask" | "busy" }[] = [
  { time: "18:00", s: "busy" },
  { time: "19:30", s: "ask" },
  { time: "20:00", s: "available" },
  { time: "21:00", s: "available" },
  { time: "22:30", s: "ask" },
];
const GLYPH = { available: "✓", ask: "?", busy: "×" } as const;
const Calendario: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const pick = t >= 3.6;
  const day = 3;
  return (
    <Screen header={<TabsHeader />}>
      <h1 className={form.srOnly}>Calendario</h1>
      <div className={cal.stack}>
        <section className={cal.stack}>
          <p className={styles.title} style={{ margin: 0 }}>Centro Sportivo La Roggia</p>
          <div className={cal.nav}>
            <ActionButton variant="tertiary" aria-label="prev" disabled>
              <span className={cal.navIcon}>
                <Icon name="chevron-left" />
              </span>
            </ActionButton>
            <p className={cal.navLabel}>11 gen – 17 gen</p>
            <ActionButton variant="tertiary" aria-label="next">
              <span className={cal.navIcon}>
                <Icon name="chevron-right" />
              </span>
            </ActionButton>
          </div>
          <div className={cal.days}>
            {DAYS.map(([w, n], i) => (
              <button key={w} type="button" className={cx(grid.colHeadBtn, cal.day)} aria-pressed={i === day}>
                <span className={cx(grid.colHeadLabel, cal.dayLabel)}>
                  <span className={cal.weekday}>{w}</span>
                  <span className={cal.number}>{n}</span>
                </span>
                {i !== 1 && <span className={cal.dot} />}
              </button>
            ))}
          </div>
          <ul className={grid.legend}>
            <li className={cx(grid.legendItem, grid.open)}>{copy("calendar.legend.open")}</li>
            <li className={cx(grid.legendItem, grid.unknown)}>{copy("player.calendar.legend.ask")}</li>
            <li className={cx(grid.legendItem, cal.busy)}>{copy("player.calendar.legend.busy")}</li>
          </ul>
          <div className={cal.chipsWrap}>
            <div className={cal.chips}>
              {CHIPS.map((c) => (
                <span key={c.time} style={{ position: "relative", display: "contents" }}>
                  <button type="button" className={cx(cal.chip, c.s === "available" && cx(grid.open, cal.openChip), c.s === "ask" && grid.unknown, c.s === "busy" && cal.busy)} style={c.time === "21:00" && pick ? { outline: "3px solid var(--color-primary)", outlineOffset: 2 } : undefined}>
                    <span className={cal.chipText}>{c.time}</span>
                    <span className={cal.glyph}>{GLYPH[c.s]}</span>
                  </button>
                </span>
              ))}
            </div>
          </div>
        </section>
      </div>
      <ChipTap t={t} />
    </Screen>
  );
};
/** Tocco sul chip delle 21:00 (misurato nel DOM). */
const ChipTap: React.FC<{ t: number }> = ({ t }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const root = ref.current?.closest(".app-fit") as HTMLElement | null;
    const chip = Array.from(root?.querySelectorAll("button") ?? []).find((b) => b.textContent?.startsWith("21:00"));
    setPos(centerOf(root, chip));
  }, []);
  return (
    <span ref={ref} style={{ position: "absolute" }}>
      {pos && <TapAt t={t} at={3.5} x={pos.x} y={pos.y} size={52} />}
    </span>
  );
};

// ------------------------------------------------------------------ 6. canali (10 s)
const ChannelCard: React.FC<{ title: string; status: string; primary?: boolean; button?: string; secondary?: boolean; tap?: number; t: number }> = ({ title, status, primary, button, secondary, tap, t }) => {
  const copy = useCopy();
  return (
    <section className={form.channelCard}>
      <h2 className={form.cardTitle}>{title}</h2>
      <p className={form.status}>{status}</p>
      {primary && <p className={form.status}>{copy("account.canale-principale")}</p>}
      {button && (
        <Pressable t={t} at={tap === undefined ? [] : [tap]} block>
          <ActionButton variant={secondary ? "tertiary" : undefined}>{button}</ActionButton>
        </Pressable>
      )}
    </section>
  );
};
/** Le sequenze di testo: nel clip «Prima di partire» è il riepilogo dei canali di testo (search_confirm in server/src/agent/widgets.ts). */
const RECAP = [
  "Prima di partire: Giovedì 14 gennaio · 21:00–22:30 · Calcetto 5 · 90 minuti",
  "• Polisportiva Tre Pioppi (Prima preferenza effettiva · 2 campi · € 60)",
  "• Centro Sportivo La Roggia (Alternativa · 1 campo · € 55)",
  "La prenotazione avverrà in automatico. Va bene?",
  "Dimmi sì e parto. Se preferisci scegliere tu, scrivimi «manuale».",
].join("\n");
const BOOKED = ["Campo prenotato! #CC-7K4M", "Polisportiva Tre Pioppi · Campo B, giovedì 14 gennaio alle 21:00 (fino alle 22:30)", "Buona partita!"].join("\n");

const Canali: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const { agentName } = useBrandVars();
  const linked = t >= 1.3;
  const primaryTg = t >= 2.3;
  const toChat = easeInOut(clamp((t - 2.8) / 0.4));
  const MSG = "Calcetto giovedì alle 21, vicino a Novara";
  const send1 = 4.3;
  const think1 = 4.4;
  const reply1 = 4.9;
  const send2 = 7.1;
  const think2 = 7.3;
  const reply2 = 7.9;
  const typed = t < send1 ? typedText(MSG, t, 3.3, 4.2) : t >= 6.6 && t < send2 ? typedText("Sì", t, 6.6, 6.9) : "";
  const threadRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = threadRef.current?.closest("main");
    if (main) main.scrollTop = main.scrollHeight;
  });
  return (
    <>
      <Screen>
        <BackLink to="/account">{copy("account.back")}</BackLink>
        <section>
          <p className={page.heading}>{copy("account.le-tue-comunicazioni")}</p>
          <h1 className={page.title}>{copy("account.il-tuo-agente-dove-vuoi-tu")}</h1>
          <p className={page.lede}>{copy("account.scegli-il-tuo-canale-preferito-per-g")}</p>
        </section>
        <div className={form.form}>
          <ChannelCard title={copy("account.whatsapp")} status={copy("account.da-collegare")} button={copy("channels.linkWhatsapp")} t={t} />
          <ChannelCard title={copy("account.telegram")} status={linked ? copy("account.collegato") : copy("account.da-collegare")} primary={primaryTg} button={primaryTg ? undefined : linked ? copy("account.usa-come-principale") : copy("account.collega-telegram")} secondary={linked} tap={linked ? 2.0 : 1.0} t={t} />
          <ChannelCard title={copy("account.email")} status={copy("account.collegato")} primary={!primaryTg} button={primaryTg ? copy("account.usa-come-principale") : undefined} secondary t={t} />
        </div>
      </Screen>
      {toChat > 0 && (
        <div className="tut-chat" style={{ position: "absolute", inset: 0, zIndex: 20, opacity: toChat, background: "var(--color-bg)" }}>
          <style>{`.tut-chat > div:nth-child(2) { height: 100% !important; }`}</style>
          <Screen
            header={
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "var(--space-3) var(--gutter)", borderBottom: "1px solid var(--color-rule)" }}>
                <span style={{ fontWeight: 700, fontSize: 18, flex: 1 }}>{agentName}</span>
                <ChannelGlyph kind="wa" size={24} />
                <ChannelGlyph kind="tg" size={24} />
              </div>
            }
            composer={<Composer key={typed} initialText={typed} placeholder={T.composerPlaceholder} />}
          >
            <div className={styles.thread} ref={threadRef}>
              {t >= send1 && <div style={appearStyle(t, send1)}><ChatBubble from="player">{MSG}</ChatBubble></div>}
              {t >= think1 && t < reply1 && <Thinking t={t} />}
              {t >= reply1 && <div style={appearStyle(t, reply1)}><ChatBubble from="agent"><span style={{ whiteSpace: "pre-line" }}>{RECAP}</span></ChatBubble></div>}
              {t >= send2 && <div style={appearStyle(t, send2)}><ChatBubble from="player">Sì</ChatBubble></div>}
              {t >= think2 && t < reply2 && <Thinking t={t} />}
              {t >= reply2 && <div style={appearStyle(t, reply2)}><ChatBubble from="agent"><span style={{ whiteSpace: "pre-line" }}>{BOOKED}</span></ChatBubble></div>}
            </div>
          </Screen>
        </div>
      )}
    </>
  );
};

// ------------------------------------------------------------------ 7. verifiche (immagine ferma)
const Step: React.FC<{ n: number; title: string; sub: string }> = ({ n, title, sub }) => (
  <section className={`${form.step} ${form.done}`}>
    <div className={form.stepHead}>
      <span className={form.stepNumber}>{n}</span>
      <div>
        <h2 className={form.stepTitle}>{title}</h2>
        <p className={form.stepSub}>{sub}</p>
      </div>
    </div>
  </section>
);
const Verifiche: React.FC<{ t: number }> = () => {
  const copy = useCopy();
  return (
    <Screen>
      <BackLink to="/account">{copy("account.back")}</BackLink>
      <h1 className={page.title}>{copy("register.verifica-il-tuo-profilo")}</h1>
      <div className={form.steps}>
        <Step n={1} title={copy("register.email-verificata")} sub={copy("register.inserisci-il-codice-ricevuto")} />
        <Step n={2} title={copy("verify.phoneVerified")} sub={copy("register.inserisci-il-codice-ricevuto")} />
        <Step n={3} title={copy("verify.identityVerified")} sub={copy("register.completa-spid-o-cie")} />
      </div>
    </Screen>
  );
};

export const GIOCATORE: Clip[] = [
  { series: "giocatore", nn: "01", id: "chiedi", dur: 7, poster: 5.8, path: "/prenota", Scene: Chiedi },
  { series: "giocatore", nn: "02", id: "campi", dur: 8, poster: 2.6, path: "/prenota", Scene: Campi },
  { series: "giocatore", nn: "03", id: "modalita", dur: 8, poster: 7.2, path: "/prenota", Scene: Modalita },
  { series: "giocatore", nn: "04", id: "segui", dur: 7, poster: 2.6, path: "/prenota", Scene: Segui },
  { series: "giocatore", nn: "05", id: "calendario", dur: 6, poster: 4.4, path: "/prenota/calendario", Scene: Calendario },
  { series: "giocatore", nn: "06", id: "canali", dur: 10, poster: 8.6, path: "/prenota", Scene: Canali },
  { series: "giocatore", nn: "07", id: "verifiche", dur: 0, poster: 0, path: "/account/verifiche", Scene: Verifiche },
];
