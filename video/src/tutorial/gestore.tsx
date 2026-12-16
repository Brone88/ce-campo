// Clip del tutorial del gestore (#64): calendario e chat reali della PWA, guidati da una mini-timeline per clip.
import React, { useLayoutEffect, useRef, useState } from "react";
import { useDelayRender } from "remotion";
import { C, FONT } from "../theme";
import { FPS, clamp, easeInOut, easeOut, appearStyle } from "../anim";
import { Screen } from "../../../web/src/components/Screen/Screen";
import { AppHeader } from "../../../web/src/components/AppHeader/AppHeader";
import { Bell } from "../../../web/src/components/Bell/Bell";
import { Composer } from "../../../web/src/components/Composer/Composer";
import { ChatBubble } from "../../../web/src/components/ChatBubble/ChatBubble";
import { ActionButton } from "../../../web/src/components/ActionButton/ActionButton";
import { Icon } from "../../../web/src/components/Icon/Icon";
import { Row } from "../../../web/src/components/Row/Row";
import { ResultCard } from "../../../web/src/components/ResultCard/ResultCard";
import { CalendarCells, slotKey, type CellBlock } from "../../../web/src/components/CalendarCells/CalendarCells";
import { SelectionBar } from "../../../web/src/pages/gestore/SelectionBar";
import { formatMonthDay } from "../../../web/src/pages/gestore/time";
import { BackLink } from "../../../web/src/components/BackLink/BackLink";
import { InfoTip } from "../../../web/src/components/InfoTip/InfoTip";
import { Handset } from "../components/Actors";
import { useBrandVars, useCopy } from "../../../web/src/lib/useCopy";
import g from "../../../web/src/pages/gestore/Gestore.module.css";
import page from "../../../web/src/pages/Page.module.css";
import dlg from "../../../web/src/components/Dialog/Dialog.module.css";
import toastCss from "../../../web/src/components/Toast/Toast.module.css";
import styles from "../../../web/src/core/chat/Chat.module.css";
import { Pressable, TapAt, Thinking, typedText, centerOf, type Clip } from "./kit";

const NO_SET: ReadonlySet<string> = new Set();
const noop = () => undefined;
type State = "unknown" | "open" | "service" | "external" | "move" | "closed" | "conflict";

// ------------------------------------------------------------------ calendario (date vere del 2027, come i promo)
const EXTENT = { from: 1080, to: 1380 }; // 18:00–23:00
const ROWS = 10;
const MONDAY = "2027-01-11"; // settimana 11–17 gennaio
const WEEK = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];
const dayIso = (d: number) => new Date(Date.UTC(2027, 0, 11 + d)).toISOString().slice(0, 10);
const hhmmOf = (row: number) => {
  const m = EXTENT.from + 30 * (row - 1);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const GIO = 3;
const columns = Array.from({ length: 7 }, (_, d) => ({ id: dayIso(d), label: `${WEEK[d]} ${11 + d}`, name: `${WEEK[d]} ${11 + d}` }));

export interface Ev {
  day: number;
  row: number;
  rows: number;
  state: State;
}
/** Eventi già presenti, uguali in tutti i clip: il calendario non sembra vuoto. */
const BASE: Ev[] = [
  { day: 1, row: 3, rows: 3, state: "service" },
  { day: 2, row: 1, rows: 2, state: "external" },
  { day: 4, row: 4, rows: 3, state: "service" },
  { day: 5, row: 1, rows: 3, state: "open" },
  { day: 6, row: 5, rows: 2, state: "closed" },
];
export const key = (d: number, r: number) => slotKey(dayIso(d), hhmmOf(r));

function blocksOf(events: Ev[]): CellBlock[] {
  const out: CellBlock[] = [];
  for (let d = 0; d < 7; d++) {
    const evs = events.filter((e) => e.day === d);
    for (let row = 1; row <= ROWS; row++) {
      const ev = evs.find((e) => e.row <= row && row < e.row + e.rows);
      const start = EXTENT.from + 30 * (row - 1);
      if (ev && ev.state !== "unknown" && ev.state !== "open") {
        if (row !== ev.row) continue;
        out.push({ key: key(d, row), day: dayIso(d), row, rows: ev.rows, state: ev.state, times: { start, end: start + 30 * ev.rows } });
      } else {
        out.push({ key: key(d, row), day: dayIso(d), row, rows: 1, state: ev?.state === "open" ? "open" : "unknown", times: { start, end: start + 30 } });
      }
    }
  }
  return out;
}

interface Geo {
  cols: { x: number; w: number }[];
  top: number;
  h: number;
}
function useGeo(): [React.RefObject<HTMLDivElement | null>, Geo | null] {
  const ref = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("calendar geometry"));
  useLayoutEffect(() => {
    if (geo) return;
    const root = ref.current;
    if (!root) return;
    const days = Array.from(root.querySelectorAll<HTMLElement>("[data-day]"));
    if (days.length === 7) {
      const base = (root.closest(".app-fit") ?? root.ownerDocument.body).getBoundingClientRect();
      const rects = days.map((d) => d.getBoundingClientRect());
      setGeo({ cols: rects.map((r) => ({ x: r.left - base.left, w: r.width })), top: rects[0].top - base.top, h: rects[0].height });
      continueRender(handle);
    }
  });
  return [ref, geo];
}

const pill = (bg: string, fg: string): React.CSSProperties => ({ background: bg, color: fg, fontFamily: FONT, fontWeight: 700, fontSize: 12, lineHeight: "16px", padding: "4px 10px", borderRadius: 12, whiteSpace: "nowrap" });
/** Cartellino di scena sopra la cella (punta verso la cella). */
const CellTag: React.FC<{ geo: Geo; day: number; row: number; rows: number; text: string; below?: boolean; t: number; at: number; scroll?: number }> = ({ geo, day, row, rows, text, below, t, at, scroll = 0 }) => {
  const k = easeOut(clamp((t - at) / (6 / FPS)));
  const cx = geo.cols[day].x + geo.cols[day].w / 2;
  const cellTop = geo.top - scroll + ((row - 1) * geo.h) / ROWS;
  const w = 190;
  const left = clamp(cx - w / 2, geo.cols[0].x, geo.cols[6].x + geo.cols[6].w - w);
  const tipX = clamp(cx - left, 14, w - 14);
  const tip = below ? { borderBottom: `7px solid ${C.primary}` } : { borderTop: `7px solid ${C.primary}` };
  return (
    <div style={{ position: "absolute", left, top: below ? cellTop + (rows * geo.h) / ROWS + 2 : cellTop - 8, width: w, transform: `${below ? "" : "translateY(-100%) "}translateY(${(1 - k) * 8}px)`, opacity: k, zIndex: 20, pointerEvents: "none" }}>
      {below && <div style={{ position: "relative", height: 7 }}><div style={{ position: "absolute", left: tipX - 7, top: 0, width: 0, height: 0, borderLeft: "7px solid transparent", borderRight: "7px solid transparent", ...tip }} /></div>}
      <div style={{ ...pill(C.primary, "#fff"), textAlign: "center", width: w, boxSizing: "border-box" }}>{text}</div>
      {!below && <div style={{ position: "relative", height: 7 }}><div style={{ position: "absolute", left: tipX - 7, top: 0, width: 0, height: 0, borderLeft: "7px solid transparent", borderRight: "7px solid transparent", ...tip }} /></div>}
    </div>
  );
};

interface CalProps {
  t: number;
  events: Ev[];
  selected?: ReadonlySet<string>;
  header?: React.ReactNode;
  bottom?: React.ReactNode;
  /** Scorrimento verticale del corpo (px). */
  scroll?: number;
  /** Livelli sopra lo schermo: ricevono la geometria della griglia. */
  overlay?: (geo: Geo | null, root: React.RefObject<HTMLDivElement | null>) => React.ReactNode;
}
/** Il corpo scorre sotto barra della settimana e legenda: restano intestazione dei giorni e orari. */
const BASE_SCROLL = 145;
const Cal: React.FC<CalProps> = ({ t, events, selected = NO_SET, header, bottom, scroll = 0, overlay }) => {
  const copy = useCopy();
  const [gridRef, geo] = useGeo();
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = root.current?.querySelector("main");
    if (main) main.scrollTop = BASE_SCROLL + scroll;
  });
  return (
    <div ref={root} className="tut-cal" style={{ position: "absolute", inset: 0 }}>
      <style>{`.tut-cal > div:nth-child(2) { height: 100% !important; }`}</style>
      <Screen header={header} composer={bottom}>
        <div className={g.calendar} style={{ zoom: 0.9 }}>
          <div className={g.calMain}>
            <div className={g.toolbar}>
              <div className={g.nav}>
                <ActionButton variant="tertiary" aria-label={copy("gestore.prevLabel")}>
                  <span className={g.navIcon}>
                    <Icon name="chevron-left" />
                  </span>
                </ActionButton>
                <p className={g.navLabel}>{`${formatMonthDay(MONDAY)} – ${formatMonthDay(dayIso(6))}`}</p>
                <ActionButton variant="tertiary" aria-label={copy("gestore.nextLabel")}>
                  <span className={g.navIcon}>
                    <Icon name="chevron-right" />
                  </span>
                </ActionButton>
              </div>
              <ActionButton variant="tertiary" block={false}>
                {copy("gestore.today")}
              </ActionButton>
            </div>
            <div ref={gridRef}>
              <CalendarCells columns={columns} blocks={blocksOf(events)} extent={EXTENT} selected={selected} onSelectionChange={noop} selectedColumns={NO_SET} onColumnToggle={noop} disabledColumns={NO_SET} excludedKeys={NO_SET} endedKeys={NO_SET} onColumnCellToggle={noop} />
            </div>
          </div>
        </div>
      </Screen>
      {overlay?.(geo && { ...geo, top: geo.top - BASE_SCROLL - scroll }, root)}
    </div>
  );
};

const Toast: React.FC<{ t: number; at: number; to: number; text: string; top?: number }> = ({ t, at, to, text, top = 10 }) => {
  if (t < at || t >= to) return null;
  const k = easeOut(clamp((t - at) / (6 / FPS))) * clamp((to - t) / (6 / FPS));
  return (
    <div style={{ position: "absolute", left: "var(--gutter)", right: "var(--gutter)", top, zIndex: 40, opacity: k, transform: `translateY(${(1 - k) * 12}px)` }}>
      <div className={toastCss.toast}>
        <span className={toastCss.message}>{text}</span>
        <span className={toastCss.close}>
          <span className={toastCss.glyph}>
            <Icon name="close" />
          </span>
        </span>
      </div>
    </div>
  );
};

/** Barra di selezione in fondo: i pulsanti si trovano nel DOM per posizionare il tocco. */
const Bar: React.FC<{ duration: string }> = ({ duration }) => {
  const copy = useCopy();
  return (
    <div style={{ padding: "0 var(--gutter)" }}>
      <SelectionBar lines={[copy("calendar.selection.duration", { duration })]} openId="open" canOpen opening={false} onOpen={noop} canClose onClose={noop} canExternal onExternal={noop} viewHref={null} onClear={noop} />
    </div>
  );
};


/** Tocco su un pulsante della barra (indice 0 «Segna disponibile», 2 «Registra occupazione esterna»). */
const BarTap: React.FC<{ t: number; at: number; which: number; rootRef: React.RefObject<HTMLDivElement | null>; on: boolean }> = ({ t, at, which, rootRef, on }) => {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!on) return;
    const area = rootRef.current?.closest(".app-fit") as HTMLElement | null;
    const btns = rootRef.current?.querySelectorAll('[role="region"] button') ?? [];
    // [0] = chiudi selezione (X), poi Segna disponibile, Segna chiuso, Registra occupazione esterna
    const el = btns[which + 1];
    const p = centerOf(area, el);
    if (p && (!pos || Math.abs(pos.x - p.x) > 0.5 || Math.abs(pos.y - p.y) > 0.5)) setPos(p);
  });
  return pos ? <TapAt t={t} at={at} x={pos.x} y={pos.y} size={52} /> : null;
};

/** Selezione col dito: rettangolo di celle che cresce da (d0,r0) a (d1,r1) tra `from` e `to`. */
function dragState(t: number, from: number, to: number, d0: number, r0: number, d1: number, r1: number) {
  const p = easeInOut(clamp((t - from) / (to - from)));
  const dc = t >= to ? d1 : d0 + Math.round(p * (d1 - d0));
  const rc = t >= to ? r1 : r0 + Math.round(p * (r1 - r0));
  const set = new Set<string>();
  if (t >= from) for (let d = d0; d <= dc; d++) for (let r = r0; r <= rc; r++) set.add(key(d, r));
  return { set, dc, rc, dragging: t >= from && t < to };
}
const Finger: React.FC<{ geo: Geo; d: number; r: number; scroll?: number }> = ({ geo, d, r, scroll = 0 }) => (
  <span style={{ position: "absolute", left: geo.cols[d].x + geo.cols[d].w / 2 - 20, top: geo.top - scroll + ((r - 0.5) * geo.h) / ROWS - 20, width: 40, height: 40, borderRadius: 20, background: "rgba(18,60,46,0.3)", border: "2px solid rgba(18,60,46,0.55)", zIndex: 26 }} />
);

const STRUCTURE = "Centro Sportivo La Roggia · Campo 1";
const without = (events: Ev[], d: number, r: number) => events.filter((e) => !(e.day === d && e.row === r));

// ------------------------------------------------------------------ 1. verifica (7 s)
const Verifica: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const openAt = 0.9;
  const tapAt = 3.0;
  const closeAt = 3.4;
  const answered = t >= 3.6;
  const events: Ev[] = [...BASE, { day: GIO, row: 7, rows: 3, state: answered ? "open" : "unknown" }];
  const k = easeOut(clamp((t - openAt) / (6 / FPS)));
  const out = clamp((closeAt - t) / (3 / FPS));
  return (
    <>
      <Cal t={t} events={events} />
      {t >= openAt && t < closeAt && (
        <div style={{ position: "absolute", inset: 0, zIndex: 30, background: "rgb(21 53 43 / 55%)", opacity: k * out }}>
          <div className={dlg.dialog} style={{ position: "absolute", left: "var(--gutter)", top: "50%", transform: `translateY(-50%) translateY(${(1 - k) * 18}px)`, width: "calc(100% - 2 * var(--gutter))" }}>
            <p className={dlg.eyebrow}>{copy("gestore.calendar.verifica-disponibilita")}</p>
            <div className={dlg.head}>
              <h2 className={dlg.title}>{STRUCTURE}</h2>
            </div>
            <div className={dlg.body}>
              <p className={g.muted}>14 gennaio · 21:00–22:30</p>
              <p className={g.cardText}>{copy("gestore.calendar.il-campo-e-libero")}</p>
              <div className={`${g.pair} ${g.actions}`}>
                <Pressable t={t} at={[tapAt]} block>
                  <ActionButton>{copy("action.si-libero")}</ActionButton>
                </Pressable>
                <Pressable t={t} at={[]} block>
                  <ActionButton variant="secondary">{copy("action.no-occupato")}</ActionButton>
                </Pressable>
                <ActionButton variant="tertiary" className={g.pairWide}>
                  {copy("gestore.check.propose.action")}
                </ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}
      <Toast t={t} at={closeAt + 0.1} to={5.9} text={copy("gestore.yes.disponibilita-registrata")} />
    </>
  );
};

// ------------------------------------------------------------------ 2. canali (8 s)
const PHONE = "+39 333 123 4567";
type Provider = "whatsapp" | "telegram" | "email";
const ChannelCard: React.FC<{ provider: Provider; linked: boolean; primary: boolean; tap?: number; t: number }> = ({ provider, linked, primary, tap, t }) => {
  const copy = useCopy();
  const title = { whatsapp: "gestore.channels.whatsapp", telegram: "gestore.channels.telegram", email: "gestore.channels.email" } as const;
  return (
    <section className={g.card}>
      <h2 className={g.cardTitle}>{copy(title[provider])}</h2>
      <div className={g.badges}>
        <span className={g.badge}>{linked ? copy("account.collegato") : copy("gestore.channels.opzionale-non-collegato")}</span>
        {primary && <span className={`${g.badge} ${g.primary}`}>{copy("account.canale-principale")}</span>}
      </div>
      {!linked && <ActionButton>{copy("gestore.channels.collega-e-verifica")}</ActionButton>}
      <Pressable t={t} at={tap === undefined ? [] : [tap]} block>
        <ActionButton variant="tertiary" disabled={!linked || primary}>
          {copy("gestore.channels.usa-come-principale")}
        </ActionButton>
      </Pressable>
    </section>
  );
};

/** La pagina «Canali e notifiche» (web/src/pages/gestore/Channels.tsx): stessi componenti e testi, dati di scena. */
const ChannelsPage: React.FC<{ t: number; scroll: number; phoneRef: React.RefObject<HTMLElement | null>; waPrimary: boolean }> = ({ t, scroll, phoneRef, waPrimary }) => {
  const copy = useCopy();
  return (
    <div style={{ transform: `translateY(${-scroll}px)` }}>
      <BackLink to="/gestore/account">{copy("account.back")}</BackLink>
      <section>
        <h1 className={page.title}>{copy("gestore.channels.canali-e-notifiche")}</h1>
        <p className={page.lede}>
          {copy("gestore.channels.scegli-dove-ricevere-gli-aggiornamen")}
          <InfoTip title={copy("gestore.channels.canali-e-notifiche")}>{copy("gestore.channels.i-canali-opzionali-sono-selezionabil")}</InfoTip>
        </p>
      </section>
      <div className={g.stack} style={{ marginTop: "var(--space-3)" }}>
        <ChannelCard provider="whatsapp" linked primary={waPrimary} tap={0.8} t={t} />
        <ChannelCard provider="telegram" linked={false} primary={false} t={t} />
        <ChannelCard provider="email" linked primary={false} t={t} />
        <section ref={phoneRef} className={g.card}>
          <h2 className={g.cardTitle}>{copy("gestore.channels.telefono")}</h2>
          <div className={g.badges}>{waPrimary ? <span className={g.badge}>{copy("gestore.channels.fallback-verificato")}</span> : <span className={`${g.badge} ${g.primary}`}>{copy("account.canale-principale")}</span>}</div>
          <p className={g.muted}>{PHONE}</p>
          {waPrimary && <p className={g.muted}>{copy("gestore.channels.agentname-puo-chiamarti-come-alterna")}</p>}
          <ActionButton variant="tertiary" disabled={!waPrimary}>
            {copy("gestore.channels.usa-come-principale")}
          </ActionButton>
        </section>
        <section className={g.card}>
          <h2 className={g.cardTitle}>{copy("gestore.device.title")}</h2>
          <div className={g.badges}>
            <span className={`${g.badge} ${g.primary}`}>{copy("gestore.device.state.active")}</span>
          </div>
          <p className={g.muted}>{copy("gestore.device.active")}</p>
        </section>
      </div>
    </div>
  );
};

/** Tessera alla pari delle altre: ciò che arriva al dispositivo (notifica o chiamata). */
const tileStyle: React.CSSProperties = { background: "var(--color-surface)", border: "1px solid var(--color-rule)", borderRadius: "var(--radius-lg)", boxShadow: "0 6px 20px rgb(21 53 43 / 22%)", padding: "var(--space-3) var(--space-4)", boxSizing: "border-box" };
const Ring: React.FC<{ p: number }> = ({ p }) => (
  <svg width={40} height={40} viewBox="0 0 40 40" style={{ display: "block" }}>
    <circle cx="20" cy="20" r="15" fill="none" stroke="rgb(255 255 255 / 35%)" strokeWidth="4" />
    <circle cx="20" cy="20" r="15" fill="none" stroke={C.lime} strokeWidth="4" strokeLinecap="round" strokeDasharray={2 * Math.PI * 15} strokeDashoffset={2 * Math.PI * 15 * (1 - p)} transform="rotate(-90 20 20)" />
  </svg>
);

const Canali: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const { agentName, serviceName } = useBrandVars();
  const phoneRef = useRef<HTMLElement>(null);
  const [target, setTarget] = useState(0);
  useLayoutEffect(() => {
    const el = phoneRef.current;
    const wrap = el?.parentElement?.parentElement;
    if (el && wrap) setTarget(Math.max(0, el.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 24));
  }, []);
  const waPrimary = t >= 1.1;
  const scroll = target * easeInOut(clamp((t - 1.6) / 0.7));
  const veil = easeOut(clamp((t - 2.8) / (6 / FPS)));
  const tile1 = easeOut(clamp((t - 3.0) / (8 / FPS)));
  const ring = clamp((t - 3.6) / 1.0);
  const dim = 1 - 0.55 * easeInOut(clamp((t - 4.6) / (6 / FPS)));
  const tile2 = easeOut(clamp((t - 5.0) / (8 / FPS)));
  const ringOpacity = 1 - clamp((t - 4.6) / (6 / FPS));
  const calling = t >= 5.0 && t < 7.4;
  const pulse = (o: number) => {
    const k = ((t - 5.0 + o) % 1.2) / 1.2;
    return { scale: 1 + 0.9 * k, opacity: 0.5 * (1 - k) };
  };
  return (
    <>
      <Screen>
        <ChannelsPage t={t} scroll={scroll} phoneRef={phoneRef} waPrimary={waPrimary} />
      </Screen>
      {veil > 0 && (
        <div style={{ position: "absolute", inset: 0, zIndex: 30, background: "rgb(21 53 43 / 55%)", opacity: veil }}>
          {tile1 > 0 && (
            <div style={{ position: "absolute", left: "var(--gutter)", right: "var(--gutter)", top: 44, opacity: tile1, transform: `translateY(${(1 - tile1) * -14}px)` }}>
              <div style={{ position: "relative", borderRadius: "var(--radius-lg)", background: "rgb(122 140 131)" }}>
              <div style={{ ...tileStyle, opacity: dim }}>
                <p className={g.eyebrow}>{`${String(serviceName).toUpperCase()} · ORA`}</p>
                <p style={{ fontWeight: 700, fontSize: 16, margin: "2px 0" }}>Verifica disponibilità</p>
                <p className={g.muted}>Nuova richiesta di prenotazione per Centro Sportivo La Roggia.</p>
              </div>
              </div>
              <div style={{ display: "flex", justifyContent: "center", marginTop: 8, opacity: ringOpacity }}>
                <Ring p={1 - ring} />
              </div>
            </div>
          )}
          {tile2 > 0 && (
            <div style={{ position: "absolute", left: "var(--gutter)", right: "var(--gutter)", top: 230, opacity: tile2, transform: `translateY(${(1 - tile2) * 14}px)` }}>
              <div style={{ ...tileStyle, display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "var(--space-4)" }}>
                <p className={g.eyebrow}>{copy("gestore.channels.telefono")}</p>
                <span style={{ position: "relative", width: 56, height: 56, display: "block", margin: "10px 0" }}>
                  {calling && [0, 0.4].map((o) => <span key={o} style={{ position: "absolute", inset: 0, borderRadius: "50%", border: `2px solid ${C.accent}`, opacity: pulse(o).opacity, transform: `scale(${pulse(o).scale})` }} />)}
                  <span style={{ position: "absolute", inset: 0, borderRadius: "50%", background: C.lime, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Handset size={30} color={C.primary} rotate={calling ? 8 * Math.sin(t * 18) : 0} />
                  </span>
                </span>
                <p style={{ fontWeight: 700, fontSize: 18 }}>{agentName}</p>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};

// ------------------------------------------------------------------ 3. disponibile (8 s)
const Disponibile: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const drag = dragState(t, 0.8, 2.4, GIO, 5, 4, 8);
  const done = t >= 4.9;
  const held = t >= 2.4 && !done;
  const events: Ev[] = [...BASE, ...(done ? [GIO, 4].flatMap((d) => [5, 6, 7, 8].map((r) => ({ day: d, row: r, rows: 1, state: "open" as State }))) : [])];
  const scroll = held ? 60 * easeOut(clamp((t - 2.4) / 0.4)) : 0;
  return (
    <>
      <Cal
        t={t}
        events={events}
        selected={done ? NO_SET : drag.set}
        scroll={scroll}
        bottom={held ? <Bar duration="2 h" /> : undefined}
        overlay={(geo, root) => (
          <>
            {drag.dragging && geo && <Finger geo={geo} d={drag.dc} r={drag.rc} />}
            <BarTap t={t} at={4.6} which={0} rootRef={root} on={held} />
          </>
        )}
      />
      <Toast t={t} at={5.0} to={7.0} text={copy("gestore.open.done")} />
    </>
  );
};

// ------------------------------------------------------------------ 4. esterno (6 s)
const Esterno: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const drag = dragState(t, 0.5, 1.4, 2, 5, 2, 7);
  const done = t >= 3.5;
  const held = t >= 1.4 && !done;
  const events: Ev[] = [...without(BASE, 2, 1), ...(done ? [{ day: 2, row: 5, rows: 3, state: "external" as State }] : []), { day: 2, row: 1, rows: 2, state: "external" }];
  const scroll = held ? 50 * easeOut(clamp((t - 1.4) / 0.4)) : 0;
  return (
    <Cal
      t={t}
      events={events}
      selected={done ? NO_SET : drag.set}
      scroll={scroll}
      bottom={held ? <Bar duration="1 h 30 min" /> : undefined}
      overlay={(geo, root) => (
        <>
          {drag.dragging && geo && <Finger geo={geo} d={drag.dc} r={drag.rc} />}
          <BarTap t={t} at={3.0} which={2} rootRef={root} on={held} />
          {done && geo && <CellTag geo={geo} day={2} row={5} rows={3} text={copy("result.status.external")} below t={t} at={3.6} />}
        </>
      )}
    />
  );
};

// ------------------------------------------------------------------ 5. prenotazioni (7 s)
const NotificationsPage: React.FC = () => {
  const copy = useCopy();
  return (
    <div className={g.board}>
      <div className={g.boardHead}>
        <section>
          <h1 className={page.title}>{copy("gestore.notifiche.title")}</h1>
          <p className={page.lede}>{copy("gestore.notifiche.lede")}</p>
        </section>
      </div>
      <section className={g.section}>
        <h2 className={g.heading}>{copy("gestore.home.prenotazioni-effettuate")}</h2>
        <Row tag={copy("gestore.notifiche.new")} indicator="14 GEN" title="Polisportiva Tre Pioppi · Campo B" subtitle="Lorenzo Bianchi · 14 gennaio · 21:00–22:30" />
      </section>
    </div>
  );
};
const Prenotazioni: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const bookedAt = 1.2;
  const notif = t >= 3.4;
  const booked = t >= bookedAt;
  const events: Ev[] = [...BASE, { day: GIO, row: 7, rows: 3, state: booked ? "service" : "open" }];
  const header = (
    <AppHeader
      variant="gestore"
      bell={
        <Pressable t={t} at={[3.0]}>
          <Bell to="/gestore/notifiche" label={copy("player.notifiche.title")} count={t >= bookedAt + 0.3 ? 1 : 0} />
        </Pressable>
      }
    />
  );
  return (
    <>
      {notif ? (
        <Screen header={header}>
          <NotificationsPage />
        </Screen>
      ) : (
        <Cal t={t} events={events} header={header} overlay={(geo) => (geo && booked ? <CellTag geo={geo} day={GIO} row={7} rows={3} text={copy("result.status.booked")} below t={t} at={bookedAt + 0.1} /> : null)} />
      )}
    </>
  );
};

// ------------------------------------------------------------------ 6. chat (8 s)
const Chat: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const MSG = "Giovedì dalle 18 alle 20 è occupato";
  const send = 2.6;
  const think1 = 3.0;
  const reply = think1 + 1.1;
  const tapAt = 5.5;
  const think2 = 5.7;
  const done = think2 + 0.9;
  const typed = t < send ? typedText(MSG, t, 0.5, 2.3) : "";
  return (
    <Screen composer={<Composer key={typed} initialText={typed} placeholder={copy("gestore.home.comunica-una-variazione")} />}>
      <div className={styles.thread}>
        {t >= send && <div style={appearStyle(t, send)}><ChatBubble from="player">{MSG}</ChatBubble></div>}
        {t >= think1 && t < reply && <Thinking t={t} />}
        {t >= reply && (
          <div style={appearStyle(t, reply)}>
            <ChatBubble from="agent">Giovedì 14 gennaio, dalle 18:00 alle 20:00: lo segno come occupazione esterna. Confermi?</ChatBubble>
          </div>
        )}
        {t >= reply && t < tapAt + 0.3 && (
          <div style={appearStyle(t, reply + 0.2)}>
            <Pressable t={t} at={[tapAt]} block>
              <ActionButton>{copy("action.conferma-occupazione-esterna")}</ActionButton>
            </Pressable>
          </div>
        )}
        {t >= think2 && t < done && <Thinking t={t} />}
        {t >= done && (
          <>
            <div style={appearStyle(t, done)}>
              <ChatBubble from="agent">Registrato e condiviso</ChatBubble>
            </div>
            <div style={appearStyle(t, done + 0.15)}>
              <ResultCard state="external" title="Gio · 18:00–20:00 · Esterno" field={STRUCTURE} />
            </div>
          </>
        )}
      </div>
    </Screen>
  );
};

export const GESTORE: Clip[] = [
  { series: "gestore", nn: "01", id: "verifica", dur: 7, poster: 2.3, path: "/gestore/calendario", Scene: Verifica },
  { series: "gestore", nn: "02", id: "canali", dur: 8, poster: 6.4, path: "/gestore/calendario", Scene: Canali },
  { series: "gestore", nn: "03", id: "disponibile", dur: 8, poster: 3.8, path: "/gestore/calendario", Scene: Disponibile },
  { series: "gestore", nn: "04", id: "esterno", dur: 6, poster: 2.8, path: "/gestore/calendario", Scene: Esterno },
  { series: "gestore", nn: "05", id: "prenotazioni", dur: 7, poster: 5.4, path: "/gestore/calendario", Scene: Prenotazioni },
  { series: "gestore", nn: "06", id: "chat", dur: 8, poster: 5.2, path: "/gestore", Scene: Chat },
];
