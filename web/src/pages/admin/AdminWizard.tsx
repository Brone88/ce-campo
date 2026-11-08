import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { AddressCombobox, needsPick, type AddressValue } from "../../components/AddressCombobox/AddressCombobox";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Dialog } from "../../components/Dialog/Dialog";
import type { CopyKey } from "../../copy/it";
import { useCopy } from "../../lib/useCopy";
import { useLeaveGuard } from "../../lib/useLeaveGuard";
import { cx } from "../../lib/cx";
import { adminApi, errorInfo } from "../../admin/api";
import { AdminLayout } from "../../admin/AdminLayout";
import { timeToMinutes } from "../../admin/format";
import { ErrorBox, Heading, ui } from "../../admin/ui";
import { EnvironmentRadios, FOOTBALL_TYPES } from "../../admin/tabs/Fields";
import { fieldIsValid, initialState, persist, type WizardField, type WizardState } from "../../admin/wizard";

const STEPS = [1, 2, 3, 4, 5] as const;
const LAST = 5;
const stepKey = (n: number) => `adm.wz.step${n}` as CopyKey;

/** /admin/strutture/nuova — wizard in cinque passi: i dati restano in memoria fino all'invito finale al gestore. */
export function AdminWizard() {
  const t = useCopy();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [state, setState] = useState<WizardState>(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [triedStep1, setTriedStep1] = useState(false);

  // uscire a metà (link, indietro, chiusura scheda) perde i dati: prima si chiede conferma
  const dirty = JSON.stringify(state) !== JSON.stringify(initialState()) || inviteEmail !== "";
  const blocker = useLeaveGuard(dirty && !done, (p) => p.startsWith("/admin/accesso"));

  const set = <K extends keyof WizardState>(k: K, v: WizardState[K]) => setState((s) => ({ ...s, [k]: v }));
  // Comune, CAP e provincia arrivano dal suggerimento scelto; cambiare scelta li rimpiazza, toglierla li svuota.
  const setAddress = (next: AddressValue) =>
    setState((s) =>
      next.picked === s.address.picked
        ? { ...s, address: next }
        : { ...s, address: next, city: next.picked?.city ?? "", postalCode: next.picked?.postalCode ?? "", province: next.picked?.province ?? "" },
    );
  // un campo resta modificabile solo se il suggerimento scelto non lo porta
  const editable = (k: "postalCode" | "city") => state.address.picked !== null && !state.address.picked[k];
  const setField = (i: number, p: Partial<WizardField>) => setState((s) => ({ ...s, fields: s.fields.map((f, j) => (j === i ? { ...f, ...p } : f)) }));

  /** Crea la struttura e invita il gestore. Se l'invito fallisce l'id resta nello stato: il riprovo aggiorna la stessa struttura. */
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await persist(state, setState);
      setState(saved);
      await adminApi.inviteManager(saved.id!, inviteEmail.trim());
      await qc.invalidateQueries({ queryKey: ["admin"] });
      setDone(true);
    } catch (e) {
      const info = errorInfo(e);
      setError(info.code === "name_taken" ? t("adm.reg.nameTaken") : (info.message ?? t("adm.wz.saveError")));
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (step === 1 && !state.address.picked) return setTriedStep1(true);
    if (step < LAST) return setStep(step + 1);
    void submit();
  };

  const windowInvalid = !(timeToMinutes(state.from) >= 0 && timeToMinutes(state.to) > timeToMinutes(state.from));
  const first = state.fields[0];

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
            <AddressCombobox
              kind="address"
              label={t("adm.wz.address")}
              required
              value={state.address}
              onChange={setAddress}
              search={adminApi.geo.suggest}
              error={triedStep1 && needsPick(state.address) ? t("address.pick-from-list") : undefined}
            />
            <FieldBox label={t("adm.wz.city")}>{(id) => <FieldInput id={id} required readOnly={!editable("city")} value={state.city} onChange={(e) => set("city", e.target.value)} />}</FieldBox>
            <FieldBox label={t("adm.wz.zip")}>
              {(id) => <FieldInput id={id} required inputMode="numeric" pattern="[0-9]{5}" readOnly={!editable("postalCode")} value={state.postalCode} onChange={(e) => set("postalCode", e.target.value)} />}
            </FieldBox>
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

        {step === 4 && (
          <div className={ui.stack}>
            <FieldBox label={t("adm.wz.cancelHours")}>{(id) => <FieldInput id={id} type="number" min="0" step="1" required value={state.hours} onChange={(e) => set("hours", e.target.value)} />}</FieldBox>
            <p className={ui.stepNote}>{t("adm.wz.cancelNote")}</p>
          </div>
        )}

        {step === 5 && (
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
                      ["adm.wz.sumAddress", state.address.text],
                      ["adm.wz.sumCity", state.city],
                      ["adm.wz.sumZip", state.postalCode],
                      ...state.fields.flatMap((f) => [
                        ["adm.wz.sumField", f.name],
                        ["adm.wz.sumType", t("adm.fld.type", { n: f.footballType })],
                        ["adm.wz.sumEnv", f.environment ? t(`adm.fld.${f.environment}`).toLowerCase() : ""],
                        ["adm.wz.sumPrice", f.price],
                      ]),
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
            <div className={ui.formGrid}>
              <FieldBox label={t("adm.ov.inviteEmail")}>{(id) => <FieldInput id={id} type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />}</FieldBox>
            </div>
            <p className={ui.small}>{t("adm.wz.activationNote")}</p>
          </div>
        )}

        {error && <ErrorBox>{error}</ErrorBox>}
        <div className={ui.actions}>
          {step > 1 && (
            <ActionButton variant="secondary" className={ui.compact} onClick={() => setStep(step - 1)}>
              {t("adm.prev")}
            </ActionButton>
          )}
          <ActionButton
            type="submit"
            className={ui.compact}
            disabled={busy || done || (step === 2 && !state.fields.every(fieldIsValid)) || (step === 3 && windowInvalid)}
          >
            {step === LAST ? t("adm.ov.inviteSend") : t("adm.next")}
          </ActionButton>
        </div>
        {first && step === 2 && !fieldIsValid(first) && <p className={ui.small}>{t("adm.wz.required")}</p>}
      </form>
      <Dialog
        open={done}
        eyebrow={t("adm.wz.inviteEyebrow")}
        title={t("adm.wz.inviteTitle")}
        hideClose
        onClose={() => navigate("/admin")}
        actions={<ActionButton to="/admin">{t("adm.wz.inviteBack")}</ActionButton>}
      >
        <p className={ui.stepNote}>{t("adm.wz.inviteFor", { name: state.name, email: inviteEmail.trim() })}</p>
        <p className={ui.stepNote}>{t("adm.wz.inviteBody")}</p>
      </Dialog>
      <Dialog
        open={blocker.state === "blocked"}
        title={t("adm.wz.leaveTitle")}
        hideClose
        onClose={() => blocker.state === "blocked" && blocker.reset()}
        actions={
          <>
            <ActionButton onClick={() => blocker.state === "blocked" && blocker.reset()}>{t("adm.wz.leaveStay")}</ActionButton>
            <ActionButton variant="secondary" onClick={() => blocker.state === "blocked" && blocker.proceed()}>
              {t("adm.wz.leaveGo")}
            </ActionButton>
          </>
        }
      >
        <p className={ui.stepNote}>{t("adm.wz.leaveBody")}</p>
      </Dialog>
    </AdminLayout>
  );
}
