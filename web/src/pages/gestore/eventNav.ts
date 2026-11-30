import { useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CalendarResponse } from "@cecampo/shared";
import { api } from "../../core/api";
import { navTarget, parseCalendarTarget } from "../../core/chat/navTarget";
import { GK, useAllStructures } from "./hooks";
import { addDays, calendarHref, localParts } from "./time";

type CalendarEvent = CalendarResponse["externalEvents"][number];

/**
 * Sceglie l'evento a cui porta «Vedi evento» (id, o `null` per ripiegare sul Calendario). I blocchi di una richiesta
 * di spostamento (`move_hold`) non contano. Gli istanti si confrontano come numeri, non come stringhe.
 * 1. l'evento con lo stesso id;
 * 2. altrimenti, tra gli eventi che coprono l'istante:
 *    - scheda di un'occupazione (con `eventId`): il primo che non sia una chiusura di tutta la struttura, che non è
 *      mai la versione modificata di quell'evento (l'occupazione è stata liberata, poi la struttura è stata chiusa);
 *    - scheda di una chiusura (senza `eventId`): prima quella di tutta la struttura, poi qualsiasi chiusura.
 */
export function pickEvent(events: CalendarEvent[], when: number, eventId?: string): string | null {
  const usable = events.filter((e) => e.source !== "move_hold");
  const same = eventId ? usable.find((e) => e.id === eventId) : undefined;
  if (same) return same.id;
  const covering = usable.filter((e) => Date.parse(e.startAt) <= when && when < Date.parse(e.endAt));
  if (eventId) return covering.find((e) => !e.structureWide)?.id ?? null;
  return (covering.find((e) => e.kind === "closed" && e.structureWide) ?? covering.find((e) => e.kind === "closed"))?.id ?? null;
}

/** Indirizzo del dettaglio di un evento, con campo e giorno del Calendario da cui si arriva e la sua vista (`settimana`). */
export function eventHref({ id, campo, giorno, vista }: { id: string; campo: string; giorno: string; vista?: string | null }): string {
  return `/gestore/eventi/${id}?campo=${campo}&giorno=${giorno}${vista ? `&vista=${vista}` : ""}`;
}

/**
 * «Vedi evento» di una scheda in chat: cerca l'evento nel Calendario del campo e porta al suo dettaglio.
 * Dopo una modifica l'evento cambia id e dopo una liberazione non esiste più, quindi non si apre mai l'id a occhi chiusi:
 * non trovato (o ricerca fallita, o strutture non ancora arrivate) si ripiega sul Calendario. Callback stabile.
 */
export function useEventNav(): (target: string, eventId?: string) => Promise<string> {
  const qc = useQueryClient();
  const structures = useAllStructures();
  // campo, struttura e fuso di ogni campo: la callback resta la stessa anche quando arrivano
  const fields = useRef<Array<{ id: string; structureId: string; tz: string }>>([]);
  fields.current = structures.data.flatMap((s) => s.fields.map((f) => ({ id: f.id, structureId: f.structureId, tz: s.structure.timezone })));
  return useCallback(
    async (target, eventId) => {
      const parsed = parseCalendarTarget(target);
      const field = parsed && fields.current.find((f) => f.id === parsed.fieldId);
      if (!parsed || !parsed.when || !field) return navTarget(target);
      const day = localParts(parsed.when, field.tz).date;
      // stessa chiave e stessi dati del Calendario (Calendar.tsx): la risposta è quella che vedrebbe lì
      const cal = await qc.fetchQuery({
        queryKey: [...GK.calendar, field.id, addDays(day, -1), addDays(day, 1)],
        queryFn: () => api.gestore.calendar({ fieldId: field.id, structureId: field.structureId, from: addDays(day, -1), to: addDays(day, 1) }),
        staleTime: 0,
      });
      const id = pickEvent(cal.externalEvents, parsed.when.getTime(), eventId);
      return id ? eventHref({ id, campo: field.id, giorno: day }) : calendarHref({ campo: field.id, giorno: day });
    },
    [qc],
  );
}
