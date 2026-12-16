import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Row } from "../../components/Row/Row";
import { api } from "../../core/api";
import { badgeOf, dateOf, rangeOf } from "../../core/format";
import { useCopy } from "../../lib/useCopy";
import { useChecks, useMoveRequests } from "./checks";
import g from "./Gestore.module.css";
import { GK } from "./hooks";
import { moveRangeText } from "./MoveRequestCard";

/** Verifiche in attesa, richieste di spostamento e prenotazioni effettuate: ogni riga apre il Calendario sul suo dettaglio. `level` è il livello dei titoli di sezione.
 *  Aprirla è «leggere» la campanella: le prenotazioni nuove (`seen === false`) si segnano lette per tutta la struttura (Trello #119), ma finché la vista resta aperta
 *  restano segnate «Nuova» e in cima (la fotografia è per la vita del componente montato). */
/** Nome del giocatore davanti al sottotitolo; senza nome resta il solo sottotitolo (Trello #141). */
function withName(name: string | null | undefined, rest: string): string {
  const n = name?.trim();
  return n ? `${n} · ${rest}` : rest;
}

export function NotificationsList({ level = 2 }: { level?: 2 | 3 }) {
  const t = useCopy();
  const uid = useId();
  const checks = useChecks();
  const qc = useQueryClient();
  const bookings = useQuery({ queryKey: GK.bookings, queryFn: async () => await api.gestore.bookings() });
  const { mutate: markSeen } = useMutation({
    mutationFn: (before: string) => api.gestore.markBookingsSeen(before),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...GK.bookings, "unseen"] }),
    // silenzioso: alla prossima apertura la campanella riprova
    onError: () => undefined,
  });
  /** Fotografia delle prenotazioni nuove: restano «Nuova» e in cima finché la vista è aperta. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  /** Id già fotografati: si invia di nuovo solo se ne arriva uno nuovo (niente ritentativi dopo un errore, niente doppio invio in StrictMode). */
  const known = useRef(new Set<string>());
  const moves = useMoveRequests().data?.moveRequests ?? [];
  const pending = checks.data?.checks ?? [];
  // solo prenotazioni non ancora finite: su una già giocata non c'è più nulla da segnalare (il server include le ultime 24 ore)
  const done = (bookings.data?.bookings ?? []).filter((b) => b.origin === "cecampo" && b.status !== "CANCELLED" && new Date(b.endAt).getTime() > Date.now());
  // si legge solo un elenco appena riletto: una copia in cache può avere righe già lette altrove
  const settled = bookings.isSuccess && !bookings.isFetching;
  useEffect(() => {
    if (!settled || !bookings.data) return;
    const { asOf, bookings: rows } = bookings.data;
    // un server vecchio non manda `seen`: nessuna riga nuova
    const arrived = rows.filter((b) => b.origin === "cecampo" && b.status !== "CANCELLED" && new Date(b.endAt).getTime() > Date.now() && b.seen === false && !known.current.has(b.id)).map((b) => b.id);
    if (!arrived.length) return;
    for (const id of arrived) known.current.add(id);
    setFresh((prev) => new Set([...prev, ...arrived]));
    // senza `asOf` (server vecchio) non si invia nulla
    if (asOf) markSeen(asOf);
  }, [settled, bookings.data, markSeen]);
  const shown = [...done.filter((b) => fresh.has(b.id)), ...done.filter((b) => !fresh.has(b.id))];
  const Heading = `h${level}` as "h2" | "h3";

  return (
    <>
      <section className={g.section} aria-labelledby={`${uid}-checks`}>
        <Heading id={`${uid}-checks`} className={g.heading}>
          {t("gestore.home.verifiche-disponibilita")}
        </Heading>
        {checks.isPending && (
          <p className={g.muted} role="status">
            {t("common.loading")}
          </p>
        )}
        {checks.isError && <p className={g.muted}>{t("err.network")}</p>}
        {checks.isSuccess && pending.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-verifica-in-attesa-per-quest")}</p>}
        {pending.map((c) => (
          <Row
            key={c.id}
            indicator={badgeOf(c.startAt)}
            title={`${c.structureName} · ${c.fieldName}`}
            subtitle={`${dateOf(c.startAt)} · ${rangeOf(c.startAt, c.endAt)}`}
            to={`/gestore/calendario?verifica=${c.id}`}
          />
        ))}
      </section>

      {/* senza richieste la sezione non c'è (nemmeno mentre carica o se la lettura fallisce) */}
      {moves.length > 0 && (
        <section className={g.section} aria-labelledby={`${uid}-moves`}>
          <Heading id={`${uid}-moves`} className={g.heading}>
            {t("gestore.move.listTitle")}
          </Heading>
          {moves.map((m) => (
            <Row key={m.id} indicator={badgeOf(m.fromStartAt)} title={`${m.structureName} · ${m.fieldName}`} subtitle={withName(m.playerName, moveRangeText(m))} to={`/gestore/prenotazioni/${m.bookingId}`} />
          ))}
        </section>
      )}

      <section className={g.section} aria-labelledby={`${uid}-done`}>
        <Heading id={`${uid}-done`} className={g.heading}>
          {t("gestore.home.prenotazioni-effettuate")}
        </Heading>
        {bookings.isPending && (
          <p className={g.muted} role="status">
            {t("common.loading")}
          </p>
        )}
        {bookings.isError && <p className={g.muted}>{t("err.network")}</p>}
        {bookings.isSuccess && done.length === 0 && <p className={g.muted}>{t("gestore.home.nessuna-nuova-prenotazione-la-notifi")}</p>}
        {shown.map((b) => (
          <Row
            key={b.id}
            tag={fresh.has(b.id) ? t("gestore.notifiche.new") : undefined}
            indicator={badgeOf(b.startAt)}
            title={`${b.structureName} · ${b.fieldName}`}
            subtitle={withName(b.playerName, `${dateOf(b.startAt)} · ${rangeOf(b.startAt, b.endAt)}`)}
            to={`/gestore/prenotazioni/${b.id}`}
          />
        ))}
      </section>
    </>
  );
}
