// Schermo del gestore: componenti REALI della PWA (web/src) dentro un iframe da 390 px (Viewport), guidati dal copione (script-gestore.ts).
// Dalla PWA si importano: Screen, AppHeader (variant gestore), Bell, BottomNav (variant gestore), Composer, CalendarCells, SelectionBar,
// ActionButton, FieldBox/FieldInput, Row, Icon, formatMonthDay, classi di Gestore/Page/Dialog/Toast.module.css.
// Si replicano solo i pezzi legati a hook/query o al <dialog> nativo: il guscio del dialog «Verifica disponibilità» (passi `ask` e `busy` di
// pages/gestore/CheckAnswer.tsx, riga data di NotificationDetail.tsx), il toast (components/Toast/Toast.tsx), il corpo di
// pages/gestore/Calendar.tsx (barra della settimana + griglia) e di NotificationsList.tsx.
import React, { useLayoutEffect, useRef, useState } from "react";
import { useDelayRender } from "remotion";
import { C, FONT } from "../theme";
import { FPS, clamp, easeInOut, easeOut } from "../anim";
import { Screen } from "../../../web/src/components/Screen/Screen";
import { AppHeader } from "../../../web/src/components/AppHeader/AppHeader";
import { Bell } from "../../../web/src/components/Bell/Bell";
import { BottomNav } from "../../../web/src/components/BottomNav/BottomNav";
import { Composer } from "../../../web/src/components/Composer/Composer";
import { ActionButton } from "../../../web/src/components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../../web/src/components/FieldBox/FieldBox";
import { Icon } from "../../../web/src/components/Icon/Icon";
import { Row } from "../../../web/src/components/Row/Row";
import { CalendarCells, hhmm, slotKey, type CellBlock } from "../../../web/src/components/CalendarCells/CalendarCells";
import { SelectionBar } from "../../../web/src/pages/gestore/SelectionBar";
import { formatMonthDay } from "../../../web/src/pages/gestore/time";
import { useCopy } from "../../../web/src/lib/useCopy";
import g from "../../../web/src/pages/gestore/Gestore.module.css";
import page from "../../../web/src/pages/Page.module.css";
import dlg from "../../../web/src/components/Dialog/Dialog.module.css";
import toastCss from "../../../web/src/components/Toast/Toast.module.css";
import { AppRoot } from "../app-ui/AppRoot";
import { Viewport, VIEW_H, VIEW_W } from "../app-ui/Viewport";
import { SpeakingBars } from "../components/SpeakingBars";
import { EXTENT, MONDAYS, ROWS, TEXT, Timeline, dayIso, hhmmOf, stateOf, type Ev, type PhoneId } from "../script-gestore";

const NO_SET: ReadonlySet<string> = new Set();
const noop = () => undefined;
const last = <T extends { at: number }>(list: T[], t: number): T => {
  let cur = list[0];
  for (const x of list) if (t >= x.at) cur = x;
  return cur;
};

/** Celle del calendario di una settimana, al tempo t: celle «…» da mezz'ora e blocchi (eventi a più righe) secondo lo stato corrente. */
function blocksFor(events: Ev[], week: number, t: number): CellBlock[] {
  const out: CellBlock[] = [];
  for (let day = 0; day < 7; day++) {
    const iso = dayIso(week, day);
    const evs = events.filter((e) => e.week === week && e.day === day);
    for (let row = 1; row <= ROWS; row++) {
      const ev = evs.find((e) => e.row <= row && row < e.row + e.rows);
      const state = ev ? stateOf(ev, t) : "unknown";
      const block = !!ev && state !== "unknown" && state !== "open";
      if (block) {
        if (row !== ev!.row) continue;
        const start = EXTENT.from + 30 * (row - 1);
        out.push({ key: slotKey(iso, hhmmOf(row)), day: iso, row, rows: ev!.rows, state, times: { start, end: start + 30 * ev!.rows } });
      } else {
        const start = EXTENT.from + 30 * (row - 1);
        out.push({ key: slotKey(iso, hhmmOf(row)), day: iso, row, rows: 1, state: state === "open" ? "open" : "unknown", times: { start, end: start + 30 } });
      }
    }
  }
  return out;
}

const columnsOf = (week: number) =>
  Array.from({ length: 7 }, (_, d) => {
    const iso = dayIso(week, d);
    const n = Number(iso.slice(8, 10));
    return { id: iso, label: `${TEXT.week[d]} ${n}`, name: `${TEXT.week[d]} ${n}` };
  });

/** Anello di tocco: un dito che preme (cerchio che si allarga e svanisce) attorno all'istante `at`. */
const Tap: React.FC<{ t: number; at: number; size?: number }> = ({ t, at, size = 44 }) => {
  const k = (t - (at - 0.08)) / 0.4;
  if (k < 0 || k > 1) return null;
  return <span style={{ position: "absolute", left: "50%", top: "50%", width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, borderRadius: "50%", background: "rgba(18,60,46,0.28)", border: "2px solid rgba(18,60,46,0.5)", opacity: 1 - 0.7 * k, transform: `scale(${0.6 + 0.5 * easeOut(k)})`, pointerEvents: "none" }} />;
};
const Pressable: React.FC<{ t: number; at: number[]; children: React.ReactNode; block?: boolean; style?: React.CSSProperties }> = ({ t, at, children, block, style }) => (
  <span style={{ position: "relative", display: block ? "block" : "inline-block", ...style }}>
    {children}
    {at.map((x, i) => (
      <Tap key={i} t={t} at={x} />
    ))}
  </span>
);

interface Geo {
  cols: { x: number; w: number }[];
  top: number;
  h: number;
}

/** Misura una volta le colonne e le righe del calendario (px CSS dell'iframe): servono ai cartellini e al dito che trascina. */
function useGeo(enabled: boolean): [React.RefObject<HTMLDivElement | null>, Geo | null] {
  const ref = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("calendar geometry"));
  useLayoutEffect(() => {
    if (geo) return;
    if (!enabled) {
      continueRender(handle);
      return;
    }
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

/** Cartellino di scena sopra la cella (punta verso la cella), dentro lo schermo. */
const CellTag: React.FC<{ geo: Geo; day: number; row: number; rows: number; text: string; extra?: boolean; below?: boolean; t: number; at: number }> = ({ geo, day, row, rows, text, extra, below, t, at }) => {
  const k = easeOut(clamp((t - at) / (6 / FPS)));
  const cx = geo.cols[day].x + geo.cols[day].w / 2;
  const cellTop = geo.top + ((row - 1) * geo.h) / ROWS;
  const w = 215;
  const gridL = geo.cols[0].x;
  const gridR = geo.cols[6].x + geo.cols[6].w;
  const left = clamp(cx - w / 2, gridL, gridR - w);
  const tipX = clamp(cx - left, 14, w - 14);
  return (
    <div style={{ position: "absolute", left, top: below ? cellTop + (rows * geo.h) / ROWS + 2 : cellTop - 8, width: w, transform: `${below ? "" : "translateY(-100%) "}translateY(${(1 - k) * 8}px)`, opacity: k, zIndex: 20, pointerEvents: "none" }}>
      {below && (
        <div style={{ position: "relative", height: 7 }}>
          <div style={{ position: "absolute", left: tipX - 7, top: 0, width: 0, height: 0, borderLeft: "7px solid transparent", borderRight: "7px solid transparent", borderBottom: `7px solid ${C.primary}` }} />
        </div>
      )}
      {extra && <div style={{ ...pill(C.lime, C.primary), width: "max-content", marginBottom: 4, marginLeft: "auto", marginRight: "auto" }}>✓ {TEXT.labels.noAsk}</div>}
      <div style={{ ...pill(C.primary, "#fff"), textAlign: "center", width: w, boxSizing: "border-box" }}>{text}</div>
      {!below && (
        <div style={{ position: "relative", height: 7 }}>
          <div style={{ position: "absolute", left: tipX - 7, top: 0, width: 0, height: 0, borderLeft: "7px solid transparent", borderRight: "7px solid transparent", borderTop: `7px solid ${C.primary}` }} />
        </div>
      )}
    </div>
  );
};

/** Corpo del Calendario: barra della settimana e griglia (come pages/gestore/Calendar.tsx, senza titolo e campo già scorsi). */
const CalendarBody: React.FC<{ t: number; tl: Timeline; who: PhoneId; week: number; selected: ReadonlySet<string>; gridRef: React.RefObject<HTMLDivElement | null> }> = ({ t, tl, who, week, selected, gridRef }) => {
  const copy = useCopy();
  const events = who === "roggia" ? tl.roggiaEv : tl.pioppiEv;
  const blocks = blocksFor(events, week, t);
  const from = MONDAYS[week];
  const to = dayIso(week, 6);
  const flipAts = who === "pioppi" ? tl.FLIP : [tl.roggiaFlipTap];
  return (
    <div className={g.calendar} style={{ zoom: 0.9 }}>
      <div className={g.calMain}>
        <div className={g.toolbar}>
          <div className={g.nav}>
            <ActionButton variant="tertiary" aria-label={copy("gestore.prevLabel")}>
              <span className={g.navIcon}>
                <Icon name="chevron-left" />
              </span>
            </ActionButton>
            <p className={g.navLabel}>{`${formatMonthDay(from)} – ${formatMonthDay(to)}`}</p>
            <Pressable t={t} at={flipAts.map((x) => x - 0.12)}>
              <ActionButton variant="tertiary" aria-label={copy("gestore.nextLabel")}>
                <span className={g.navIcon}>
                  <Icon name="chevron-right" />
                </span>
              </ActionButton>
            </Pressable>
          </div>
          <ActionButton variant="tertiary" block={false}>
            {copy("gestore.today")}
          </ActionButton>
        </div>
        <div ref={gridRef}>
          <CalendarCells
            columns={columnsOf(week)}
            blocks={blocks}
            extent={EXTENT}
            selected={selected}
            onSelectionChange={noop}
            selectedColumns={NO_SET}
            onColumnToggle={noop}
            disabledColumns={NO_SET}
            excludedKeys={NO_SET}
            endedKeys={week === 0 ? new Set([slotKey(MONDAYS[0], "18:00")]) : NO_SET}
            onColumnCellToggle={noop}
          />
        </div>
      </div>
    </div>
  );
};

/** Dialog «Verifica disponibilità»: il guscio di Dialog.tsx + NotificationDetail + passi `ask`/`busy` di CheckAnswer.tsx. */
const CheckDialog: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const copy = useCopy();
  const dl = tl.dialogs.find((x) => t >= x.open && t < x.close);
  if (!dl) return null;
  const k = easeOut(clamp((t - dl.open) / (6 / FPS)));
  const busy = dl.kind === "no" && t >= dl.tap;
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 30, background: "rgb(21 53 43 / 55%)", opacity: k }}>
      <div className={dlg.dialog} style={{ position: "absolute", left: "var(--gutter)", top: "50%", transform: `translateY(-50%) translateY(${(1 - k) * 18}px)`, width: "calc(100% - 2 * var(--gutter))" }}>
        <p className={dlg.eyebrow}>{copy("gestore.calendar.verifica-disponibilita")}</p>
        <div className={dlg.head}>
          <h2 className={dlg.title}>{TEXT.dialog.structure}</h2>
        </div>
        <div className={dlg.body}>
          <p className={g.muted}>{dl.date}</p>
          {!busy ? (
            <>
              <p className={g.cardText}>{copy("gestore.calendar.il-campo-e-libero")}</p>
              <div className={`${g.pair} ${g.actions}`}>
                <Pressable t={t} at={dl.kind === "yes" ? [dl.tap] : []} block>
                  <ActionButton>{copy("action.si-libero")}</ActionButton>
                </Pressable>
                <Pressable t={t} at={dl.kind === "no" ? [dl.tap] : []} block>
                  <ActionButton variant="secondary">{copy("action.no-occupato")}</ActionButton>
                </Pressable>
                <ActionButton variant="tertiary" className={g.pairWide}>
                  {copy("gestore.check.propose.action")}
                </ActionButton>
              </div>
            </>
          ) : (
            <>
              <h3 className={g.cardTitle}>{copy("gestore.no.intervallo-occupato")}</h3>
              <p className={g.cardText}>{copy("gestore.no.body")}</p>
              <div className={`${g.stack} ${g.actions}`}>
                <FieldBox label={copy("gestore.channels.dalle")}>{(id) => <FieldInput id={id} type="text" readOnly value={dl.busy!.from} />}</FieldBox>
                <FieldBox label={copy("gestore.channels.alle")}>{(id) => <FieldInput id={id} type="text" readOnly value={dl.busy!.to} />}</FieldBox>
                <div role="radiogroup" className={g.stack}>
                  <ActionButton variant="radio" selected>
                    {copy("action.prenotazione-esterna")}
                  </ActionButton>
                  <ActionButton variant="radio">{copy("gestore.check.reasonOther")}</ActionButton>
                  <ActionButton variant="radio">{copy("action.chiusura")}</ActionButton>
                </div>
                <Pressable t={t} at={[dl.tapReg!]} block>
                  <ActionButton>{copy("action.registra-indisponibilita")}</ActionButton>
                </Pressable>
                <ActionButton variant="tertiary">{copy("action.annulla")}</ActionButton>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const ToastView: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const ts = tl.toasts.find((x) => t >= x.at && t < x.to);
  if (!ts) return null;
  const k = easeOut(clamp((t - ts.at) / (6 / FPS))) * clamp((ts.to - t) / (6 / FPS));
  return (
    <div style={{ position: "absolute", left: "var(--gutter)", right: "var(--gutter)", top: 130, zIndex: 40, opacity: k, transform: `translateY(${(1 - k) * 12}px)` }}>
      <div className={toastCss.toast}>
        <span className={toastCss.message}>{ts.text}</span>
        <span className={toastCss.close}>
          <span className={toastCss.glyph}>
            <Icon name="close" />
          </span>
        </span>
      </div>
    </div>
  );
};

/** Pagina Notifiche (corpo di Notifications.tsx + NotificationsList.tsx): nessuna verifica, prenotazioni «Nuova». */
const NotificationsPage: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const copy = useCopy();
  const n = tl.winPioppi.filter((w) => t >= w.at).length;
  const upto = Math.min(n, TEXT.notif.rows.length);
  const rows = TEXT.notif.rows.slice(Math.max(0, upto - TEXT.notif.fit), upto); // le ultime prenotazioni
  return (
    <div className={g.board}>
      <div className={g.boardHead}>
        <section>
          <h1 className={page.title}>{copy("gestore.notifiche.title")}</h1>
          <p className={page.lede}>{copy("gestore.notifiche.lede")}</p>
        </section>
        <ActionButton variant="tertiary">{copy("action.torna-alla-chat")}</ActionButton>
      </div>
      <section className={g.section}>
        <h2 className={g.heading}>{copy("gestore.home.verifiche-disponibilita")}</h2>
        <p className={g.muted}>{copy("gestore.home.nessuna-verifica-in-attesa-per-quest")}</p>
      </section>
      <section className={g.section}>
        <h2 className={g.heading}>{copy("gestore.home.prenotazioni-effettuate")}</h2>
        {rows.map((r) => (
          <Row key={r.badge} tag={copy("gestore.notifiche.new")} indicator={r.badge} title={TEXT.notif.structure} subtitle={r.sub} />
        ))}
      </section>
    </div>
  );
};

const mmss = (s: number) => `${String(Math.floor(Math.max(0, s) / 60)).padStart(2, "0")}:${String(Math.floor(Math.max(0, s)) % 60).padStart(2, "0")}`;

/** Chiamata sul telefono dei Tre Pioppi: in arrivo (tutto schermo), in corso (tutto schermo), poi pillola in alto. Schermata generica, non imita nessun sistema. */
const CallLayer: React.FC<{ t: number; tl: Timeline; speaker: "joker" | "gestore" | null }> = ({ t, tl, speaker }) => {
  const c = tl.call;
  if (t < c.arrive || t >= c.ended) return null;
  const incoming = t < c.answer;
  const full = t < c.pill;
  const hung = t >= c.hangup;
  const inK = easeOut(clamp((t - c.arrive) / (8 / FPS)));
  const vib = incoming && c.bursts.some((b) => t >= b && t < b + 0.8);
  const shake = vib ? { transform: `translateX(${6 * Math.cos(2 * Math.PI * 20 * t)}px) rotate(${2 * Math.sin(2 * Math.PI * 20 * t)}deg)` } : {};
  const timer = mmss(t - c.answered);
  if (full) {
    return (
      <div style={{ position: "absolute", inset: 0, zIndex: 50, background: C.primary, color: "#fff", fontFamily: FONT, display: "flex", flexDirection: "column", alignItems: "center", opacity: inK, ...shake }}>
        <div style={{ marginTop: 150, fontSize: 40, fontWeight: 700 }}>{TEXT.incoming.name}</div>
        <div style={{ marginTop: 8, fontSize: 22, color: C.line }}>{incoming ? TEXT.incoming.sub : timer}</div>
        {!incoming && (
          <div style={{ position: "relative", width: 72, height: 56, marginTop: 120 }}>
            {speaker && <SpeakingBars t={t} cx={36 + 12} cy={28} />}
          </div>
        )}
        {incoming && (
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 110, display: "flex", justifyContent: "space-around", padding: "0 56px" }}>
            <div style={{ width: 72, height: 72, borderRadius: 36, background: C.hangup }} />
            <span style={{ position: "relative", width: 72, height: 72 }}>
              <div style={{ width: 72, height: 72, borderRadius: 36, background: "#3fae5c" }} />
              <Tap t={t} at={c.answer - 0.05} size={88} />
            </span>
          </div>
        )}
      </div>
    );
  }
  const endK = clamp((t - (c.ended - 0.3)) / 0.3);
  return (
    <div style={{ position: "absolute", left: 8, right: 8, top: -44, zIndex: 50, height: 40, borderRadius: 20, background: hung ? C.hangup : C.green, color: "#fff", fontFamily: FONT, fontWeight: 700, fontSize: 15, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 16px", opacity: (1 - endK) * clamp((t - c.pill) / 0.2) }}>
      {hung ? <span>{TEXT.call.ended}</span> : (
        <>
          <span>{TEXT.call.pill}</span>
          <span style={{ fontVariantNumeric: "tabular-nums" }}>{timer}</span>
        </>
      )}
    </div>
  );
};

/** Schermo completo del gestore: `who` decide la struttura (La Roggia nell'app, Tre Pioppi al telefono). */
const ScreenInner: React.FC<{ t: number; tl: Timeline; who: PhoneId; speaker: "joker" | "gestore" | null }> = ({ t, tl, who, speaker }) => {
  const copy = useCopy();
  const weeks = who === "pioppi" ? tl.weeksPioppi : tl.weeksRoggia;
  const week = last(weeks, t).w;
  const bell = last(who === "pioppi" ? tl.bellPioppi : tl.bellRoggia, t).n;
  const notif = who === "pioppi" && t >= tl.notifAt;
  const [gridRef, geo] = useGeo(!notif);

  // selezione di S5 (solo La Roggia): rettangolo che cresce col dito, poi barra in fondo
  const s = tl.sel;
  const dragging = who === "roggia" && t >= s.press && t < s.release;
  const held = who === "roggia" && t >= s.release && t < s.tap + 0.05;
  const p = easeInOut(clamp((t - s.press) / (s.release - s.press)));
  const curCol = held ? s.cols - 1 : Math.round(p * (s.cols - 1));
  const curRow = held ? s.rowTo : Math.round(s.rowFrom + p * (s.rowTo - s.rowFrom));
  const selected = new Set<string>();
  if (dragging || held) {
    for (let d = 0; d <= curCol; d++) for (let r = s.rowFrom; r <= curRow; r++) selected.add(slotKey(dayIso(1, d), hhmmOf(r)));
  }
  const finger = dragging && geo ? { x: geo.cols[curCol].x + geo.cols[curCol].w / 2, y: geo.top + ((curRow - 0.5) * geo.h) / ROWS } : null;

  const tags = tl.tags.filter((x) => x.phone === who && t >= x.at && t < x.to);
  const bottom = held ? (
    <div style={{ padding: "0 var(--gutter)" }}><SelectionBar
      lines={[copy("calendar.selection.duration", { duration: TEXT.selection })]}
      openId="open"
      canOpen
      opening={false}
      onOpen={noop}
      canClose
      onClose={noop}
      canExternal
      onExternal={noop}
      viewHref={null}
      onClear={noop}
    /></div>
  ) : (
    <Composer placeholder={copy("gestore.home.comunica-una-variazione")} />
  );
  const bellEl = (
    <Pressable t={t} at={who === "pioppi" ? [tl.bellTap] : []}>
      <Bell to="/gestore/notifiche" label={copy("player.notifiche.title")} count={bell} />
    </Pressable>
  );
  const c0 = tl.call;
  const pillH = who === "pioppi" && t >= c0.pill && t < c0.ended ? 50 : 0;
  // con la barra della selezione la griglia scorre in su: l'intero intervallo scelto (fino alle 22:30) resta sopra la barra
  useLayoutEffect(() => {
    const main = rootRef.current?.querySelector("main");
    if (main) main.scrollTop = held ? 150 * easeOut(clamp((t - s.release) / 0.4)) : 0;
  });
  const tapOpen = who === "roggia" ? tl.sel.tap : -1;
  const rootRef = useRef<HTMLDivElement>(null);
  const [openPos, setOpenPos] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!held) return;
    const btn = rootRef.current?.ownerDocument.getElementById("open");
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const b = rootRef.current!.getBoundingClientRect();
    const pos = { x: r.left - b.left + r.width / 2, y: r.top - b.top + r.height / 2 };
    if (!openPos || Math.abs(openPos.x - pos.x) > 0.5 || Math.abs(openPos.y - pos.y) > 0.5) setOpenPos(pos);
  });

  return (
      <div ref={rootRef} className="app-fit" style={{ width: VIEW_W, height: VIEW_H - pillH, marginTop: pillH, position: "relative" }}>
        <Screen header={<AppHeader variant="gestore" bell={bellEl} />} composer={notif ? false : bottom} nav={<BottomNav variant="gestore" />}>
          {notif ? <NotificationsPage t={t} tl={tl} /> : <CalendarBody t={t} tl={tl} who={who} week={week} selected={selected} gridRef={gridRef} />}
        </Screen>
        {held && openPos && <span style={{ position: "absolute", left: openPos.x, top: openPos.y, width: 0, height: 0, zIndex: 60 }}><Tap t={t} at={tapOpen} size={52} /></span>}
        {!notif && geo && tags.map((x, i) => <CellTag key={i} geo={geo} day={x.day} row={x.row} rows={x.rows ?? 1} below={x.below} text={x.text} extra={x.extraAt !== undefined && t >= x.extraAt} t={t} at={x.at} />)}
        {finger && <span style={{ position: "absolute", left: finger.x - 20, top: finger.y - 20, width: 40, height: 40, borderRadius: 20, background: "rgba(18,60,46,0.3)", border: "2px solid rgba(18,60,46,0.55)", zIndex: 26 }} />}
        {who === "roggia" && <CheckDialog t={t} tl={tl} />}
        <ToastView t={t} tl={who === "roggia" ? tl : { ...tl, toasts: [] }} />
        {who === "pioppi" && <CallLayer t={t} tl={tl} speaker={speaker} />}
      </div>
  );
};


export const GestoreScreen: React.FC<{ t: number; tl: Timeline; who: PhoneId; speaker: "joker" | "gestore" | null }> = (props) => (
  <AppRoot path={props.who === "pioppi" && props.t >= props.tl.notifAt ? "/gestore/notifiche" : "/gestore/calendario"} style={{ width: VIEW_W, height: VIEW_H, position: "relative" }}>
    <ScreenInner {...props} />
  </AppRoot>
);

/** Telefono: viewport da 390 px scalato nella cornice. */
export const PhoneScreenGestore: React.FC<{ t: number; tl: Timeline; who: PhoneId; speaker: "joker" | "gestore" | null; scale: number }> = ({ t, tl, who, speaker, scale }) => (
  <Viewport scale={scale}>
    <GestoreScreen t={t} tl={tl} who={who} speaker={speaker} />
  </Viewport>
);
