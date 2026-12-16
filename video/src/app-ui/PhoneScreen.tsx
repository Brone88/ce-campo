// Schermata della chat del giocatore: componenti REALI della PWA (web/src) montati a 340 px CSS e scalati nello schermo del telefono.
// Dalla PWA si importano: Screen, AppHeader, Bell, ChatFormTabs, Composer, BottomNav, ChatBubble, ResultCard, StructureList,
// CheckField, ActionButton, InfoTip, Chat.module.css. Qui si replicano solo i pezzi legati a hook/query (vedi i commenti).
import React, { useLayoutEffect, useRef, useState } from "react";
import { Easing, useDelayRender } from "remotion";
import { Screen } from "../../../web/src/components/Screen/Screen";
import { AppHeader } from "../../../web/src/components/AppHeader/AppHeader";
import { Bell } from "../../../web/src/components/Bell/Bell";
import { ChatFormTabs } from "../../../web/src/components/ChatFormTabs/ChatFormTabs";
import { Composer } from "../../../web/src/components/Composer/Composer";
import { BottomNav } from "../../../web/src/components/BottomNav/BottomNav";
import { ChatBubble } from "../../../web/src/components/ChatBubble/ChatBubble";
import { ResultCard } from "../../../web/src/components/ResultCard/ResultCard";
import { StructureList, type StructureListItem } from "../../../web/src/components/StructureList/StructureList";
import { CheckField } from "../../../web/src/components/CheckField/CheckField";
import { ActionButton } from "../../../web/src/components/ActionButton/ActionButton";
import { InfoTip } from "../../../web/src/components/InfoTip/InfoTip";
import { ChatEmptyState } from "../../../web/src/components/ChatEmptyState/ChatEmptyState";
import ledgerUrl from "../../../web/src/assets/ledger.webp";
import { useCopy } from "../../../web/src/lib/useCopy";
import rc from "../../../web/src/components/ResultCard/ResultCard.module.css";
import styles from "../../../web/src/core/chat/Chat.module.css";
import { DOTS_S } from "../script-common";
import { Timeline, TEXT } from "../script-giocatore";
import { FPS, appearStyle, clamp, easeInOut, easeOut } from "../anim";
import { AppRoot } from "./AppRoot";
import { Launch } from "./Home";

export const SCREEN_W = 452;
export const SCREEN_H = 952;
/** Viewport CSS della PWA; lo schermo del video la scala di SCREEN_W / VW. */
export const VW = 390;
const VH = Math.round((VW * SCREEN_H) / SCREEN_W);
const SCALE = SCREEN_W / VW;

/** Copia di core/chat/ChatThread: «{agent} sta scrivendo» con i tre puntini (LoadingDots guidati dal frame, non da CSS). */
const Thinking: React.FC<{ t: number }> = ({ t }) => {
  const copy = useCopy();
  const phase = (t % 1.2) / 1.2;
  return (
    <p className={styles.pending}>
      {copy("chat.thinking")}
      {[0.25, 0.5, 0.75].map((from) => (
        <span key={from} style={{ opacity: phase >= from ? 1 : 0 }}>
          .
        </span>
      ))}
    </p>
  );
};

/** Copia del ramo `search_confirm` di core/chat/WidgetView (senza avvisi né query). */
const Summary: React.FC<{ t: number; tapT: number }> = ({ t, tapT }) => {
  const s = TEXT.summary;
  const press = t < tapT ? 1 : t < tapT + 3 / FPS ? 1 - 0.04 * ((t - tapT) / (3 / FPS)) : 0.96 + 0.04 * clamp((t - tapT - 3 / FPS) / (3 / FPS));
  const dotK = clamp((t - tapT) / (8 / FPS));
  const [items, setItems] = useState<StructureListItem[]>(s.structures.map((x, i) => ({ id: `s${i}`, title: x.name, meta: x.meta, visual: { footballType: 5 }, checked: true })));
  return (
    <section className={styles.block}>
      <h3 className={styles.title}>
        {s.title}
        <InfoTip title={s.title}>{s.hint}</InfoTip>
      </h3>
      <p className={styles.subtitle}>{s.subtitle}</p>
      <StructureList items={items} onChange={setItems} labels={{ first: s.firstLabel, other: s.otherLabel, excluded: s.excludedLabel }} />
      <CheckField checked onChange={() => {}} label={s.auto} />
      <div className={styles.actions}>
        <div style={{ position: "relative", transform: `scale(${press})` }}>
          <ActionButton>{s.button}</ActionButton>
          {dotK > 0 && dotK < 1 && (
            <div
              style={{
                position: "absolute",
                left: "50%",
                top: "50%",
                width: 48,
                height: 48,
                marginLeft: -24,
                marginTop: -24,
                borderRadius: "50%",
                background: "#123c2e",
                opacity: 0.25 * (1 - dotK),
                transform: `scale(${easeOut(dotK)})`,
              }}
            />
          )}
        </div>
      </div>
    </section>
  );
};

const SLIDE_OFFSET = [0, 0.45, 1.1];
const SLIDE_EASE = Easing.bezier(0.42, 0, 0.58, 1);

type Phase = "sending" | "calling" | "sent" | "booked" | "unavailable";

/** Card risultato reale: stato e riga di avanzamento seguono la fase. `i`: 0 Tre Pioppi, 1 La Roggia, 2 L'Airone. */
const SearchCard: React.FC<{ i: number; phase: Phase; t: number }> = ({ i, phase, t }) => {
  const r = TEXT.results[i];
  const booked = phase === "booked";
  const label = phase === "sending" ? TEXT.progress.sending : phase === "sent" ? TEXT.progress.sent : TEXT.progress.calling;
  // equivalente guidato dal frame di contact-slide (1.9 s ease-in-out infinite, -110% -> 280%), sfasato per card
  const p = ((t + SLIDE_OFFSET[i]) % 1.9) / 1.9;
  const k = SLIDE_EASE(p);
  return (
    <div style={{ ["--slide" as string]: `${-110 + 390 * k}%` }}>
      <style>{`.${rc.contactTrack} > span { transform: translateX(var(--slide, -110%)) !important; }`}</style>
      <ResultCard
        state={booked ? "booked" : phase === "unavailable" ? "unavailable" : "pending"}
        title={r.name}
        field={booked ? "field" in r ? r.field : TEXT.format : TEXT.format}
        price={booked && "price" in r ? r.price : undefined}
        visual={{ footballType: 5 }}
        progress={booked || phase === "unavailable" ? undefined : { label }}
      />
    </div>
  );
};

const BookingCard: React.FC = () => {
  const c = TEXT.confirm;
  return <ResultCard state="booked" title={c.title} field={c.slot} dateTime={c.code} price={c.price} />;
};

interface Item {
  id: string;
  at: number;
  dots?: boolean;
  node: React.ReactNode;
}

export const PhoneScreen: React.FC<{ t: number; tl: Timeline; typed: string | null }> = ({ t, tl, typed }) => (
  <div style={{ position: "relative", width: SCREEN_W, height: SCREEN_H, overflow: "hidden" }}>
    <AppRoot style={{ width: VW, height: VH, transform: `scale(${SCALE})`, transformOrigin: "0 0" }}>
      <div className="app-fit" style={{ width: VW, height: VH }}>
        <Screen
          header={
            <AppHeader
              bell={<BellButton />}
              tabs={<ChatFormTabs />}
              action={
                <button type="button" className={styles.newChat}>
                  <Copy k="chat.newChat" />
                </button>
              }
            />
          }
          composer={<Composer key={typed ?? ""} initialText={typed ?? ""} />}
          nav={<BottomNav variant="player" />}
        >
          <>
            {t < tl.chat.send + 6 / FPS && <EmptyOverlay t={t} tl={tl} />}
            <Thread t={t} tl={tl} />
          </>
        </Screen>
      </div>
    </AppRoot>
    <Launch t={t} tl={tl} />
  </div>
);

/** Stato vuoto della chat (componente reale), sopra il thread: resta fino all'invio, poi sfuma in 6 frame. */
const EmptyOverlay: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const copy = useCopy();
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("ledger.webp"));
  React.useEffect(() => {
    const img = new Image();
    const done = () => continueRender(handle);
    img.onload = done;
    img.onerror = done;
    img.src = ledgerUrl;
  }, [continueRender, handle]);
  const o = 1 - clamp((t - tl.chat.send) / (6 / FPS));
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 2, display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 var(--gutter)", opacity: o }}>
      <ChatEmptyState visible eyebrow={copy("player.home.emptyEyebrow")} title={copy("player.home.emptyTitle")} lede={copy("player.home.emptyLede")} />
    </div>
  );
};

const Copy: React.FC<{ k: Parameters<ReturnType<typeof useCopy>>[0] }> = ({ k }) => <>{useCopy()(k)}</>;
const BellButton: React.FC = () => {
  const copy = useCopy();
  return <Bell to="/notifiche" label={copy("player.notifiche.title")} />;
};

const RES = 4; // indice della prima card risultato
const PENDING: Record<number, Phase[]> = { 0: ["sending", "calling"], 1: ["sending", "sent"], 2: ["sending", "sent"] };
const FINAL: Phase[] = ["booked", "unavailable", "unavailable"];

const Thread: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  const c = tl.chat;
  const finalAt = [c.pillBooked, c.roggiaUnavail, c.airUnavail];
  const phaseOf = (i: number): Phase => (t >= finalAt[i] ? FINAL[i] : t >= c.sent ? PENDING[i][1] : "sending");
  const items: Item[] = [
    { id: "player", at: c.send, node: <ChatBubble from="player">{TEXT.player}</ChatBubble> },
    { id: "j1", at: c.joker1, dots: true, node: <ChatBubble from="agent">{TEXT.joker1}</ChatBubble> },
    { id: "sum", at: c.summary, node: <Summary t={t} tapT={c.tap} /> },
    { id: "j2", at: c.joker2, dots: true, node: <ChatBubble from="agent">{TEXT.joker2}</ChatBubble> },
    { id: "res0", at: c.results, node: null },
    { id: "res1", at: c.results, node: null },
    { id: "res2", at: c.results, node: null },
    { id: "j4", at: c.joker4, dots: true, node: <ChatBubble from="agent">{TEXT.joker4}</ChatBubble> },
    { id: "conf", at: c.confirm, node: <BookingCard /> },
  ];
  const holder = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const probes = useRef<Record<string, HTMLDivElement | null>>({});
  type Heights = { hP: number[]; hF: number[] };
  const [h, setH] = useState<Heights | null>(null);
  const [m, setM] = useState<{ pos: { top: number; bottom: number }[]; view: number; padTop: number; padBottom: number } | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("chat layout"));
  // 1) altezze delle card nelle varie fasi (sonde nascoste); 2) posizioni degli elementi con le card a altezza fissa
  useLayoutEffect(() => {
    const hp = [0, 1, 2].map((i) => Math.max(...PENDING[i].map((p) => probes.current[`${i}-${p}`]!.offsetHeight)));
    const hf = [0, 1, 2].map((i) => probes.current[`${i}-${FINAL[i]}`]!.offsetHeight);
    setH({ hP: hp, hF: hf });
  }, []);
  useLayoutEffect(() => {
    if (!h) return;
    const main = holder.current!.parentElement!;
    const cs = getComputedStyle(main);
    setM({
      pos: refs.current.map((el) => ({ top: el!.offsetTop, bottom: el!.offsetTop + el!.offsetHeight })),
      view: main.clientHeight,
      padTop: parseFloat(cs.paddingTop),
      padBottom: parseFloat(cs.paddingBottom),
    });
    continueRender(handle);
  }, [h, continueRender, handle]);

  // ogni card si accorcia (12 frame) quando passa all'esito finale
  const kOf = (i: number) => easeOut(clamp((t - finalAt[i]) / (12 / FPS)));
  const shrinkOf = (i: number) => (h ? (h.hP[i] - h.hF[i]) * kOf(i) : 0);
  const shrinkUpTo = (idx: number) => [0, 1, 2].reduce((acc, i) => (RES + i <= idx ? acc + shrinkOf(i) : acc), 0);
  let scroll = 0;
  if (m) {
    const target = (i: number) => Math.max(0, m.pos[i].bottom - shrinkUpTo(i) + m.padTop + m.padBottom - m.view);
    // dopo il riepilogo l'allineamento cade sul bordo alto di un elemento: niente bolle o bottoni tagliati sotto le schede
    const snap = (v: number) => {
      for (let j = 1; j < items.length; j++) {
        const top = m.pos[j].top - shrinkUpTo(j - 1) + m.padTop - 8;
        if (top >= v) return top;
      }
      return v;
    };
    const startOf = (i: number) => items[i].at - (items[i].dots ? DOTS_S : 0) - 2 / FPS;
    // il riepilogo e piu alto dell'area visibile: finche si legge sta con il bordo alto sotto l'intestazione, poi scende per mostrare il bottone prima del tocco
    const SUM = 2;
    const sumTop = Math.max(0, m.pos[SUM].top + m.padTop - 30);
    const way: { at: number; val: number }[] = [{ at: -1, val: target(0) }];
    for (let i = 1; i < items.length; i++) {
      if (i === SUM) {
        way.push({ at: startOf(i), val: Math.min(sumTop, target(i)) });
        way.push({ at: c.tap - 0.55, val: target(i) });
      } else way.push({ at: startOf(i), val: i > SUM ? snap(target(i)) : target(i) });
    }
    way.sort((x, y) => x.at - y.at);
    scroll = way[0].val;
    for (let i = 1; i < way.length; i++) {
      const kk = easeInOut(clamp((t - way[i].at) / (14 / FPS)));
      if (t >= way[i].at) scroll = way[i - 1].val + (way[i].val - way[i - 1].val) * kk;
    }
  }

  // i messaggi che escono in alto sfumano (26 px) quando la chat e scorsa: nessuna bolla tagliata di netto
  useLayoutEffect(() => {
    const main = holder.current?.parentElement;
    if (!main) return;
    const px = 0;
    const g = px > 0 ? `linear-gradient(to bottom, transparent 0, #000 ${px}px)` : "none";
    main.style.maskImage = g;
    main.style.webkitMaskImage = g;
  });
  return (
    <div ref={holder} style={{ position: "relative", transform: `translateY(${-scroll}px)` }}>
      <div className={styles.thread}>
        {items.map((it, i) => {
          const ci = i - RES;
          const isCard = ci >= 0 && ci <= 2;
          return (
            <div key={it.id} ref={(el) => { refs.current[i] = el; }} style={appearStyle(t, it.at)}>
              {isCard ? (
                <div style={h ? { height: m && t >= finalAt[ci] ? h.hP[ci] + (h.hF[ci] - h.hP[ci]) * kOf(ci) : h.hP[ci], overflow: "hidden" } : undefined}>
                  <SearchCard i={ci} phase={phaseOf(ci)} t={t} />
                </div>
              ) : (
                it.node
              )}
            </div>
          );
        })}
      </div>
      {[0, 1, 2].flatMap((i) =>
        [...PENDING[i], FINAL[i]].map((p) => (
          <div key={`${i}-${p}`} ref={(el) => { probes.current[`${i}-${p}`] = el; }} style={{ position: "absolute", left: 0, right: 0, top: 0, visibility: "hidden", pointerEvents: "none" }}>
            <SearchCard i={i} phase={p} t={0} />
          </div>
        )),
      )}
      {m &&
        items.map((it, i) =>
          it.dots && t >= it.at - DOTS_S && t < it.at ? (
            <div key={`d${it.id}`} style={{ position: "absolute", left: 0, top: m.pos[i].top - shrinkUpTo(i - 1) }}>
              <Thinking t={t} />
            </div>
          ) : null,
        )}
    </div>
  );
};
