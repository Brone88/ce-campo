import { useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CheckAnswer, GestoreChecksResponse } from "@cecampo/shared";
import { ActionButton } from "../../components/ActionButton/ActionButton";
import { FieldBox, FieldInput } from "../../components/FieldBox/FieldBox";
import { DeletionCancelledNote } from "../../components/AccountDeletion/AccountDeletion";
import { InfoNote } from "../../components/InfoNote/InfoNote";
import { ResultCard } from "../../components/ResultCard/ResultCard";
import { Row } from "../../components/Row/Row";
import { useToast } from "../../components/Toast/Toast";
import { api, ApiError, newIdempotencyKey } from "../../core/api";
import { useMe } from "../../core/session";
import { ChatView } from "../../core/chat/ChatView";
import { badgeOf, dayOf, isoToLocal, localToIso, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import page from "../Page.module.css";
import g from "./Gestore.module.css";
import { GK, useActiveStructure } from "./hooks";
import { SERVICE_ACTION, SERVICE_BADGE, SHOWS_DAYS } from "./service";

type Check = GestoreChecksResponse["checks"][number];

const REASONS = [
  { value: "external", label: "action.prenotazione-esterna" },
  { value: "maintenance", label: "action.manutenzione" },
  { value: "closure", label: "action.chiusura" },
] as const;

/** UC13–UC15: una domanda anonima per slot. «No, occupato» apre l'intervallo occupato e il motivo. */
export function CheckCard({ check }: { check: Check }) {
  const t = useCopy();
  const toast = useToast();
  const qc = useQueryClient();
  const key = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(() => isoToLocal(check.startAt));
  const [to, setTo] = useState(() => isoToLocal(check.endAt));
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("external");
  const invalid = !from || !to || localToIso(from) >= localToIso(to);

  const answer = useMutation({
    mutationFn: (body: CheckAnswer) => {
      key.current ??= newIdempotencyKey();
      return api.gestore.answerCheck(check.id, body, key.current);
    },
    onSuccess: (_r, body) => {
      toast(body.answer === "yes" ? t("gestore.yes.disponibilita-registrata") : t("gestore.no.calendario-aggiornato"));
      void qc.invalidateQueries({ queryKey: ["gestore"] });
    },
    onError: (e) => {
      key.current = undefined;
      toast(e instanceof ApiError && e.status === 409 ? t("gestore.checks.stale") : t("gestore.checks.failed"));
      void qc.invalidateQueries({ queryKey: GK.checks });
    },
  });

  return (
    <ResultCard state="pending" title={check.structureName} field={check.fieldName} dateTime={`${dayOf(check.startAt)} · ${rangeOf(check.startAt, check.endAt)}`}>
      {!busy ? (
        <>
          <ActionButton disabled={answer.isPending} onClick={() => answer.mutate({ answer: "yes" })}>
            {t("action.si-libero")}
          </ActionButton>
          <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => setBusy(true)}>
            {t("action.no-occupato")}
          </ActionButton>
        </>
      ) : (
        <div className={g.stack}>
          <p className={g.cardTitle}>{t("gestore.no.intervallo-occupato")}</p>
          <div className={g.pair}>
            <FieldBox label={t("gestore.channels.dalle")}>
              {(id) => <FieldInput id={id} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}
            </FieldBox>
            <FieldBox label={t("gestore.channels.alle")}>
              {(id) => <FieldInput id={id} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />}
            </FieldBox>
          </div>
          <div role="radiogroup" className={g.stack}>
            {REASONS.map((r) => (
              <ActionButton key={r.value} variant="radio" selected={reason === r.value} onClick={() => setReason(r.value)}>
                {t(r.label)}
              </ActionButton>
            ))}
          </div>
          <ActionButton disabled={answer.isPending || invalid} onClick={() => answer.mutate({ answer: "no", busyFrom: localToIso(from), busyTo: localToIso(to), reason })}>
            {t("action.registra-indisponibilita")}
          </ActionButton>
          <ActionButton variant="secondary" disabled={answer.isPending} onClick={() => setBusy(false)}>
            {t("action.annulla")}
          </ActionButton>
        </div>
      )}
    </ResultCard>
  );
}

/** Card del servizio (UC18, UC22): stato simulato dell'abbonamento della struttura selezionata. */
function ServiceCard() {
  const t = useCopy();
  const { active } = useActiveStructure();
  const state = useQuery({ queryKey: GK.service(active?.id), queryFn: () => api.gestore.serviceState(active?.id), enabled: !!active });
  const s = state.data;
  return (
    <section className={g.card} aria-label={t("gestore.home.il-tuo-segretario-digitale")}>
      <p className={g.eyebrow}>{t("gestore.home.agentname")}</p>
      <h2 className={g.cardTitle}>{t("gestore.home.il-tuo-segretario-digitale")}</h2>
      <p className={g.muted}>{t("gestore.home.disponibilita-calendario-e-aggiornam")}</p>
      {s && (
        <>
          <div className={g.badges}>
            <span className={`${g.badge} ${g.primary}`}>{t(SERVICE_BADGE[s.serviceState])}</span>
            {SHOWS_DAYS.has(s.serviceState) && s.daysRemaining !== null && <span className={g.badge}>{t("gestore.daysLeft", { n: s.daysRemaining })}</span>}
          </div>
          {s.serviceState !== "setup" && (
            <ActionButton variant="secondary" to="/gestore/account/abbonamento">
              {t(SERVICE_ACTION[s.serviceState])}
            </ActionButton>
          )}
        </>
      )}
      <Link className={g.link} to="/gestore/account">
        {t("gestore.home.account-gestore")}
      </Link>
    </section>
  );
}

function Intro({ send }: { send: (text: string) => void }) {
  const t = useCopy();
  const checks = useQuery({ queryKey: GK.checks, queryFn: async () => (await api.gestore.checks()).checks });
  const bookings = useQuery({ queryKey: GK.bookings, queryFn: async () => (await api.gestore.bookings()).bookings });
  const list = checks.data ?? [];
  const done = (bookings.data ?? []).filter((b) => b.origin === "cecampo" && b.status !== "CANCELLED");
  const suggestions = [t("gestore.home.domani-dalle-19-alle-22-il-campo-2-e"), t("gestore.home.quanto-abbiamo-libero-sabato-pomerig")];

  return (
    <div className={g.stack}>
      <h1 className={page.title}>{t("gestore.check.il-tuo-segretario-digitale")}</h1>
      <DeletionCancelledNote />
      <ServiceCard />

      <section className={g.section} aria-labelledby="checks-heading">
        <div className={g.head}>
          <h2 id="checks-heading" className={g.heading}>
            {t("gestore.home.verifiche-disponibilita")}
          </h2>
          <span className={g.count} data-testid="checks-count">
            {list.length}
          </span>
        </div>
        <InfoNote>{t("gestore.home.una-sola-domanda-per-slot-condivisa")}</InfoNote>
        {checks.isSuccess && list.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-verifica-in-attesa-per-quest")}</p>}
        {list.map((c) => (
          <CheckCard key={c.id} check={c} />
        ))}
      </section>

      <section className={g.section} aria-labelledby="done-heading">
        <h2 id="done-heading" className={g.heading}>
          {t("gestore.home.prenotazioni-effettuate")}
        </h2>
        {bookings.isSuccess && done.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-nuova-prenotazione-la-notifi")}</p>}
        {done.map((b) => (
          <Row key={b.id} indicator={badgeOf(b.startAt)} title={`${b.structureName} · ${b.fieldName}`} subtitle={`${b.code} · ${rangeOf(b.startAt, b.endAt)}`} to={`/gestore/prenotazioni/${b.id}`} />
        ))}
      </section>

      <section className={g.section}>
        <p className={g.cardTitle}>{t("gestore.home.una-prenotazione-e-arrivata-fuori-da")}</p>
        <div className={g.suggestions}>
          {suggestions.map((s) => (
            <button key={s} type="button" className={g.suggestion} onClick={() => send(s.replace(/\s*↗$/, ""))}>
              {s}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

/** UC18 / UC13–UC15: chat del gestore con verifiche in attesa e prenotazioni effettuate. */
export function GestoreHome() {
  const t = useCopy();
  const me = useMe().data;
  // senza telefono verificato la struttura non e' attiva: la verifica si fa in /gestore/verifiche (che non rimanda qui)
  if (me && !me.verification.phone) return <Navigate to="/gestore/verifiche" replace />;
  return (
    <ChatView
      variant="gestore"
      composerPlaceholder={t("gestore.home.comunica-una-variazione")}
      intro={({ send }) => <Intro send={send} />}
    />
  );
}
