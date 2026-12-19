import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PrimaryChannel } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError } from "../../core/api";
import { BackLink } from "../../components/BackLink/BackLink";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";

const CHANNELS_KEY = ["me", "channels"] as const;

/** Collegamento Telegram: deep link, attesa del messaggio al bot (polling) e conferma dalla PWA. */
export function TelegramFlow({ onDone, label }: { onDone: () => void; label?: string }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const [started, setStarted] = useState(false);

  const start = useMutation({
    mutationFn: () => api.me.telegramLinkStart(),
    onSuccess: (r) => {
      setStarted(true);
      window.open(r.url, "_blank", "noopener");
    },
    onError: () => toast(t("err.generic")),
  });
  const status = useQuery({
    queryKey: ["me", "telegram-link"],
    queryFn: () => api.me.telegramLinkStatus(),
    enabled: started,
    refetchInterval: 2000,
  });
  const confirm = useMutation({
    mutationFn: () => api.me.telegramLinkConfirm(),
    onSuccess: (r) => {
      qc.setQueryData(CHANNELS_KEY, r);
      setStarted(false);
      onDone();
    },
    onError: () => toast(t("err.generic")),
  });
  const completed = status.data?.status === "completed";
  useEffect(() => {
    if (completed) onDone();
  }, [completed, onDone]);
  const cancel = useMutation({
    mutationFn: () => api.me.telegramLinkCancel(),
    onSettled: () => setStarted(false),
  });

  if (!started) {
    return (
      <ActionButton disabled={start.isPending} onClick={() => start.mutate()}>
        {label ?? t("account.collega-telegram")}
      </ActionButton>
    );
  }
  const s = status.data;
  if (s?.status === "completed") return null;
  return (
    <div className={form.form}>
      {s?.status === "claimed" ? (
        <>
          <InfoNote>{t("channels.telegramClaimed", { name: s.display ?? "" })}</InfoNote>
          <ActionButton disabled={confirm.isPending} onClick={() => confirm.mutate()}>
            {t("channels.confirm")}
          </ActionButton>
        </>
      ) : (
        <InfoNote>{t("channels.telegramWaiting")}</InfoNote>
      )}
      <ActionButton variant="tertiary" onClick={() => cancel.mutate()}>
        {t("action.annulla")}
      </ActionButton>
    </div>
  );
}

/** Collegamento WhatsApp: codice da inviare al numero del servizio (wa.me) e polling dell'esito. */
export function WhatsAppFlow({ onDone, label }: { onDone: () => void; label?: string }) {
  const t = useCopy();
  const toast = useToast();
  const [link, setLink] = useState<{ code: string; linkUrl: string } | null>(null);

  const start = useMutation({
    mutationFn: () => api.me.whatsappLinkStart(),
    onSuccess: (r) => setLink({ code: r.code, linkUrl: r.linkUrl }),
    onError: () => toast(t("err.generic")),
  });
  const status = useQuery({
    queryKey: ["me", "whatsapp-link"],
    queryFn: () => api.me.whatsappLinkStatus(),
    enabled: link !== null,
    refetchInterval: 2000,
  });
  const completed = status.data?.status === "completed";
  useEffect(() => {
    if (completed) onDone();
  }, [completed, onDone]);

  if (completed) return null;
  if (!link) {
    return (
      <ActionButton disabled={start.isPending} onClick={() => start.mutate()}>
        {label ?? t("channels.linkWhatsapp")}
      </ActionButton>
    );
  }
  return (
    <div className={form.form}>
      <InfoNote>{t("channels.whatsappCode", { code: link.code })}</InfoNote>
      <ActionButton href={link.linkUrl}>{t("channels.openWhatsapp")}</ActionButton>
      <ActionButton variant="tertiary" onClick={() => setLink(null)}>
        {t("action.annulla")}
      </ActionButton>
    </div>
  );
}

/** UC24 «Come ti contattiamo»: WhatsApp, Telegram, Email. */
export function Channels() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: () => api.me.channels() });
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: CHANNELS_KEY }), [qc]);

  const primary = useMutation({
    mutationFn: (provider: PrimaryChannel["provider"]) => api.me.setPrimaryChannel({ provider }),
    onSuccess: (r) => qc.setQueryData(CHANNELS_KEY, r),
    onError: () => toast(t("err.generic")),
  });
  const linkEmail = useMutation({
    mutationFn: () => api.me.linkEmail(),
    onSuccess: (r) => qc.setQueryData(CHANNELS_KEY, r),
    onError: (e) => toast(t(e instanceof ApiError && e.code === "email_in_use" ? "contactChange.err.emailInUse" : "err.generic")),
  });

  const label = { whatsapp: t("account.whatsapp"), telegram: t("account.telegram"), email: t("account.email") } as const;

  return (
    <PlayerFrame>
      <BackLink to="/account">{t("account.back")}</BackLink>
      <section>
        <p className={styles.heading}>{t("account.le-tue-comunicazioni")}</p>
        <h1 className={styles.title}>{t("account.il-tuo-agente-dove-vuoi-tu")}</h1>
        <p className={styles.lede}>{t("account.scegli-il-tuo-canale-preferito-per-g")}</p>
      </section>
      <div className={form.form}>
        {(channels.data?.channels ?? []).map((c) => {
          const excluded = c.provider === "whatsapp" && !!c.planExcluded;
          const emailToVerify = c.provider === "email" && !c.linked && !c.available;
          return (
          <section key={c.provider} className={form.channelCard}>
            <h2 className={form.cardTitle}>{label[c.provider]}</h2>
            {excluded ? (
              <>
                <p className={form.status}>{t("channels.whatsappPlan")}</p>
                <ActionButton variant="tertiary" to="/account/piano">
                  {t("channels.whatsappPlanLink")}
                </ActionButton>
              </>
            ) : (
              <>
                <p className={form.status}>{c.linked ? t("account.collegato") : emailToVerify ? t("channels.emailToVerify") : t("account.da-collegare")}</p>
                {c.isPrimary && <p className={form.status}>{t("account.canale-principale")}</p>}
                {c.linked && !c.isPrimary && (
                  <ActionButton variant="tertiary" disabled={primary.isPending} onClick={() => primary.mutate(c.provider)}>
                    {t("account.usa-come-principale")}
                  </ActionButton>
                )}
                {emailToVerify ? (
                  <ActionButton variant="tertiary" to="/account/verifiche">
                    {t("verify.email")}
                  </ActionButton>
                ) : (
                  !c.linked && !c.available && <p className={form.status}>{t("channels.unavailable")}</p>
                )}
                {!c.linked && c.available && c.provider === "telegram" && <TelegramFlow onDone={refresh} />}
                {!c.linked && c.available && c.provider === "whatsapp" && <WhatsAppFlow onDone={refresh} />}
                {!c.linked && c.available && c.provider === "email" && (
                  <ActionButton disabled={linkEmail.isPending} onClick={() => linkEmail.mutate()}>
                    {t("channels.linkEmail")}
                  </ActionButton>
                )}
              </>
            )}
          </section>
          );
        })}
      </div>
    </PlayerFrame>
  );
}
