import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FootballType, type Prefs as PrefsData, type SearchMode, type StructureProfile } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { BackLink } from "../../components/BackLink/BackLink";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldInput, FieldSelect } from "../../components/FieldBox/FieldBox";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { InfoTip } from "../../components/InfoTip/InfoTip";
import { ModeSelector } from "../../components/ModeSelector/ModeSelector";
import { StructureList } from "../../components/StructureList/StructureList";
import { useToast } from "../../components/Toast/Toast";
import { api, errorCode } from "../../core/api";
import { distanceKm, km } from "../../core/format";
import { useProfiles } from "../../core/profiles";
import { useCopy } from "../../lib/useCopy";
import { useLeaveGuard } from "../../lib/useLeaveGuard";
import { PlayerFrame } from "../frames";
import styles from "../Page.module.css";
import form from "./Form.module.css";


/** La posizione si cambia solo da «La tua posizione»: salvando le preferenze non la si riscrive. */
const withoutHome = ({ home: _home, ...rest }: PrefsData): PrefsData => rest;

const MAX_PROFILES = 20;

/** Dialog con il solo nome del profilo (creazione e modifica). `onSubmit` rilancia solo `profile_name_taken`: il resto lo gestisce il chiamante. */
function NameDialog({ title, submitLabel, initial, note, onSubmit, onClose }: { title: string; submitLabel: string; initial: string; note?: string; onSubmit: (name: string) => Promise<void>; onClose: () => void }) {
  const t = useCopy();
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initial);
  const [taken, setTaken] = useState(false);
  const [pending, setPending] = useState(false);
  const trimmed = name.trim();
  const canSubmit = trimmed !== "" && trimmed !== initial && !pending;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      if (errorCode(err) === "profile_name_taken") setTaken(true);
      // il pulsante era disabilitato durante l'invio: il fuoco torna sul nome da correggere
      inputRef.current?.focus();
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      locked={pending}
      initialFocusRef={inputRef}
      actions={
        <>
          <ActionButton type="submit" form={formId} disabled={!canSubmit}>
            {submitLabel}
          </ActionButton>
          <ActionButton variant="tertiary" disabled={pending} onClick={onClose}>
            {t("action.annulla")}
          </ActionButton>
        </>
      }
    >
      <form id={formId} className={form.form} onSubmit={(e) => void submit(e)}>
        <FieldBox label={t("profile.nameLabel")} error={taken ? t("profile.nameTaken") : undefined}>
          {(id) => (
            <FieldInput
              id={id}
              ref={inputRef}
              aria-invalid={taken || undefined}
              aria-describedby={taken ? `${id}-error` : undefined}
              maxLength={60}
              value={name}
              placeholder={t("profile.namePlaceholder")}
              onChange={(e) => {
                setName(e.target.value);
                setTaken(false);
              }}
            />
          )}
        </FieldBox>
        {note && <InfoNote>{note}</InfoNote>}
      </form>
    </Dialog>
  );
}

/** UC29: preferenze globali. Ordine (↑/↓ e drag-and-drop), esclusioni, filtri predefiniti e modalità; in più i profili con nome (ordine ed esclusioni per gruppo). */
export function Prefs() {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs() });
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.player.catalog(), staleTime: 5 * 60_000 });
  const fields = catalog.data?.fields ?? [];
  // una riga per struttura: il giocatore ordina ed esclude strutture, non campi
  const structures = useMemo(() => {
    const m = new Map<string, { structureId: string; structureName: string; lat: number | null; lng: number | null; types: number[] }>();
    for (const f of fields) {
      const s = m.get(f.structureId) ?? { structureId: f.structureId, structureName: f.structureName, lat: f.lat, lng: f.lng, types: [] };
      if (!s.types.includes(f.footballType)) s.types.push(f.footballType);
      m.set(f.structureId, s);
    }
    for (const s of m.values()) s.types.sort((a, b) => a - b);
    return m;
  }, [fields]);

  const [order, setOrder] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [type, setType] = useState<FootballType | null>(null);
  const [radius, setRadius] = useState(10);
  const [price, setPrice] = useState("");
  const [mode, setMode] = useState<SearchMode>("manual");
  const [synced, setSynced] = useState(false);
  const [seeded, setSeeded] = useState(false);

  // profili con nome: ordine ed esclusioni per gruppo; formato, raggio, prezzo e modalità restano personali
  const { query: profilesQuery, profiles, ready: profilesReady } = useProfiles();
  const [selectedId, setSelectedId] = useState("");
  const [pOrder, setPOrder] = useState<string[]>([]);
  const [pExcluded, setPExcluded] = useState<Set<string>>(new Set());
  /** Personale: lista e filtri / modalità modificati dall'ultimo salvataggio; profilo: la sola lista. */
  const [dirtyList, setDirtyList] = useState(false);
  const [dirtyMode, setDirtyMode] = useState(false);
  const [dialog, setDialog] = useState<"create" | "rename" | "delete" | null>(null);
  const [leaving, setLeaving] = useState<{ proceed: () => void; cancel?: () => void } | null>(null);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const limitHintId = useId();
  const blockRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const profile = selectedId ? profiles.find((p) => p.id === selectedId) : undefined;
  const inProfile = profile !== undefined;
  const dirty = inProfile ? dirtyList : dirtyList || dirtyMode;

  useEffect(() => {
    const p = prefs.data;
    if (!p || !catalog.data || seeded) return;
    setSeeded(true);
    const known = new Set(catalog.data.fields.map((f) => f.structureId));
    const listed = p.orderedStructureIds.filter((id) => known.has(id));
    const rest = [...known].filter((id) => !listed.includes(id));
    setOrder([...listed, ...rest]);
    setExcluded(new Set(p.excludedStructureIds));
    setType(p.footballType);
    setRadius(p.radiusKm);
    setPrice(p.maxPriceCents != null ? String(p.maxPriceCents / 100) : "");
    setMode(p.automaticBookingDefault ? "auto" : "manual");
  }, [prefs.data, catalog.data, seeded]);

  /** Ordine del catalogo con in coda le strutture che l'elenco non nomina (come per le preferenze personali). */
  const completeOrder = (ids: string[]) => {
    const known = [...structures.keys()];
    const listed = ids.filter((id) => structures.has(id));
    return [...listed, ...known.filter((id) => !listed.includes(id))];
  };
  const enterProfile = (p: StructureProfile) => {
    setSelectedId(p.id);
    setPOrder(completeOrder(p.orderedStructureIds));
    setPExcluded(new Set(p.excludedStructureIds));
    setDirtyList(false);
    setDirtyMode(false);
    setSynced(false);
  };
  const enterPersonal = () => {
    setSelectedId("");
    setSeeded(false); // la semina rilegge le preferenze salvate
    setDirtyList(false);
    setDirtyMode(false);
    setSynced(false);
  };
  /** Lascia la vista corrente (select o «Nuovo profilo»): con modifiche non salvate chiede cosa fare. */
  const requestLeave = (proceed: () => void) => {
    if (dirty) setLeaving({ proceed });
    else proceed();
  };
  const stay = () => {
    leaving?.cancel?.();
    setLeaving(null);
  };
  const gone = () => {
    toast(t("profile.gone"));
    setDialog(null);
    stay(); // anche l’uscita fermata dal blocker va sciolta, o resterebbe «blocked» senza dialog
    void profilesQuery.refetch();
    enterPersonal();
  };
  const putProfiles = (change: (list: StructureProfile[]) => StructureProfile[]) =>
    qc.setQueryData(["me", "profiles"], (old: { profiles: StructureProfile[] } | undefined) => ({ profiles: change(old?.profiles ?? []) }));

  // il profilo scelto non c'è più (per esempio tolto da un altro dispositivo): si torna alla preferenza personale
  useEffect(() => {
    if (selectedId && profilesReady && !profile) {
      toast(t("profile.gone"));
      enterPersonal();
    }
  }, [selectedId, profilesReady, profile]);

  // uscire dalla pagina con modifiche non salvate: stesso dialog del cambio di profilo
  const blocker = useLeaveGuard(dirty, (p) => p.startsWith("/accedi"));
  useEffect(() => {
    if (blocker.state === "blocked") setLeaving({ proceed: () => blocker.proceed(), cancel: () => blocker.reset() });
  }, [blocker.state]);
  // dopo l'eliminazione il focus va al select (o a «Nuovo profilo» se non ne restano)
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    blockRef.current?.querySelector<HTMLElement>("select, button")?.focus();
  });

  const save = useMutation({
    mutationFn: ({ body }: { body: PrefsData; clear: "list" | "mode" | "both" }) => api.me.savePrefs(body),
    onSuccess: (saved, { clear }) => {
      qc.setQueryData(["me", "prefs"], saved);
      if (clear !== "mode") setDirtyList(false);
      if (clear !== "list") setDirtyMode(false);
      setSynced(true);
    },
    onError: () => toast(t("err.generic")),
  });
  const saveProfile = useMutation({
    mutationFn: (p: StructureProfile) => api.me.profiles.update(p.id, { name: p.name, orderedStructureIds: pOrder, excludedStructureIds: [...pExcluded] }),
    onSuccess: (saved) => {
      putProfiles((list) => list.map((p) => (p.id === saved.id ? saved : p)));
      setDirtyList(false);
      toast(t("profile.saved"));
    },
    onError: (e) => (errorCode(e) === "unknown_profile" ? gone() : toast(t("err.generic"))),
  });
  const removeProfile = useMutation({
    mutationFn: (id: string) => api.me.profiles.remove(id),
    onSuccess: (_ok, id) => {
      putProfiles((list) => list.filter((p) => p.id !== id));
      setDialog(null);
      enterPersonal();
      refocus.current = true;
      toast(t("profile.deleted"));
    },
    onError: (e) => (errorCode(e) === "unknown_profile" ? gone() : toast(t("err.generic"))),
  });

  const server = prefs.data;
  const euros = Number(price);
  const personalBody = (withList: boolean, withMode: boolean): PrefsData | undefined =>
    server && {
      ...withoutHome(server),
      ...(withList
        ? {
            orderedStructureIds: order,
            excludedStructureIds: [...excluded],
            footballType: type,
            radiusKm: radius,
            environment: null,
            maxPriceCents: price !== "" && Number.isFinite(euros) ? Math.round(euros * 100) : null,
          }
        : {}),
      ...(withMode ? { automaticBookingDefault: mode === "auto" } : {}),
    };
  const saveAll = () => {
    const body = personalBody(true, false);
    if (body) save.mutate({ body, clear: "list" });
  };
  const saveMode = () => {
    const body = personalBody(false, true);
    if (body) save.mutate({ body, clear: "mode" });
  };

  /** «Salva e continua»: salva la vista corrente (personale: i due salvataggi in una sola scrittura) e poi prosegue. */
  const saveAndLeave = async () => {
    if (!leaving) return;
    setLeaveBusy(true);
    try {
      if (profile) await saveProfile.mutateAsync(profile);
      else {
        const body = personalBody(true, true);
        if (body) await save.mutateAsync({ body, clear: "both" });
      }
      const { proceed } = leaving;
      setLeaving(null);
      proceed();
    } catch {
      /* l'errore è già in un toast: si resta dov'è */
    } finally {
      setLeaveBusy(false);
    }
  };
  const discardAndLeave = () => {
    if (!leaving) return;
    const { proceed } = leaving;
    setLeaving(null);
    if (profile) enterProfile(profile);
    else enterPersonal();
    proceed();
  };

  const createProfile = async (name: string) => {
    try {
      const created = await api.me.profiles.create({ name });
      putProfiles((list) => [...list, created]);
      setDialog(null);
      enterProfile(created);
      refocus.current = true;
      toast(t("profile.created"));
    } catch (e) {
      const code = errorCode(e);
      if (code === "profile_name_taken") throw e;
      if (code === "too_many_profiles") {
        setDialog(null);
        toast(t("profile.limit"));
      } else toast(t("err.generic"));
    }
  };
  const renameProfile = async (name: string) => {
    if (!profile) return;
    try {
      const saved = await api.me.profiles.update(profile.id, { name });
      putProfiles((list) => list.map((p) => (p.id === saved.id ? { ...p, name: saved.name } : p)));
      setDialog(null);
      toast(t("profile.renamed"));
    } catch (e) {
      const code = errorCode(e);
      if (code === "profile_name_taken") throw e;
      if (code === "unknown_profile") return gone();
      toast(t("err.generic"));
    }
  };

  const home = server?.home;
  const viewOrder = inProfile ? pOrder : order;
  const viewExcluded = inProfile ? pExcluded : excluded;
  const atLimit = profiles.length >= MAX_PROFILES;

  return (
    <PlayerFrame>
      <BackLink to="/account">{t("account.back")}</BackLink>
      <section>
        <h1 className={styles.title}>{t("prefs.le-mie-preferenze")}</h1>
      </section>

      {/* i profili si scelgono solo a catalogo arrivato: la lista di un profilo si completa sul catalogo, e senza si salverebbe vuota */}
      {profilesReady && catalog.data && (
        <div className={form.form} ref={blockRef}>
          {profiles.length === 0 ? (
            <p className={form.hint}>{t("profile.emptyHint")}</p>
          ) : (
            <FieldBox label={t("profile.label")}>
              {(id) => (
                <FieldSelect
                  id={id}
                  value={inProfile ? selectedId : ""}
                  onChange={(e) => {
                    const next = profiles.find((p) => p.id === e.target.value);
                    requestLeave(() => (next ? enterProfile(next) : enterPersonal()));
                  }}
                >
                  <option value="">{t("profile.personal")}</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </FieldSelect>
              )}
            </FieldBox>
          )}
          <div className={form.actions}>
            {inProfile && (
              <>
                <ActionButton variant="tertiary" size="sm" onClick={() => setDialog("rename")}>
                  {t("profile.rename")}
                </ActionButton>
                <ActionButton variant="tertiary" size="sm" onClick={() => setDialog("delete")}>
                  {t("profile.delete")}
                </ActionButton>
              </>
            )}
            <ActionButton variant="tertiary" size="sm" disabled={atLimit} aria-describedby={atLimit ? limitHintId : undefined} onClick={() => requestLeave(() => setDialog("create"))}>
              {t("profile.new")}
            </ActionButton>
          </div>
          {atLimit && (
            <p id={limitHintId} className={form.hint}>
              {t("profile.limit")}
            </p>
          )}
        </div>
      )}

      <div className={form.form}>
        <p className={styles.lede}>
          {t("prefs.drag-and-drop-o-pulsanti-sposta-su-s")}
          <InfoTip title={t("prefs.exclude")}>{t("prefs.structureExcludedNote")}</InfoTip>
        </p>
        <StructureList
          numbering="all"
          items={viewOrder.flatMap((id) => {
            const f = structures.get(id);
            if (!f) return [];
            const off = viewExcluded.has(id);
            const dist = home && f.lat != null && f.lng != null ? km(distanceKm(home, { lat: f.lat, lng: f.lng })) : null;
            const types = f.types.map((n) => t("form.sportOption", { n })).join(", ");
            const state = off ? t("prefs.structureExcluded") : t("prefs.structureIncluded");
            return [{ id, title: f.structureName, meta: dist ? t("prefs.structureMetaKm", { types, state, km: dist }) : t("prefs.structureMeta", { types, state }), checked: !off }];
          })}
          onChange={(next) => {
            // le esclusioni di strutture ora fuori dal catalogo (non in lista) restano, come prima
            const shown = new Set(next.map((x) => x.id));
            const keep = (prev: Set<string>) => new Set([...[...prev].filter((id) => !shown.has(id)), ...next.filter((x) => !x.checked).map((x) => x.id)]);
            if (inProfile) {
              setPOrder(next.map((x) => x.id));
              setPExcluded(keep);
            } else {
              setOrder(next.map((x) => x.id));
              setExcluded(keep);
            }
            setDirtyList(true);
            setSynced(false);
          }}
        />
        {profile && (
          <>
            <ActionButton disabled={saveProfile.isPending} onClick={() => saveProfile.mutate(profile)}>
              {t("profile.save")}
            </ActionButton>
            <p className={form.hint}>{t("profile.personalOnlyNote")}</p>
          </>
        )}
      </div>

      {!inProfile && (
        <>
          <section className={form.form}>
            <h2 className={styles.heading}>{t("prefs.filtri-predefiniti")}</h2>
            <FieldBox label={t("search.form.tipologia-di-campi")}>
              {(id) => (
                <FieldSelect
                  id={id}
                  value={type ?? ""}
                  onChange={(e) => {
                    setType(e.target.value === "" ? null : (Number(e.target.value) as FootballType));
                    setDirtyList(true);
                    setSynced(false);
                  }}
                >
                  <option value="">{t("form.any")}</option>
                  {FOOTBALL_TYPES.map((n) => (
                    <option key={n} value={n}>
                      {t("form.sportOption", { n })}
                    </option>
                  ))}
                </FieldSelect>
              )}
            </FieldBox>
            <FieldBox label={t("search.form.raggio")}>
              {(id) => (
                <>
                  <span>{t("form.radiusValue", { n: radius })}</span>
                  <input
                    id={id}
                    className={form.range}
                    type="range"
                    min={0}
                    max={48}
                    step={1}
                    value={radius}
                    onChange={(e) => {
                      setRadius(Number(e.target.value));
                      setDirtyList(true);
                      setSynced(false);
                    }}
                  />
                </>
              )}
            </FieldBox>
            <FieldBox label={t("form.maxPriceLabel")}>
              {(id) => (
                <FieldInput
                  id={id}
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={price}
                  onChange={(e) => {
                    setPrice(e.target.value);
                    setDirtyList(true);
                    setSynced(false);
                  }}
                  placeholder={t("form.maxPricePlaceholder")}
                />
              )}
            </FieldBox>
            <ActionButton disabled={save.isPending || !server} onClick={saveAll}>
              {t("action.salva-preferenze")}
            </ActionButton>
          </section>

          <section className={form.form}>
            <h2 className={styles.heading}>{t("prefs.come-vuoi-prenotare-di-solito")}</h2>
            <ModeSelector
              value={mode}
              onChange={(m) => {
                setMode(m);
                setDirtyMode(true);
                setSynced(false);
              }}
              info={t("prefs.questa-scelta-vale-per-le-prossime-r")}
            />
            <p className={form.hint}>{t("prefs.predefinito-per-le-prossime-ricerche")}</p>
            <ActionButton variant="tertiary" disabled={save.isPending || !server} onClick={saveMode}>
              {t("action.salva-modalita")}
            </ActionButton>
          </section>
        </>
      )}

      {synced && (
        <p className={form.hint} role="status">
          {t("prefs.preferenze-sincronizzate")}
        </p>
      )}

      {dialog === "create" && <NameDialog title={t("profile.createTitle")} submitLabel={t("profile.createSubmit")} initial="" note={t("profile.createNote")} onSubmit={createProfile} onClose={() => setDialog(null)} />}
      {dialog === "rename" && profile && <NameDialog title={t("profile.renameTitle")} submitLabel={t("profile.renameSubmit")} initial={profile.name} onSubmit={renameProfile} onClose={() => setDialog(null)} />}
      {dialog === "delete" && profile && (
        <Dialog
          open
          title={t("profile.deleteTitle")}
          onClose={() => setDialog(null)}
          locked={removeProfile.isPending}
          actions={
            <>
              <ActionButton danger disabled={removeProfile.isPending} onClick={() => removeProfile.mutate(profile.id)}>
                {t("profile.deleteConfirm")}
              </ActionButton>
              <ActionButton variant="tertiary" disabled={removeProfile.isPending} onClick={() => setDialog(null)}>
                {t("action.annulla")}
              </ActionButton>
            </>
          }
        >
          <p>{t("profile.deleteBody", { name: profile.name })}</p>
        </Dialog>
      )}
      {leaving && (
        <Dialog
          open
          title={t("profile.unsavedTitle")}
          onClose={stay}
          locked={leaveBusy}
          actions={
            <>
              <ActionButton disabled={leaveBusy} onClick={() => void saveAndLeave()}>
                {t("profile.unsavedSave")}
              </ActionButton>
              <ActionButton variant="secondary" disabled={leaveBusy} onClick={discardAndLeave}>
                {t("profile.unsavedDiscard")}
              </ActionButton>
              <ActionButton variant="tertiary" disabled={leaveBusy} onClick={stay}>
                {t("action.annulla")}
              </ActionButton>
            </>
          }
        >
          <p>{profile ? t("profile.unsavedBody", { name: profile.name }) : t("profile.unsavedBodyPersonal")}</p>
        </Dialog>
      )}
    </PlayerFrame>
  );
}
