import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { Dialog } from "../../components/Dialog/Dialog";
import { useToast } from "../../components/Toast/Toast";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { cx } from "../../lib/cx";
import { adminApi, errorInfo, type AdminStructureDetail, type Checklist as ChecklistData } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { Checklist } from "../../admin/Checklist";
import { timeToMinutes } from "../../admin/format";
import { ErrorBox, Heading, ui } from "../../admin/ui";
import { EnvironmentRadios, FOOTBALL_TYPES } from "../../admin/tabs/Fields";
import { fieldIsValid, fromDetail, initialState, persist, type WizardField, type WizardState } from "../../admin/wizard";

const STEPS = [1, 2, 3, 4, 5, 6] as const;
const stepKey = (n: number) => `adm.wz.step${n}` as CopyKey;

/** /admin/strutture/nuova — wizard in sei passi con bozza (docs/06 §4.4). */
export function AdminWizard() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const resumeId = params.get("bozza");

  const [step, setStep] = useState(1);
  const [state, setState] = useState<WizardState>(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<ChecklistData | null>(null);
  const [done, setDone] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const exceptions = useRef<AdminStructureDetail["callWindows"]["exceptions"]>([]);
  const loaded = useRef(false);
  const hasWindows = useRef(false);

  const resume = useQuery({ queryKey: ["admin", "structure", resumeId], queryFn: () => adminApi.structure(resumeId ?? ""), enabled: Boolean(resumeId) });
  useEffect(() => {
    if (resume.data && !loaded.current) {
      loaded.current = true;
      exceptions.current = resume.data.callWindows.exceptions;
      hasWindows.current = resume.data.callWindows.windows.length > 0;
      setState(fromDetail(resume.data));
      setChecklist(resume.data.checklist);
    }
  }, [resume.data]);

  const set = <K extends keyof WizardState>(k: K, v: WizardState[K]) => setState((s) => ({ ...s, [k]: v }));
  const setField = (i: number, p: Partial<WizardField>) => setState((s) => ({ ...s, fields: s.fields.map((f, j) => (j === i ? { ...f, ...p } : f)) }));

  const save = async (): Promise<WizardState | null> => {
    setBusy(true);
    setError(null);
    try {
      const r = await persist(state, exceptions.current);
      setState(r.state);
      setChecklist(r.checklist);
      await qc.invalidateQueries({ queryKey: ["admin", "structures"] });
      return r.state;
    } catch (e) {
      const info = errorInfo(e);
      setError(info.code === "name_taken" ? t("adm.reg.nameTaken") : (info.message ?? t("adm.wz.saveError")));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const refreshChecklist = async (id: string) => {
    try {
      setChecklist((await adminApi.structure(id)).checklist);
    } catch {
      /* il riepilogo mostra l'ultima checklist nota */
    }
  };

  const saveDraft = async () => {
    if (state.name.trim() === "") return setError(t("adm.wz.needName"));
    if (await save()) toast(t("adm.wz.draftSaved"));
  };

  const invite = async () => {
    if (state.name.trim() === "") return setError(t("adm.wz.needName"));
    const saved = await save();
    if (!saved?.id) return;
    try {
      const r = await adminApi.inviteManager(saved.id, inviteEmail);
      setInviteUrl(r.inviteUrl);
      toast(t("adm.ov.inviteSent"));
    } catch (e) {
      setError(errorInfo(e).message ?? t("adm.wz.saveError"));
    }
  };

  const activate = async () => {
    const saved = await save();
    if (!saved?.id) return;
    try {
      await adminApi.activate(saved.id);
      await qc.invalidateQueries({ queryKey: ["admin"] });
      setDone(true);
    } catch (e) {
      const info = errorInfo(e);
      if (Array.isArray(info.fields)) setChecklist({ canActivate: false, blocking: info.fields as string[], warnings: checklist?.warnings ?? [] });
      setError(t("adm.wz.activateBlocked"));
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    // senza fasce già salvate, i valori mostrati al passo 4 (anche quelli predefiniti) vanno scritti
    if (step === 4 && !hasWindows.current) set("windowsTouched", true);
    if (step < 5) return setStep(step + 1);
    if (step === 5) {
      const saved = await save();
      if (saved?.id) {
        await refreshChecklist(saved.id);
        setStep(6);
      }
      return;
    }
    await activate();
  };

  const windowInvalid = !(timeToMinutes(state.from) >= 0 && timeToMinutes(state.to) > timeToMinutes(state.from));
  const first = state.fields[0];
  const channelLabel = t("adm.ov.contactPhone");

  return (
    <AdminLayout>
      <Heading eyebrow={t("adm.wz.eyebrow")} title={t("adm.wz.title")} lede={t("adm.wz.lede")} />
      <ol className={ui.segments} aria-label={t("adm.wz.stepsLabel")}>
        {STEPS.map((n) => (
          <li key={n} className={cx(ui.segment, n === step && ui.stepOn)} aria-current={n === step ? "step" : undefined}>
            {`${n}. ${t(stepKey(n))}`}
          </li>
        ))}
      </ol>
      <form onSubmit={onSubmit} className={ui.card}>
        <p className={ui.small}>{t("adm.wz.stepOf", { n: step })}</p>
        <h2 className={ui.cardTitle}>{t(stepKey(step))}</h2>

        {step === 1 && (
          <div className={ui.formGrid}>
            <FieldBox label={t("adm.wz.name")}>{(id) => <FieldInput id={id} required value={state.name} onChange={(e) => set("name", e.target.value)} />}</FieldBox>
            <FieldBox label={t("adm.wz.address")}>{(id) => <FieldInput id={id} required value={state.street} onChange={(e) => set("street", e.target.value)} />}</FieldBox>
            <FieldBox label={t("adm.wz.city")}>{(id) => <FieldInput id={id} required value={state.city} onChange={(e) => set("city", e.target.value)} />}</FieldBox>
            <FieldBox label={t("adm.wz.zip")}>{(id) => <FieldInput id={id} required inputMode="numeric" pattern="[0-9]{5}" value={state.postalCode} onChange={(e) => set("postalCode", e.target.value)} />}</FieldBox>
          </div>
        )}

        {step === 2 && (
          <div className={ui.stack}>
            {state.fields.map((f, i) => (
              <div key={i} className={ui.stack} role="group" aria-label={t("adm.wz.defaultField", { n: i + 1 })}>
                <div className={ui.formGrid}>
                  <FieldBox label={i === 0 ? t("adm.wz.firstField") : t("adm.wz.nextField")}>
                    {(id) => <FieldInput id={id} required placeholder={t("adm.wz.defaultField", { n: i + 1 })} value={f.name} onChange={(e) => setField(i, { name: e.target.value })} />}
                  </FieldBox>
                  <FieldBox label={t("adm.fld.typeLabel")}>
                    {(id) => (
                      <FieldSelect id={id} value={f.footballType} onChange={(e) => setField(i, { footballType: Number(e.target.value) })}>
                        {FOOTBALL_TYPES.map((n) => (
                          <option key={n} value={n}>
                            {t("adm.fld.type", { n })}
                          </option>
                        ))}
                      </FieldSelect>
                    )}
                  </FieldBox>
                </div>
                <EnvironmentRadios value={f.environment} onChange={(environment) => setField(i, { environment })} />
                <div className={ui.formGrid}>
                  <FieldBox label={t("adm.fld.price")}>{(id) => <FieldInput id={id} type="number" min="0" step="0.01" required value={f.price} onChange={(e) => setField(i, { price: e.target.value })} />}</FieldBox>
                </div>
                {state.fields.length > 1 && (
                  <button
                    type="button"
                    className={ui.segment}
                    onClick={() => setState((s) => ({ ...s, fields: s.fields.filter((_, j) => j !== i), removed: f.id ? [...s.removed, f.id] : s.removed }))}
                  >
                    {t("adm.wz.removeField")}
                  </button>
                )}
              </div>
            ))}
            <button type="button" className={ui.segment} onClick={() => setState((s) => ({ ...s, fields: [...s.fields, { name: "", footballType: 7, environment: "", price: "" }] }))}>
              {t("adm.wz.addField")}
            </button>
          </div>
        )}

        {step === 3 && (
          <div className={ui.stack}>
            <FieldBox label={t("adm.wz.preferred")}>
              {(id) => (
                <FieldSelect id={id} value="phone" onChange={() => undefined}>
                  <option value="phone">{t("adm.cw.channelPhone")}</option>
                  {(["whatsapp", "telegram", "email"] as const).map((c) => (
                    <option key={c} value={c} disabled>
                      {`${t(`adm.ct.${c}`)} · ${t("adm.ct.toVerify")}`}
                    </option>
                  ))}
                </FieldSelect>
              )}
            </FieldBox>
            <div className={ui.formGrid}>
              <FieldBox label={t("adm.wz.contactName")}>{(id) => <FieldInput id={id} value={state.contactName} onChange={(e) => set("contactName", e.target.value)} />}</FieldBox>
              <FieldBox label={t("adm.wz.phone")}>{(id) => <FieldInput id={id} type="tel" placeholder={state.phoneMasked || "+39…"} value={state.phone} onChange={(e) => setState((s) => ({ ...s, phone: e.target.value, phoneDirty: true }))} />}</FieldBox>
            </div>
            <p className={ui.small}>{t("adm.wz.phoneNote")}</p>
            <label className={ui.check}>
              <input type="checkbox" checked={state.authorized} onChange={(e) => set("authorized", e.target.checked)} /> {t("adm.wz.auth")}
            </label>
            <InfoNote>{t("adm.wz.inviteHint")}</InfoNote>
            <div className={ui.formGrid}>
              <FieldBox label={t("adm.ov.inviteEmail")}>{(id) => <FieldInput id={id} type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />}</FieldBox>
            </div>
            <div className={ui.actions}>
              <ActionButton variant="secondary" className={ui.compact} disabled={busy || inviteEmail === ""} onClick={() => void invite()}>
                {t("adm.ov.invite")}
              </ActionButton>
            </div>
            {inviteUrl && (
              <p className={ui.small}>
                {`${t("adm.ov.inviteLink")}: ${inviteUrl}`}
              </p>
            )}
          </div>
        )}

        {step === 4 && (
          <div className={ui.stack}>
            <p className={ui.stepNote}>{t("adm.wz.windowIntro")}</p>
            <div className={ui.formGrid}>
              <FieldBox label={t("adm.wz.from")}>
                {(id) => <FieldInput id={id} type="time" required value={state.from} onChange={(e) => setState((s) => ({ ...s, from: e.target.value, windowsTouched: true }))} />}
              </FieldBox>
              <FieldBox label={t("adm.wz.to")} error={windowInvalid ? t("adm.cw.errHours") : undefined}>
                {(id) => <FieldInput id={id} type="time" required value={state.to} onChange={(e) => setState((s) => ({ ...s, to: e.target.value, windowsTouched: true }))} />}
              </FieldBox>
            </div>
            <p className={ui.small}>{t("adm.wz.windowNote")}</p>
          </div>
        )}

        {step === 5 && (
          <div className={ui.stack}>
            <FieldBox label={t("adm.wz.cancelHours")}>{(id) => <FieldInput id={id} type="number" min="0" step="1" required value={state.hours} onChange={(e) => set("hours", e.target.value)} />}</FieldBox>
            <p className={ui.stepNote}>{t("adm.wz.cancelNote")}</p>
          </div>
        )}

        {step === 6 && (
          <div className={ui.stack}>
            <div className={ui.tableWrap}>
              <table className={ui.table}>
                <thead>
                  <tr>
                    <th>{t("adm.wz.sumConfig")}</th>
                    <th>{t("adm.wz.sumValue")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["adm.wz.sumStructure", state.name],
                      ["adm.wz.sumAddress", state.street],
                      ["adm.wz.sumCity", state.city],
                      ["adm.wz.sumZip", state.postalCode],
                      ...state.fields.flatMap((f) => [
                        ["adm.wz.sumField", f.name],
                        ["adm.wz.sumType", t("adm.fld.type", { n: f.footballType })],
                        ["adm.wz.sumEnv", f.environment ? t(`adm.fld.${f.environment}`).toLowerCase() : ""],
                        ["adm.wz.sumPrice", f.price],
                      ]),
                      ["adm.wz.sumChannel", channelLabel],
                      ["adm.wz.sumContact", state.phone || state.phoneMasked],
                      ["adm.wz.sumFrom", state.from],
                      ["adm.wz.sumTo", state.to],
                      ["adm.wz.sumNotice", state.hours],
                    ] as Array<[CopyKey, string]>
                  ).map(([k, v], i) => (
                    <tr key={i}>
                      <th scope="row">{t(k)}</th>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {checklist && <Checklist checklist={checklist} readyTitle={t("adm.check.ok")} readyBody={t("adm.wz.checksBody")} />}
            <p className={ui.small}>{t("adm.wz.coordsWarn")}</p>
          </div>
        )}

        {error && <ErrorBox>{error}</ErrorBox>}
        <div className={ui.actions}>
          {step > 1 && (
            <ActionButton variant="secondary" className={ui.compact} onClick={() => setStep(step - 1)}>
              {t("adm.prev")}
            </ActionButton>
          )}
          <ActionButton variant="secondary" className={ui.compact} disabled={busy} onClick={() => void saveDraft()}>
            {t("adm.wz.draft")}
          </ActionButton>
          <ActionButton
            type="submit"
            className={ui.compact}
            disabled={busy || done || (step === 2 && !state.fields.every(fieldIsValid)) || (step === 4 && windowInvalid) || (step === 6 && checklist?.canActivate === false)}
          >
            {step === 6 ? t("adm.wz.activate") : t("adm.next")}
          </ActionButton>
        </div>
        {first && step === 2 && !fieldIsValid(first) && <p className={ui.small}>{t("adm.wz.required")}</p>}
      </form>
      <Dialog
        open={done}
        title={t("adm.wz.done")}
        icon={<span className={ui.successIcon}>{t("adm.wz.doneMark")}</span>}
        onClose={() => navigate("/admin")}
        actions={<ActionButton to="/admin">{t("adm.wz.back")}</ActionButton>}
      >
        <p className={ui.stepNote}>{t("adm.wz.doneBody", { name: state.name })}</p>
      </Dialog>
    </AdminLayout>
  );
}
