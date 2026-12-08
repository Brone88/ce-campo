import { useCallback, useEffect, useRef, useState } from "react";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { ensurePushSubscription, readPushDeviceStatus, resetPushSubscription, syncPushSubscription } from "../../core/push";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import form from "../player/Form.module.css";
import g from "./Gestore.module.css";

type State = "checking" | "inactive" | "active" | "unconfirmed" | "blocked" | "unsupported" | "ios" | "failed";

/** iPhone e iPad (anche quello che si presenta come Mac, ma con il tocco) fuori dalla schermata Home e senza PushManager. */
function needsHomeScreen(): boolean {
  const iosLike = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) || (navigator as { standalone?: boolean }).standalone === true;
  return iosLike && !standalone && !("PushManager" in window);
}

const supported = () => typeof Notification !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;

/** Stato di questo dispositivo, senza chiedere mai il permesso: con il permesso già concesso riallinea l'iscrizione. */
async function readState(vapid: string): Promise<State> {
  if (needsHomeScreen()) return "ios";
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission === "granted") return (await syncPushSubscription(vapid)) === "subscribed" ? await activeOrUnconfirmed() : "inactive";
  return "inactive";
}

/** Attivo sul dispositivo: il server dice se l'ultima notifica da confermare non è stata confermata (#113). Un errore di lettura non toglie lo stato «attive». */
async function activeOrUnconfirmed(): Promise<State> {
  try {
    return (await readPushDeviceStatus())?.stale ? "unconfirmed" : "active";
  } catch {
    return "active";
  }
}

const TEXT: Record<State, CopyKey | null> = {
  checking: "common.loading",
  inactive: "gestore.device.inactive",
  active: "gestore.device.active",
  unconfirmed: "gestore.device.unconfirmed",
  blocked: "gestore.device.blocked",
  unsupported: "gestore.device.unsupported",
  ios: "gestore.device.ios",
  failed: "gestore.device.failed",
};

/** «Questo dispositivo» di Canali e notifiche: stato delle push e unico punto in cui si attivano (il permesso si chiede solo al clic). */
export function DevicePush() {
  const t = useCopy();
  const vapid = useVapidPublicKey();
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const token = useRef(0);
  // un clic in corso: il suo esito vale più di una rilettura causata dal focus durante la richiesta del permesso
  const busyRef = useRef(false);

  const check = useCallback(async () => {
    if (!vapid || busyRef.current) return;
    const mine = ++token.current;
    let next: State;
    try {
      next = await readState(vapid);
    } catch {
      next = "inactive";
    }
    // una lettura più recente (o un clic) vale di più; un errore già mostrato resta finché non cambia davvero qualcosa
    if (mine === token.current) setState((cur) => (cur === "failed" && next === "inactive" ? cur : next));
  }, [vapid]);

  useEffect(() => {
    void check();
    const onVisible = () => document.visibilityState === "visible" && void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    return () => {
      token.current++;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
  }, [check]);

  if (!vapid) return null;

  const enable = async () => {
    const mine = ++token.current;
    busyRef.current = true;
    setBusy(true);
    let next: State;
    try {
      const result = await ensurePushSubscription(vapid);
      if (result === "subscribed") next = "active";
      else if (result === "failed") next = "failed";
      else if (result === "unsupported") next = needsHomeScreen() ? "ios" : "unsupported";
      else next = typeof Notification !== "undefined" && Notification.permission === "denied" ? "blocked" : "inactive";
    } catch {
      next = "failed";
    }
    busyRef.current = false;
    setBusy(false);
    if (mine === token.current) setState(next);
  };

  const reenable = async () => {
    const mine = ++token.current;
    busyRef.current = true;
    setBusy(true);
    let next: State;
    try {
      const result = await resetPushSubscription(vapid);
      if (result === "subscribed") next = await activeOrUnconfirmed();
      else if (result === "denied") next = "blocked";
      else if (result === "unsupported") next = needsHomeScreen() ? "ios" : "unsupported";
      else next = "failed";
    } catch {
      next = "failed";
    }
    busyRef.current = false;
    setBusy(false);
    if (mine === token.current) setState(next);
  };

  const key = TEXT[state];
  const badge: CopyKey | null = state === "active" ? "gestore.device.state.active" : state === "unconfirmed" ? "gestore.device.state.unconfirmed" : state === "blocked" ? "gestore.device.state.blocked" : state === "inactive" || state === "failed" ? "gestore.device.state.inactive" : null;
  return (
    <section className={g.card} data-provider="device" aria-labelledby="device-heading">
      <h2 id="device-heading" className={g.cardTitle}>
        {t("gestore.device.title")}
      </h2>
      {badge && (
        <div className={g.badges}>
          <span className={`${g.badge} ${state === "active" ? g.primary : ""}`}>{t(badge)}</span>
        </div>
      )}
      {key && (
        <p className={state === "failed" || state === "unconfirmed" ? form.error : g.muted} role={state === "failed" ? "alert" : state === "checking" || state === "unconfirmed" ? "status" : undefined}>
          {t(key)}
        </p>
      )}
      {(state === "inactive" || state === "failed") && (
        <ActionButton disabled={busy} onClick={() => void enable()}>
          {t("gestore.device.enable")}
        </ActionButton>
      )}
      {state === "unconfirmed" && (
        <ActionButton disabled={busy} onClick={() => void reenable()}>
          {t("gestore.device.reenable")}
        </ActionButton>
      )}
    </section>
  );
}
