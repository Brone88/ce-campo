import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FOOTBALL_TYPES, type FootballType, type PlayerCalendarResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { ChatFormTabs } from "../../components/ChatFormTabs/ChatFormTabs";
import grid from "../../components/CalendarGrid/CalendarGrid.module.css";
import { Dialog } from "../../components/Dialog/Dialog";
import { FieldBox, FieldSelect } from "../../components/FieldBox/FieldBox";
import { Icon } from "../../components/Icon/Icon";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { useToast } from "../../components/Toast/Toast";
import { useVapidPublicKey } from "../../config/ConfigProvider";
import { api, ApiError, errorBody } from "../../core/api";
import { rememberCalendarPractice } from "../../core/chat/calendarPractice";
import { useTabPinned } from "../../core/chat/useTabPinned";
import { CHAT_KEY } from "../../core/chat/useChatController";
import { clearDraft, clearResume, loadDraft, markResume, saveDraft } from "../../core/draft";
import { ensurePushSubscription } from "../../core/push";
import { useMe } from "../../core/session";
import { cx } from "../../lib/cx";
import { useCopy } from "../../lib/useCopy";
import { PlayerFrame } from "../frames";
import { addDays, dayNumber, formatLongDay, formatMonthDay, formatWeekdayShort, localParts, mondayOf } from "../gestore/time";
import form from "./Form.module.css";
import styles from "./StructureCalendar.module.css";

type Visible = Extract<PlayerCalendarResponse, { visible: true }>;
type Start = Visible["starts"][number];

const MATCH_MINUTES = 90;
const GLYPH = { available: "✓", unavailable: null } as const;
const SLOT_KEY = { available: "player.calendar.slot.open", unavailable: "player.calendar.slot.unavailable" } as const;

/** D58: calendario settimanale di una struttura, per formato; un tocco su un orario avvia la ricerca uno-a-uno. */
export function StructureCalendar() {
  const t = useCopy();
  const toast = useToast();
  const navigate = useNavigate();
  const pinned = useTabPinned();
  const me = useMe().data;
  const qc = useQueryClient();
  const vapid = useVapidPublicKey();
  const canBook = me?.canBook ?? false;
  useEffect(() => clearResume(), []);

  /** Ripresa dopo le verifiche: formato, struttura e settimana tornano dalla bozza. */
  const fromDraft = (useLocation().state as { fromDraft?: boolean } | null)?.fromDraft === true;
  const [draft] = useState(() => (fromDraft ? loadDraft() : null));

  const [footballType, setFootballType] = useState<FootballType>((draft?.footballType as FootballType | undefined) ?? 5);
  const [structureId, setStructureId] = useState<string | null>(draft?.structureId ?? null);
  const [week, setWeek] = useState<string | undefined>(draft?.week);
  const [day, setDay] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(draft !== null);
  const [chosen, setChosen] = useState<Start | null>(null);
  const [conflictId, setConflictId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // il formato parte da quello delle preferenze (una volta sola, se non si riparte da una bozza)
  const prefs = useQuery({ queryKey: ["me", "prefs"], queryFn: () => api.me.prefs(), enabled: !seeded });
  useEffect(() => {
    if (seeded || !(prefs.data || prefs.isError)) return;
    setSeeded(true);
    if (prefs.data?.footballType) setFootballType(prefs.data.footballType as FootballType);
  }, [seeded, prefs.data, prefs.isError]);

  const structures = useQuery({ queryKey: ["player", "structures", footballType], queryFn: () => api.player.structures(footballType), enabled: seeded });
  const list = structures.data?.structures;
  // prima della lista, o se la struttura non c'è più nel formato: la prima
  useEffect(() => {
    if (!list || list.length === 0) return;
    if (!list.some((s) => s.id === structureId)) {
      setStructureId(list[0]!.id);
      setWeek(undefined);
      setDay(null);
    }
  }, [list, structureId]);
  const structure = list?.find((s) => s.id === structureId);

  const calendar = useQuery({
    queryKey: ["player", "calendar", structureId, footballType, week ?? null],
    queryFn: () => api.player.calendar(structureId!, footballType, week),
    enabled: !!structure && structure.calendarVisible,
    // si tiene la settimana precedente solo cambiando settimana: con un'altra struttura o un altro formato i suoi stati non valgono
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === structureId && prevQuery?.queryKey[3] === footballType ? prev : undefined),
  });
  const data = structure?.calendarVisible && calendar.data?.visible ? calendar.data : null;
  const hidden = !!structure && (!structure.calendarVisible || calendar.data?.visible === false);

  const tz = data?.timezone ?? "Europe/Rome";
  const today = localParts(new Date(), tz).date;
  const days = useMemo(() => (data ? Array.from({ length: 7 }, (_, i) => addDays(data.week, i)) : []), [data]);
  const byDay = useMemo(() => {
    const map = new Map<string, Array<Start & { time: string }>>();
    for (const s of data?.starts ?? []) {
      const p = localParts(s.startAt, tz);
      map.set(p.date, [...(map.get(p.date) ?? []), { ...s, time: p.time }]);
    }
    return map;
  }, [data, tz]);

  const hasAvailable = (d: string) => (byDay.get(d) ?? []).some((s) => s.state === "available");
  const defaultDay = days.find((d) => d >= today && hasAvailable(d)) ?? days.find((d) => d >= today) ?? days[0];
  const selectedDay = day && days.includes(day) ? day : defaultDay;
  const chips = selectedDay ? byDay.get(selectedDay) ?? [] : [];
  const weekHasAvailable = (data?.starts ?? []).some((s) => s.state === "available");
  const dayHasAvailable = selectedDay ? hasAvailable(selectedDay) : false;
  const currentMonday = mondayOf(today);
  const rangeLabel = data ? t("player.calendar.week", { from: formatMonthDay(data.week), to: formatMonthDay(addDays(data.week, 6)) }) : "";

  const goToWeek = (monday: string) => {
    setWeek(monday);
    setDay(null);
  };

  /** Prima di rileggere il calendario si fissano settimana e giorno: senza, il server rifarebbe il salto al primo giorno disponibile. */
  const stayHere = () => {
    if (!data) return;
    setWeek(data.week);
    if (selectedDay) setDay(selectedDay);
  };

  /** Crea la ricerca; con `replaceSearchId` il server annulla quella attiva solo se la nuova viene creata (Trello #149). */
  const create = async (start: Start, replaceSearchId?: string) => {
    if (!structureId) return;
    setBusy(true);
    try {
      const { search } = await api.player.createSearch({ startAt: start.startAt, footballType, structureId, ...(replaceSearchId ? { replaceSearchId } : {}) });
      clearDraft();
      qc.setQueryData(["search", search.id], search);
      void qc.invalidateQueries({ queryKey: ["search", "active"] });
      // si resta sul calendario: i suoi stati vanno riletti (l'orario appena prenotato non è più disponibile)
      stayHere();
      void qc.invalidateQueries({ queryKey: ["player", "calendar"] });
      // la ricerca entra anche in chat (schede scritte dal server): la cronologia si rilegge anche senza SSE
      void qc.invalidateQueries({ queryKey: CHAT_KEY });
      // la ricerca resta qui, in cima, come barra fissata chiusa
      if (me?.user.id) rememberCalendarPractice(me.user.id, { searchId: search.id, createdAt: search.createdAt });
      setChosen(null);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "active_search_exists") setConflictId(errorBody<{ searchId?: string }>(e)?.searchId ?? "");
      else if (code === "verification_required") completeVerifications();
      else if (code === "no_eligible_fields") toast(t("player.calendar.error.noFields"));
      else if (code === "start_not_aligned") toast(t("form.startNotAligned"));
      else if (code === "outside_hours") toast(t("form.outsideHours"));
      else if (code === "too_many_searches") toast(t("search.err.tooMany"));
      else if (code === "start_too_far") toast(t("search.err.tooFar"));
      else if (code === "not_available") {
        toast(t("player.calendar.error.notAvailable"));
        setChosen(null);
        stayHere();
        void qc.invalidateQueries({ queryKey: ["player", "calendar"] });
      } else if (code === "calendar_hidden") {
        toast(t("player.calendar.error.hidden"));
        setChosen(null);
        void qc.invalidateQueries({ queryKey: ["player"] });
      } else {
        toast(t("err.generic"));
        // orario passato o struttura non più attiva: il calendario mostrato è vecchio
        if (code === "start_in_past" || code === "unknown_structure") {
          setChosen(null);
          void qc.invalidateQueries({ queryKey: ["player"] });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  /** Verifiche mancanti: formato, struttura e settimana restano nella bozza e a verifiche complete si torna qui. */
  const completeVerifications = () => {
    if (structureId) saveDraft({ structureId, footballType, ...(data ? { week: data.week } : {}) });
    else clearDraft();
    markResume();
    navigate("/account/verifiche");
  };

  /** Conferma: qui (e solo qui) si chiede il permesso push, la prima volta (D4). */
  const confirm = () => {
    if (!chosen) return;
    void ensurePushSubscription(vapid);
    void create(chosen);
  };

  /** «Interrompi e invia la nuova»: una sola chiamata; se la nuova è rifiutata la ricerca attiva resta com'era. */
  const replaceActive = () => {
    if (!chosen) return;
    const replaceSearchId = conflictId || undefined;
    setConflictId(null);
    void create(chosen, replaceSearchId);
  };

  const chosenInfo = useMemo(() => {
    if (!chosen) return null;
    const from = localParts(chosen.startAt, tz);
    const to = localParts(new Date(new Date(chosen.startAt).getTime() + MATCH_MINUTES * 60_000), tz);
    return { structure: structure?.name ?? "", day: formatLongDay(from.date), from: from.time, to: to.time };
  }, [chosen, tz, structure?.name]);

  return (
    <PlayerFrame tabs={canBook ? <ChatFormTabs /> : undefined} pinned={pinned}>
      <h1 className={form.srOnly}>{t("nav.player.modeForm")}</h1>
      <div className={styles.stack}>
        <FieldBox label={t("search.form.tipologia-di-campi")}>
          {(id) => (
            <FieldSelect
              id={id}
              value={footballType}
              onChange={(e) => {
                setFootballType(Number(e.target.value) as FootballType);
                setDay(null);
                setWeek(undefined);
              }}
            >
              {FOOTBALL_TYPES.map((n) => (
                <option key={n} value={n}>
                  {t("form.sportOption", { n })}
                </option>
              ))}
            </FieldSelect>
          )}
        </FieldBox>
        {list && list.length > 0 && (
          <FieldBox label={t("player.calendar.structure")}>
            {(id) => (
              <FieldSelect
                id={id}
                value={structureId ?? ""}
                onChange={(e) => {
                  setStructureId(e.target.value);
                  setWeek(undefined);
                  setDay(null);
                }}
              >
                {list.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </FieldSelect>
            )}
          </FieldBox>
        )}
        {list && list.length === 0 && <InfoNote>{t("player.calendar.noStructures")}</InfoNote>}
        {hidden && structure && <InfoNote>{t("player.calendar.hidden", { structure: structure.name })}</InfoNote>}

        {data && (
          <section aria-label={t("player.calendar.label", { structure: structure?.name ?? "" })} className={styles.stack}>
            <div className={styles.nav}>
              <ActionButton variant="tertiary" aria-label={t("player.calendar.prevWeek")} disabled={data.week <= currentMonday} onClick={() => goToWeek(addDays(data.week, -7))}>
                <span className={styles.navIcon}>
                  <Icon name="chevron-left" />
                </span>
              </ActionButton>
              <p className={styles.navLabel}>{rangeLabel}</p>
              <ActionButton variant="tertiary" aria-label={t("player.calendar.nextWeek")} onClick={() => goToWeek(addDays(data.week, 7))}>
                <span className={styles.navIcon}>
                  <Icon name="chevron-right" />
                </span>
              </ActionButton>
            </div>

            <div className={styles.days}>
              {days.map((d) => {
                const hasOpen = hasAvailable(d);
                return (
                  <button key={d} type="button" className={cx(grid.colHeadBtn, styles.day)} aria-pressed={d === selectedDay} disabled={d < today} data-day={d} onClick={() => setDay(d)}>
                    <span className={cx(grid.colHeadLabel, styles.dayLabel)}>
                      <span className={styles.weekday}>{formatWeekdayShort(d)}</span>
                      <span className={styles.number}>{dayNumber(d)}</span>
                    </span>
                    {hasOpen && <span className={styles.dot} data-testid="day-dot" />}
                  </button>
                );
              })}
            </div>

            <ul className={grid.legend}>
              <li className={cx(grid.legendItem, grid.open)}>{t("calendar.legend.open")}</li>
            </ul>

            {!weekHasAvailable ? <InfoNote>{t("player.calendar.weekEmpty")}</InfoNote> : !dayHasAvailable ? <InfoNote>{t("player.calendar.dayEmpty")}</InfoNote> : null}
            {chips.length > 0 && (
              <div className={styles.chipsWrap}>
                <div className={styles.chips}>
                  {chips.map((s) => (
                    <button
                      key={s.startAt}
                      type="button"
                      className={cx(styles.chip, s.state === "available" ? cx(grid.open, styles.openChip) : styles.unavailable)}
                      aria-label={t(SLOT_KEY[s.state], { time: s.time })}
                      disabled={s.state !== "available"}
                      onClick={() => setChosen(s)}
                    >
                      <span className={styles.chipText}>{s.time}</span>
                      {GLYPH[s.state] && (
                        <span className={styles.glyph} aria-hidden="true">
                          {GLYPH[s.state]}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </div>

      <Dialog
        open={chosen !== null && conflictId === null}
        title={t("player.calendar.book.title")}
        onClose={() => setChosen(null)}
        locked={busy}
        actions={
          <>
            <ActionButton disabled={busy} onClick={confirm}>
              {t("player.calendar.book.confirm")}
            </ActionButton>
            <ActionButton variant="secondary" disabled={busy} onClick={() => setChosen(null)}>
              {t("action.annulla")}
            </ActionButton>
          </>
        }
      >
        {chosenInfo && <p>{t("player.calendar.book.body", chosenInfo)}</p>}
      </Dialog>

      <Dialog
        open={conflictId !== null}
        title={t("player.calendar.replace.title")}
        onClose={() => {
          setConflictId(null);
          setChosen(null);
        }}
        actions={
          <>
            <ActionButton disabled={busy} onClick={replaceActive}>
              {t("player.calendar.replace.confirm")}
            </ActionButton>
            <ActionButton
              variant="secondary"
              onClick={() => {
                setConflictId(null);
                setChosen(null);
              }}
            >
              {t("action.mantieni-la-ricerca-attuale")}
            </ActionButton>
          </>
        }
      >
        <p>{t("player.calendar.replace.body")}</p>
      </Dialog>
    </PlayerFrame>
  );
}
