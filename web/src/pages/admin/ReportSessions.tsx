import { useId, useState } from "react";
import { useQuery, type InfiniteData, type UseInfiniteQueryResult } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { Icon } from "../../components/Icon/Icon";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, type ReportSessionExplanation, type ReportSessionItem, type ReportSessions as SessionsPage } from "../../admin/api";
import { formatEstimate, formatSessionDate } from "../../admin/format";
import { Badge, LoadError, Loading, ui } from "../../admin/ui";
import styles from "./ReportSessions.module.css";

type State = ReportSessionItem["state"];
const STATE_KEY: Record<State, CopyKey> = { blocked: "adm.rp.ses.state.blocked", active: "adm.rp.ses.state.active", closed: "adm.rp.ses.state.closed" };
const STATE_TONE = { blocked: "bad", active: "ok", closed: "muted" } as const;
const TITLE_KEY: Record<State, CopyKey> = { blocked: "adm.rp.ses.dlg.title.blocked", active: "adm.rp.ses.dlg.title.active", closed: "adm.rp.ses.dlg.title.closed" };
const ROLE_KEY: Record<string, CopyKey> = { player: "adm.rp.ses.role.player", gestore: "adm.rp.ses.role.gestore" };
const CHANNEL_KEY: Record<string, CopyKey> = { pwa: "adm.rp.ch.pwa", whatsapp: "adm.rp.ch.whatsapp", telegram: "adm.rp.ch.telegram", voice: "adm.rp.ses.ch.voice" };
const BLOCK_KEY: Record<NonNullable<ReportSessionExplanation["blockReason"]>, CopyKey> = {
  rate_limit_hour: "adm.rp.ses.fb.rate_limit_hour",
  rate_limit_day: "adm.rp.ses.fb.rate_limit_day",
  agent_error: "adm.rp.ses.fb.agent_error",
  voice_start_failed: "adm.rp.ses.fb.voice_start_failed",
  voice_max_duration: "adm.rp.ses.fb.voice_max_duration",
  plan_daily_cap: "adm.rp.ses.fb.plan_daily_cap",
};
const END_KEY: Record<NonNullable<ReportSessionExplanation["endReason"]>, CopyKey> = {
  idle: "adm.rp.ses.fb.closed_idle",
  reset: "adm.rp.ses.fb.closed_reset",
  hangup: "adm.rp.ses.fb.closed_hangup",
  cleanup: "adm.rp.ses.fb.closed_cleanup",
};

/** Il motivo dello stato, dai campi della sessione: testi fissi, veri anche se lo stato cambia dopo la spiegazione. */
function reasonKey(x: Pick<ReportSessionExplanation, "state" | "blockReason" | "endReason">, kind: ReportSessionItem["kind"]): CopyKey | null {
  if (x.state === "blocked") return x.blockReason ? BLOCK_KEY[x.blockReason] : null;
  if (x.state === "active") return kind === "voice" ? "adm.rp.ses.fb.active_voice" : "adm.rp.ses.fb.active";
  return x.endReason ? END_KEY[x.endReason] : null;
}

interface Props {
  tab: "pertinenti" | "non-pertinenti";
  query: UseInfiniteQueryResult<InfiniteData<SessionsPage>, Error>;
}

/** Elenco di sessioni a righe apribili (docs/07, Trello #72): riga con stato e prezzo presunto, pannello con i contatori e «Dettagli». */
export function ReportSessions({ tab, query }: Props) {
  const t = useCopy();
  const [detail, setDetail] = useState<ReportSessionItem | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const explanation = useQuery({
    queryKey: ["admin", "report", "explanation", detail?.id],
    queryFn: () => adminApi.reportSessionExplanation(detail!.id),
    enabled: detail !== null,
    // ogni apertura e' un accesso al sommario e va nell'audit: niente cache tra un'apertura e l'altra
    gcTime: 0,
    staleTime: 0,
    // una richiesta = una riga di audit: niente riletture al ritorno sulla finestra o alla riconnessione, niente nuovi tentativi
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  if (query.isPending) return <Loading />;
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const first = query.data.pages[0]!;
  const items = query.data.pages.flatMap((p) => p.items);
  const label = (c: string) => (CHANNEL_KEY[c] ? t(CHANNEL_KEY[c]!) : c);
  const who = (x: ReportSessionItem) => [x.actorRole && ROLE_KEY[x.actorRole] ? t(ROLE_KEY[x.actorRole]!) : null, label(x.channel)].filter(Boolean).join(" · ");
  const n = (tab === "pertinenti" ? first.counts?.relevant : first.counts?.notRelevant) ?? 0;
  const headline = [n === 1 ? t("adm.rp.ses.countOne") : t("adm.rp.ses.count", { n }), t("adm.rp.ses.total", { amount: formatEstimate(first.totalCostMicros ?? 0) })].join(" · ");
  const dash = t("adm.rp.ses.noValue");
  const num = (n: number | null) => (n === null ? dash : String(n));

  return (
    <div>
      <div className={styles.summary}>
        <p className={styles.count}>
          {headline} {first.totalPartial && <Badge tone="warn">{t("adm.rp.ses.partial")}</Badge>}
        </p>
        {first.costsUpdatedAt && <p className={styles.updated}>{t("adm.rp.ses.updated", { date: formatSessionDate(first.costsUpdatedAt) })}</p>}
      </div>

      {items.length === 0 ? (
        <p className={ui.empty}>{t(tab === "pertinenti" ? "adm.rp.ses.emptyRelevant" : "adm.rp.ses.emptyOfftopic")}</p>
      ) : (
        <ul className={styles.list}>
          {items.map((x) => (
            <SessionRow key={x.id} item={x} open={openId === x.id} who={who(x)} onToggle={() => setOpenId(openId === x.id ? null : x.id)} onDetails={() => setDetail(x)} num={num} />
          ))}
        </ul>
      )}

      {query.hasNextPage && (
        <div className={styles.more}>
          <ActionButton variant="tertiary" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t("adm.rp.ses.more")}
          </ActionButton>
        </div>
      )}

      <Dialog
        open={detail !== null}
        eyebrow={detail ? t("adm.rp.ses.dlg.eyebrow", { date: formatSessionDate(detail.startedAt).toLocaleUpperCase("it-IT") }) : undefined}
        title={detail ? t(TITLE_KEY[explanation.data?.state ?? detail.state]) : ""}
        onClose={() => setDetail(null)}
        hideClose
        actions={
          <ActionButton variant="secondary" size="sm" onClick={() => setDetail(null)}>
            {t("adm.rp.ses.dlg.close")}
          </ActionButton>
        }
      >
        {detail && <DetailsBody query={explanation} kind={detail.kind} />}
      </Dialog>
    </div>
  );
}

function SessionRow({ item: x, open, who, onToggle, onDetails, num }: { item: ReportSessionItem; open: boolean; who: string; onToggle: () => void; onDetails: () => void; num: (n: number | null) => string }) {
  const t = useCopy();
  const panelId = useId();
  const date = formatSessionDate(x.startedAt);
  return (
    <li className={open ? `${styles.item} ${styles.open}` : styles.item}>
      <button type="button" className={styles.row} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        <span className={styles.chevron}>
          <Icon name="chevron-right" />
        </span>
        <span className={styles.when}>{date}</span>
        <span className={styles.who}>{who}</span>
        <Badge tone={STATE_TONE[x.state]}>{t(STATE_KEY[x.state])}</Badge>
        {x.pertinence === "pending" && <Badge tone="warn">{t("adm.rp.ses.pending")}</Badge>}
        <span className={styles.price}>
          <span className={ui.srOnly}>{t("adm.rp.ses.price")}</span>
          {formatEstimate(x.priceMicros)}
        </span>
        {x.partial && <Badge tone="warn">{t("adm.rp.ses.partial")}</Badge>}
      </button>
      <div id={panelId} className={styles.panel} hidden={!open}>
        {x.partial && <p className={styles.hint}>{t("adm.rp.ses.partialHint")}</p>}
        <dl className={styles.metrics}>
          <div>
            <dt className={styles.metricLabel}>{t("adm.rp.ses.msgIn")}</dt>
            <dd className={styles.metricValue}>{num(x.messagesIn)}</dd>
          </div>
          <div>
            <dt className={styles.metricLabel}>{t("adm.rp.ses.msgOut")}</dt>
            <dd className={styles.metricValue}>{num(x.messagesOut)}</dd>
          </div>
          <div>
            <dt className={styles.metricLabel}>{t("adm.rp.ses.minutes")}</dt>
            <dd className={styles.metricValue}>{num(x.minutes)}</dd>
          </div>
        </dl>
        <ActionButton variant="secondary" size="sm" className={styles.details} onClick={onDetails}>
          {t("adm.rp.ses.details")}
        </ActionButton>
      </div>
    </li>
  );
}

function DetailsBody({ kind, query }: { kind: ReportSessionItem["kind"]; query: { isPending: boolean; isError: boolean; data?: ReportSessionExplanation; refetch: () => unknown } }) {
  const t = useCopy();
  if (query.isPending) return <p role="status">{t("adm.rp.ses.dlg.loading")}</p>;
  if (query.isError || !query.data) {
    return (
      <div className={styles.dialogBody}>
        <p role="alert">{t("adm.rp.ses.dlg.error")}</p>
        <div>
          <ActionButton variant="tertiary" size="xs" onClick={() => void query.refetch()}>
            {t("adm.retry")}
          </ActionButton>
        </div>
      </div>
    );
  }
  const e = query.data;
  const key = reasonKey(e, kind);
  return (
    <div className={styles.dialogBody}>
      <p>
        <Badge tone={STATE_TONE[e.state]}>{t(STATE_KEY[e.state])}</Badge>
      </p>
      {key && <p>{t(key, { min: e.idleMinutes })}</p>}
      {e.summary && <p>{e.summary}</p>}
      {e.source && <p className={styles.dialogFoot}>{t(e.source === "llm" ? "adm.rp.ses.dlg.foot" : "adm.rp.ses.dlg.fallbackFoot")}</p>}
    </div>
  );
}
