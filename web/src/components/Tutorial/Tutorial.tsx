/**
 * Tutorial al primo accesso (Trello #64): carosello di schede (clip, titolo, corpo) in un <dialog> modale.
 * Le schede stanno in `public/tutorial/<serie>.json` (stessa fonte della landing); il copy dell'app ha solo il guscio.
 * `TutorialHost` carica il JSON e apre da solo la prima volta della sessione; Account e le verifiche in diretta
 * lo guidano con `openTutorial` / `closeTutorial` (vedi tutorialStore).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../core/api";
import { ME_KEY, useMe } from "../../core/session";
import { interpolate } from "../../copy/it";
import { cx } from "../../lib/cx";
import { useBrandVars, useCopy } from "../../lib/useCopy";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { ActionButton } from "../ActionButton/ActionButton";
import { CheckField } from "../CheckField/CheckField";
import { openDialogCount, registerDialog, subscribeDialogs } from "../Dialog/openDialogs";
import { Icon } from "../Icon/Icon";
import { useToast } from "../Toast/Toast";
import { closeTutorial, getTutorialState, markTutorialSeen, openTutorial, tutorialSeen, useTutorialState, type TutorialSeries } from "./tutorialStore";
import styles from "./Tutorial.module.css";

interface SlideMedia {
  webm?: string;
  mp4?: string;
  poster: string;
  alt: string;
}
interface SlideData {
  id: string;
  title: string;
  body: string;
  media: SlideMedia;
  surfaces?: string[];
  mediaWide?: SlideMedia | null;
}
interface TutorialData {
  version: number;
  series: string;
  slides: SlideData[];
}

/** Scheda pronta per l'app: testi interpolati, percorsi dei media risolti e con `?v=<version>`. */
interface Slide {
  id: string;
  title: string;
  body: string;
  alt: string;
  webm?: string;
  mp4?: string;
  poster: string;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const base = () => `${import.meta.env.BASE_URL ?? "/"}tutorial/`;

async function loadData(serie: TutorialSeries): Promise<TutorialData> {
  const res = await fetch(`${base()}${serie}.json`);
  if (!res.ok) throw new Error(`tutorial_${res.status}`);
  const data = (await res.json()) as TutorialData;
  if (!data || !Array.isArray(data.slides)) throw new Error("tutorial_format");
  return data;
}

function useTutorialSlides(serie: TutorialSeries, enabled: boolean) {
  const vars = useBrandVars();
  const q = useQuery({ queryKey: ["tutorial", serie], queryFn: () => loadData(serie), enabled, staleTime: Infinity, retry: false });
  const slides = useMemo<Slide[] | null>(() => {
    const data = q.data;
    if (!data) return null;
    const url = (p?: string) => (p ? `${base()}${p}?v=${data.version}` : undefined);
    return data.slides
      .filter((s) => (s.surfaces ?? ["app", "landing"]).includes("app"))
      .map((s) => ({
        id: s.id,
        title: interpolate(s.title, vars),
        body: interpolate(s.body, vars),
        alt: interpolate(s.media.alt, vars),
        webm: url(s.media.webm),
        mp4: url(s.media.mp4),
        poster: url(s.media.poster)!,
      }));
  }, [q.data, vars]);
  return { slides, failed: q.isError };
}

function preload(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = src;
  });
}

const subscribeVisible = (fn: () => void) => {
  document.addEventListener("visibilitychange", fn);
  return () => document.removeEventListener("visibilitychange", fn);
};
const useVisible = () => useSyncExternalStore(subscribeVisible, () => document.visibilityState === "visible", () => true);
const useDialogCount = () => useSyncExternalStore(subscribeDialogs, () => openDialogCount(true), () => 0);

interface HostProps {
  serie: TutorialSeries;
  /** La pagina e il contesto permettono l'apertura da sola (es. Home del giocatore, calendario del gestore con telefono verificato). */
  autoOpen?: boolean;
  /** La pagina ha finito di caricare. */
  ready?: boolean;
}

/**
 * Montato dove il tutorial può comparire. Con `autoOpen` apre da solo, una volta per sessione, se l'utente non l'ha nascosto
 * e solo quando il JSON e il primo poster sono pronti (se non si caricano non dice nulla). Mostra il dialog quando lo store lo chiede.
 */
export function TutorialHost({ serie, autoOpen = false, ready = true }: HostProps) {
  const t = useCopy();
  const toast = useToast();
  const me = useMe().data;
  const state = useTutorialState();
  const shown = state?.serie === serie;
  const visible = useVisible();
  const dialogs = useDialogCount();
  const role = serie === "gestore" ? "gestore" : "player";
  const eligible = autoOpen && ready && visible && dialogs === 0 && !state && me?.user.role === role && me.tutorialHidden === false && !tutorialSeen(serie);
  const { slides, failed } = useTutorialSlides(serie, shown || eligible);

  useEffect(() => {
    if (!eligible || !slides?.length) return;
    let cancelled = false;
    void preload(slides[0]!.poster).then((ok) => {
      if (cancelled || !ok || openDialogCount(true) !== 0 || tutorialSeen(serie)) return;
      openTutorial(serie);
    });
    return () => {
      cancelled = true;
    };
  }, [eligible, slides, serie]);

  // aperto da Account ma il JSON non si carica: avviso e niente dialog
  useEffect(() => {
    if (shown && failed) {
      toast(t("tutorial.error"));
      closeTutorial();
    }
  }, [shown, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  // la pagina che ospita il tutorial se ne va con il dialog aperto: si chiude, e per l'apertura automatica la sessione lo segna visto
  useEffect(
    () => () => {
      const s = getTutorialState();
      if (s?.serie !== serie) return;
      if (!s.fromAccount) markTutorialSeen(serie);
      closeTutorial();
    },
    [serie],
  );

  if (!shown || !state || !slides?.length || !me) return null;
  return <Tutorial serie={serie} slides={slides} fromAccount={state.fromAccount} saved={me.tutorialHidden === true} />;
}

interface TutorialProps {
  serie: TutorialSeries;
  slides: Slide[];
  fromAccount: boolean;
  /** Valore salvato sul profilo: la casella parte da qui. */
  saved: boolean;
}

function Tutorial({ serie, slides, fromAccount, saved }: TutorialProps) {
  const t = useCopy();
  const qc = useQueryClient();
  const reduced = useMediaQuery(REDUCED_MOTION);
  const total = slides.length;
  const [active, setActive] = useState(0);
  const [checked, setChecked] = useState(saved);
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const dlg = useRef<HTMLDialogElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const slideEls = useRef<Array<HTMLDivElement | null>>([]);
  const videos = useRef<Array<HTMLVideoElement | null>>([]);
  const firstTitle = useRef<HTMLHeadingElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  // salto programmato (pulsanti, pallini, tastiera): i pallini ignorano le schede attraversate nello scorrimento
  const jumping = useRef<{ to: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const opener = useRef<Element | null>(null);
  const checkedRef = useRef(checked);
  checkedRef.current = checked;
  const done = useRef(false);

  // apertura: il fuoco va sul titolo della prima scheda; alla chiusura torna a chi aveva aperto
  useLayoutEffect(() => {
    const d = dlg.current;
    if (!d) return;
    opener.current = document.activeElement;
    let unregister: (() => void) | null = null;
    if (!d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
      unregister = registerDialog();
    }
    firstTitle.current?.focus();
    return () => {
      unregister?.();
      if (d.open && typeof d.close === "function") d.close();
      else d.removeAttribute("open");
      const o = opener.current;
      if (o instanceof HTMLElement && o.isConnected) o.focus();
    };
  }, []);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    if (!fromAccount) markTutorialSeen(serie);
    const hidden = checkedRef.current;
    if (hidden !== saved) {
      qc.setQueryData(ME_KEY, (m: { tutorialHidden: boolean } | null | undefined) => (m ? { ...m, tutorialHidden: hidden } : m));
      // un errore nel salvataggio non blocca la chiusura: si rilegge il profilo e la casella torna al valore vero
      void api.me.setTutorialHidden({ hidden }).catch(() => qc.invalidateQueries({ queryKey: ME_KEY }));
    }
    closeTutorial();
  };
  const requestClose = () => {
    const d = dlg.current;
    if (d && d.open && typeof d.close === "function") d.close(); // l'evento `close` porta a finish()
    else finish();
  };

  const goTo = (i: number) => {
    const n = Math.max(0, Math.min(total - 1, i));
    setActive(n);
    if (jumping.current) clearTimeout(jumping.current.timer);
    jumping.current = { to: n, timer: setTimeout(() => (jumping.current = null), 800) };
    track.current?.scrollTo?.({ left: n * track.current.clientWidth, behavior: reduced ? "auto" : "smooth" });
    // la scheda lasciata diventa inert e «Indietro» sparisce sulla prima: il focus non deve cadere fuori dal dialog
    requestAnimationFrame(() => {
      const el = document.activeElement;
      const d = dlg.current;
      if (!d || (d.contains(el) && !track.current?.contains(el))) return;
      const next = buttons.current?.querySelector<HTMLElement>("button:last-of-type, a:last-of-type");
      (next ?? d).focus();
    });
  };

  // i pallini seguono lo scorrimento a dito
  useEffect(() => {
    const root = track.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const i = Number((e.target as HTMLElement).dataset.index);
          const j = jumping.current;
          if (j && i !== j.to) continue;
          if (j) {
            clearTimeout(j.timer);
            jumping.current = null;
          }
          setActive(i);
        }
      },
      { root, threshold: 0.6 },
    );
    slideEls.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [total]);

  // il video parte solo nella scheda attiva; le altre stanno in pausa all'inizio
  useEffect(() => {
    videos.current.forEach((v, i) => {
      if (!v) return;
      if (i === active) {
        const p = v.play?.();
        if (p && typeof p.catch === "function") p.catch(() => undefined);
      } else {
        v.pause?.();
        try {
          v.currentTime = 0;
        } catch {
          /* video non ancora caricato */
        }
      }
    });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
    } else if (e.key === "ArrowRight") goTo(active + 1);
    else if (e.key === "ArrowLeft") goTo(active - 1);
    else if (e.key === "Home") goTo(0);
    else if (e.key === "End") goTo(total - 1);
    else return;
    if (e.key !== "Escape") e.preventDefault();
  };

  const last = active === total - 1;
  const markBroken = (id: string) => setBroken((b) => new Set(b).add(id));

  return (
    <dialog ref={dlg} tabIndex={-1} className={cx(styles.dialog, serie === "gestore" && styles.wide)} aria-label={t("tutorial.label")} onKeyDown={onKeyDown} onClose={finish}>
      <div className={styles.bar}>
        <span className={styles.counter}>{t("tutorial.counter", { n: active + 1, total })}</span>
        <button type="button" className={styles.close} onClick={requestClose} aria-label={t("ui.closeLabel")}>
          <span className={styles.glyph}>
            <Icon name="close" />
          </span>
        </button>
      </div>

      <div ref={track} className={styles.track} aria-roledescription="carousel">
        {slides.map((s, i) => {
          const isActive = i === active;
          const hasVideo = !reduced && !!(s.webm || s.mp4);
          return (
            <div
              key={s.id}
              ref={(el) => void (slideEls.current[i] = el)}
              data-index={i}
              className={styles.slide}
              role="group"
              aria-roledescription="slide"
              aria-label={t("tutorial.counter", { n: i + 1, total })}
              inert={!isActive}
            >
              <div className={styles.media}>
                {hasVideo ? (
                  <video
                    ref={(el) => void (videos.current[i] = el)}
                    className={styles.clip}
                    poster={s.poster}
                    muted
                    loop
                    playsInline
                    preload={isActive || i === active + 1 ? "auto" : "none"}
                    aria-label={s.alt}
                  >
                    {/* MP4 prima: un errore di decodifica della WebM non passa alla source successiva, e l'MP4 è più leggero */}
                    {s.mp4 && <source src={s.mp4} type="video/mp4" />}
                    {s.webm && <source src={s.webm} type="video/webm" />}
                  </video>
                ) : (
                  !broken.has(s.id) && <img className={styles.clip} src={s.poster} alt={s.alt} onError={() => markBroken(s.id)} />
                )}
              </div>
              <div className={styles.text}>
                <div aria-live="polite" className={styles.titleLive}>
                  <h2 ref={i === 0 ? firstTitle : undefined} tabIndex={-1} className={styles.title}>
                    {s.title}
                  </h2>
                </div>
                <p className={styles.copy}>{s.body}</p>
              </div>
            </div>
          );
        })}
      </div>

      <div className={styles.dots}>
        {slides.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={styles.dot}
            aria-label={t("tutorial.dot", { n: i + 1, total, title: s.title })}
            aria-current={i === active ? "true" : undefined}
            onClick={() => goTo(i)}
          />
        ))}
      </div>

      <div className={styles.check}>
        <CheckField checked={checked} onChange={setChecked} label={t("tutorial.dontShow")} />
      </div>

      <div ref={buttons} className={cx(styles.buttons, active === 0 && styles.single)}>
        {active > 0 && (
          <ActionButton variant="secondary" onClick={() => goTo(active - 1)}>
            {t("tutorial.back")}
          </ActionButton>
        )}
        <ActionButton onClick={() => (last ? requestClose() : goTo(active + 1))}>{last ? t("tutorial.done") : t("tutorial.next")}</ActionButton>
      </div>
    </dialog>
  );
}
