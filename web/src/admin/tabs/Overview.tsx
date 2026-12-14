import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { useToast } from "../../components/Toast/Toast";
import { it, type CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { adminApi, errorInfo, type AdminStructureDetail } from "../api";
import { Checklist } from "../Checklist";
import { SERVICE_STATES, checkKey, list, serviceKey } from "../labels";
import { formatCents, formatDateTime, minutesToTime } from "../format";
import { Badge, Card, ErrorBox, Line, ui } from "../ui";

type Action = "suspend" | "reactivate" | "archive" | "activate";
const TITLE: Record<Action, CopyKey> = { suspend: "adm.ov.confirmSuspend", reactivate: "adm.ov.confirmReactivate", archive: "adm.ov.confirmArchive", activate: "adm.ov.confirmReactivate" };
const TARGET: Record<Action, CopyKey> = { suspend: "adm.status.suspended", reactivate: "adm.status.active", archive: "adm.status.archived", activate: "adm.status.active" };

/** Prima fascia di chiamata utile da adesso (ora di Roma). */
function nextWindow(windows: AdminStructureDetail["callWindows"]["windows"], now = new Date()): { day: number; start: number; end: number } | null {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.find((p) => p.type === "weekday")?.value ?? "") + 1;
  const mins = (Number(parts.find((p) => p.type === "hour")?.value) % 24) * 60 + Number(parts.find((p) => p.type === "minute")?.value);
  for (let i = 0; i < 8; i++) {
    const day = ((wd - 1 + i) % 7) + 1;
    const hit = windows.filter((w) => w.dayOfWeek === day && (i > 0 || w.endMinute > mins)).sort((a, b) => a.startMinute - b.startMinute)[0];
    if (hit) return { day, start: hit.startMinute, end: hit.endMinute };
  }
  return null;
}

export function Overview({ detail }: { detail: AdminStructureDetail }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { structure: s, fields, manager, callWindows, checklist, billing } = detail;
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [problem, setProblem] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<"assign" | "invite" | "delete" | null>(null);
  const [userId, setUserId] = useState("");
  const [email, setEmail] = useState("");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  /** Stato Stripe in italiano; uno stato che non conosciamo resta com'è. */
  const subStatus = (status: string) => {
    const key = `adm.ov.sub.status.${status}` as CopyKey;
    return key in it ? t(key) : status;
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin"] });

  const change = useMutation({
    mutationFn: (a: Action) => (a === "suspend" ? adminApi.suspend(s.id) : a === "archive" ? adminApi.archive(s.id) : adminApi.activate(s.id)),
    onSuccess: async () => {
      setConfirm(null);
      setProblem(null);
      await refresh();
      toast(t("adm.ov.stateUpdated"));
    },
    onError: (e) => {
      const info = errorInfo(e);
      setProblem(Array.isArray(info.fields) ? (info.fields as string[]) : []);
    },
  });
  const remove = useMutation({
    mutationFn: () => adminApi.deleteStructure(s.id),
    onSuccess: async () => {
      setDialog(null);
      // prima via dalla scheda e fuori dalla cache: la query della struttura non deve rileggere una 404
      qc.removeQueries({ queryKey: ["admin", "structure", s.id] });
      navigate("/admin");
      await qc.invalidateQueries({ queryKey: ["admin", "structures"] });
    },
  });
  const service = useMutation({ mutationFn: (v: (typeof SERVICE_STATES)[number]) => adminApi.setServiceState(s.id, v), onSuccess: refresh });
  const assign = useMutation({
    mutationFn: (id: string | null) => adminApi.setManager(s.id, id),
    onSuccess: async () => {
      setDialog(null);
      setUserId("");
      await refresh();
    },
  });
  const invite = useMutation({
    mutationFn: () => adminApi.inviteManager(s.id, email),
    onSuccess: (r) => {
      setInviteUrl(r.inviteUrl);
      toast(t("adm.ov.inviteSent"));
    },
  });

  const activeFields = fields.filter((f) => f.status === "active");
  const types = [...new Set(activeFields.map((f) => f.footballType))].sort((a, b) => a - b);
  const next = nextWindow(callWindows.windows);
  const status = s.status;
  const missing = problem?.map((c) => checkKey(c)).filter((k): k is CopyKey => k !== null) ?? [];

  const open = (a: Action) => {
    setProblem(null);
    setConfirm(a);
  };

  return (
    <div className={ui.columns}>
      <div className={ui.stack}>
        <Card title={t("adm.ov.title")}>
          <Line label={t("adm.ov.fields")}>{activeFields.length > 0 ? `${activeFields.length} · ${t("adm.list.statFieldsFoot", { types: list(types.map(String)) }).toLowerCase()}` : t("adm.none")}</Line>
          <Line label={t("adm.ov.contact")}>{s.preferredChannel ? t(`adm.ct.${s.preferredChannel}`) : t("adm.ov.contactPhone")}</Line>
          <Line label={t("adm.ov.nextWindow")}>{next ? `${t(`adm.day.${next.day}` as CopyKey)} · ${minutesToTime(next.start)}–${minutesToTime(next.end)}` : t("adm.none")}</Line>
          <Line label={t("adm.ov.cancel")}>{s.cancellationFreeWindowMinutes == null ? t("adm.none") : t("adm.ov.cancelValue", { n: s.cancellationFreeWindowMinutes / 60 })}</Line>
          <Line label={t("adm.ov.geo")}>{s.coordinatesVerified ? t("adm.ov.geoOk") : t("adm.ov.geoKo")}</Line>
          <Line label={t("adm.ov.manager")}>{manager ? manager.name || manager.email : t("adm.ov.noManager")}</Line>
          <Line label={t("adm.ov.service")}>
            <Badge>{t(serviceKey(s.serviceState))}</Badge>
          </Line>
        </Card>
        <Card title={t("adm.ov.sub.title")}>
          {billing.subscription && (
            <Line label={t("adm.ov.sub.status")}>
              <Badge>{subStatus(billing.subscription.status)}</Badge>
            </Line>
          )}
          {billing.trialEndsAt && <Line label={t("adm.ov.sub.trialEnd")}>{formatDateTime(billing.trialEndsAt)}</Line>}
          {billing.subscription ? (
            <>
              <Line label={t("adm.ov.sub.renewal")}>{billing.subscription.currentPeriodEnd ? formatDateTime(billing.subscription.currentPeriodEnd) : t("adm.none")}</Line>
              <Line label={t("adm.ov.sub.price")}>{billing.subscription.priceCents == null ? t("adm.none") : formatCents(billing.subscription.priceCents)}</Line>
              <Line label={t("adm.ov.sub.cancel")}>
                {billing.subscription.cancelAtPeriodEnd && billing.subscription.currentPeriodEnd ? t("adm.ov.sub.cancelOn", { date: formatDateTime(billing.subscription.currentPeriodEnd) }) : t("adm.ov.sub.cancelNo")}
              </Line>
              <Line label={t("adm.ov.sub.payment")}>{billing.subscription.lastPaymentFailed ? t("adm.ov.sub.paymentKo") : t("adm.ov.sub.paymentOk")}</Line>
            </>
          ) : (
            <p>{t("adm.ov.sub.empty")}</p>
          )}
          {billing.stripeCustomerId && <Line label={t("adm.ov.sub.customer")}>{billing.stripeCustomerId}</Line>}
        </Card>
        <Checklist checklist={checklist} readyTitle={t("adm.ov.readyTitle")} readyBody={t("adm.ov.readyBody")} />
      </div>
      <div className={ui.stack}>
        <Card title={t("adm.ov.statusTitle")}>
          <p>{t("adm.ov.statusBody")}</p>
          <div className={ui.actions}>
            {status === "draft" && (
              <ActionButton size="sm" onClick={() => open("activate")}>
                {t("adm.ov.activate")}
              </ActionButton>
            )}
            {status === "active" && (
              <ActionButton variant="tertiary" size="sm" onClick={() => open("suspend")}>
                {t("adm.ov.suspend")}
              </ActionButton>
            )}
            {status === "suspended" && (
              <ActionButton variant="tertiary" size="sm" onClick={() => open("reactivate")}>
                {t("adm.ov.reactivate")}
              </ActionButton>
            )}
            {(status === "active" || status === "suspended") && (
              <ActionButton variant="tertiary" size="sm" onClick={() => open("archive")}>
                {t("adm.ov.archive")}
              </ActionButton>
            )}
            <ActionButton
              variant="tertiary"
              size="sm"
              onClick={() => {
                remove.reset();
                setDialog("delete");
              }}
            >
              {t("adm.ov.delete")}
            </ActionButton>
          </div>
        </Card>
        <Card title={t("adm.ov.manager")}>
          <p>{manager ? [manager.name, manager.email].filter(Boolean).join(" · ") : t("adm.ov.noManager")}</p>
          <div className={ui.actions}>
            <ActionButton variant="tertiary" size="sm" onClick={() => setDialog("assign")}>
              {t("adm.ov.assign")}
            </ActionButton>
            <ActionButton variant="tertiary" size="sm" onClick={() => setDialog("invite")}>
              {t("adm.ov.invite")}
            </ActionButton>
            {manager && (
              <ActionButton variant="tertiary" size="sm" onClick={() => assign.mutate(null)}>
                {t("adm.ov.remove")}
              </ActionButton>
            )}
          </div>
          <FieldBox label={t("adm.ov.serviceLabel")}>
            {(id) => (
              <FieldSelect id={id} value={s.serviceState} onChange={(e) => service.mutate(e.target.value as (typeof SERVICE_STATES)[number])}>
                {SERVICE_STATES.map((v) => (
                  <option key={v} value={v}>
                    {t(serviceKey(v))}
                  </option>
                ))}
              </FieldSelect>
            )}
          </FieldBox>
        </Card>
      </div>

      <Dialog
        open={confirm !== null}
        title={confirm ? t(TITLE[confirm]) : ""}
        onClose={() => setConfirm(null)}
        actions={
          <>
            <ActionButton variant="tertiary" size="sm" block onClick={() => setConfirm(null)}>
              {t("adm.cancel")}
            </ActionButton>
            <ActionButton size="sm" block disabled={change.isPending} onClick={() => confirm && change.mutate(confirm)}>
              {confirm ? t("adm.ov.confirmAction", { name: t(TARGET[confirm]) }) : ""}
            </ActionButton>
          </>
        }
      >
        <p>{t("adm.ov.confirmBody")}</p>
        {problem && (
          <ErrorBox>
            {t("adm.wz.activateBlocked")} {list(missing.map((k) => t(k)))}
          </ErrorBox>
        )}
      </Dialog>

      <Dialog
        open={dialog === "delete"}
        title={t("adm.ov.confirmDelete")}
        onClose={() => setDialog(null)}
        actions={
          <>
            <ActionButton variant="tertiary" size="sm" block onClick={() => setDialog(null)}>
              {t("adm.cancel")}
            </ActionButton>
            <ActionButton size="sm" block disabled={remove.isPending} onClick={() => remove.mutate()}>
              {t("adm.ov.delete")}
            </ActionButton>
          </>
        }
      >
        <p>{t("adm.ov.deleteBody")}</p>
        {remove.isError &&
          (errorInfo(remove.error).code === "future_bookings" ? (
            <ErrorBox>{t("adm.ov.deleteBlocked", { n: errorInfo(remove.error).count ?? 0 })}</ErrorBox>
          ) : (
            <ErrorBox>{errorInfo(remove.error).message ?? t("adm.loadError")}</ErrorBox>
          ))}
      </Dialog>

      <Dialog
        open={dialog === "assign"}
        title={t("adm.ov.assign")}
        onClose={() => setDialog(null)}
        actions={
          <ActionButton size="sm" block disabled={assign.isPending || !userId} onClick={() => assign.mutate(userId.trim())}>
            {t("adm.ov.assign")}
          </ActionButton>
        }
      >
        <FieldBox label={t("adm.ov.assignLabel")}>{(id) => <FieldInput id={id} value={userId} onChange={(e) => setUserId(e.target.value)} />}</FieldBox>
        {assign.isError && <ErrorBox>{errorInfo(assign.error).message ?? t("adm.loadError")}</ErrorBox>}
      </Dialog>

      <Dialog
        open={dialog === "invite"}
        title={t("adm.ov.invite")}
        onClose={() => {
          setDialog(null);
          setInviteUrl(null);
        }}
        actions={
          <ActionButton size="sm" block disabled={invite.isPending || !email} onClick={() => invite.mutate()}>
            {t("adm.ov.inviteSend")}
          </ActionButton>
        }
      >
        <FieldBox label={t("adm.ov.inviteEmail")}>{(id) => <FieldInput id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</FieldBox>
        {inviteUrl && (
          <p className={ui.small}>
            {t("adm.ov.inviteLink")}: {inviteUrl}
          </p>
        )}
        {invite.isError && <ErrorBox>{errorInfo(invite.error).message ?? t("adm.loadError")}</ErrorBox>}
      </Dialog>
    </div>
  );
}
