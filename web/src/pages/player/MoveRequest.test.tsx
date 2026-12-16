import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { BookingDetail } from "./BookingDetail";
import { MoveRequest } from "./MoveRequest";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = {
  user: { id: uuid(1), name: "Nome", email: "n@example.com", role: "player", phone: null },
  verification: { email: true, phone: true, identity: true, identityMethod: null },
  missing: [],
  canBook: true,
  primaryChannel: "phone",
  authMethods: [], tutorialHidden: true,
  structures: [],
};
const FUTURE = new Date(Date.now() + 10 * 86_400_000);
const startAt = new Date(FUTURE.getFullYear(), FUTURE.getMonth(), FUTURE.getDate(), 20, 0).toISOString();
const endAt = new Date(new Date(startAt).getTime() + 90 * 60_000).toISOString();
const base = { id: uuid(7), code: "CC-1", status: "BOOKED", origin: "cecampo", startAt, endAt, priceCents: 1000, structureId: uuid(2), structureName: "Circolo", structureAddress: { street: null, streetNumber: null, postalCode: null, city: null, province: null, entranceNotes: null }, fieldId: uuid(3), fieldName: "Campo 2", searchId: null, cancellationFreeWindowMinutes: null, conflict: null, cancelledAfterConflict: false, cancellation: null, notes: [], moveRequest: null, createdAt: "2026-11-01T10:00:00.000Z" };
const pending = { id: uuid(20), requestedBy: "player", status: "pending", toStartAt: new Date(new Date(startAt).getTime() + 2 * 3600_000).toISOString(), toEndAt: new Date(new Date(startAt).getTime() + 3.5 * 3600_000).toISOString(), toFieldId: uuid(3), toFieldName: "Campo 2", toPriceCents: 1000, note: null };

type Handler = (url: string, init?: RequestInit) => unknown;
function show(path: "dettaglio" | "sposta", booking: unknown, opts: { moveRequests?: boolean; post?: Handler } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && opts.post) {
      const out = opts.post(url, init);
      if (out instanceof Response) return out;
      return new Response(JSON.stringify(out ?? {}), { status: 200 });
    }
    const body = url.includes("/api/me") ? me : url.includes("/alternatives") ? { conflictId: uuid(9), options: [] } : url.includes("/api/bookings/") ? { booking } : undefined;
    return new Response(JSON.stringify(body ?? { error: "not_found" }), { status: body ? 200 : 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const config = testConfig();
  config.features.moveRequests = opts.moveRequests ?? true;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaticConfigProvider config={config}>
        <ToastProvider>
          <MemoryRouter initialEntries={[path === "sposta" ? `/storico/${base.id}/sposta` : `/storico/${base.id}`]}>
            <Routes>
              <Route path="/storico/:bookingId" element={<BookingDetail />} />
              <Route path="/storico/:bookingId/sposta" element={<MoveRequest />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
  return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());

describe("giocatore: «Sposta la partita» (Trello #79/#80 S6a)", () => {
  test("dettaglio BOOKED col flag acceso: azione secondaria «Sposta la partita» verso la pagina", async () => {
    show("dettaglio", base);
    const link = await screen.findByRole("link", { name: "Sposta la partita" });
    expect(link).toHaveAttribute("href", `/storico/${base.id}/sposta`);
  });

  test("flag spento: nessuna azione", async () => {
    show("dettaglio", base, { moveRequests: false });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sposta la partita" })).toBeNull();
  });

  test("prenotazione già iniziata: nessuna azione", async () => {
    show("dettaglio", { ...base, startAt: new Date(Date.now() - 3600_000).toISOString(), endAt: new Date(Date.now() + 1800_000).toISOString() });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sposta la partita" })).toBeNull();
  });

  test("richiesta in attesa: banner «Hai chiesto di spostare a … In attesa della struttura.» e «Ritira la richiesta» (POST cancel); niente nuova azione", async () => {
    const f = show("dettaglio", { ...base, moveRequest: pending }, { post: () => ({ status: "cancelled" }) });
    expect(await screen.findByText(/^Hai chiesto di spostare a .+\. In attesa della struttura\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sposta la partita" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ritira la richiesta" }));
    await waitFor(() => expect(f.mock.calls.some(([u, i]) => String(u).endsWith(`/api/move-requests/${pending.id}/cancel`) && (i as RequestInit | undefined)?.method === "POST")).toBe(true));
    expect(await screen.findByText("Richiesta ritirata.")).toBeInTheDocument();
  });

  test("flag spento: il banner della richiesta e «Ritira la richiesta» non compaiono", async () => {
    show("dettaglio", { ...base, moveRequest: pending }, { moveRequests: false });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ritira la richiesta" })).toBeNull();
  });

  test("pagina: titolo, Giorno, Ora, Messaggio per la struttura, nota e «Invia richiesta»", async () => {
    show("sposta", base);
    expect(await screen.findByRole("heading", { name: "Sposta la partita" })).toBeInTheDocument();
    expect(screen.getByLabelText("Giorno")).toBeInTheDocument();
    expect(screen.getByLabelText("Ora")).toBeInTheDocument();
    expect(screen.getByLabelText("Messaggio per la struttura")).toBeInTheDocument();
    expect(screen.getByText("La richiesta va alla struttura. Finché non risponde la prenotazione resta com'è.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeInTheDocument();
  });

  test("validazione: un orario nel passato lascia «Invia richiesta» disabilitato", async () => {
    show("sposta", base);
    const day = await screen.findByLabelText("Giorno");
    fireEvent.change(day, { target: { value: "2020-01-01" } });
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeDisabled();
    expect(screen.getByText("Scegli una data e un’ora future.")).toBeInTheDocument();
  });

  test("lo stesso orario della prenotazione non si invia: pulsante disabilitato e «È già l'orario della prenotazione.»", async () => {
    show("sposta", base);
    expect(await screen.findByRole("button", { name: "Invia richiesta" })).toBeDisabled();
    // all'apertura i campi partono dall'orario attuale: nessun errore finche' non si cambia qualcosa
    expect(screen.queryByText("È già l'orario della prenotazione.")).toBeNull();
    const original = (screen.getByLabelText("Ora") as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText("Ora"), { target: { value: "22:00" } });
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Ora"), { target: { value: original } });
    expect(screen.getByText("È già l'orario della prenotazione.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia richiesta" })).toBeDisabled();
  });

  test("invio: POST con startAt (ISO) e nota, una chiave per tentativo; poi toast e ritorno al dettaglio", async () => {
    const f = show("sposta", base, { post: () => ({ status: "requested", requestId: uuid(20) }) });
    const time = await screen.findByLabelText("Ora");
    fireEvent.change(time, { target: { value: "22:00" } });
    fireEvent.change(screen.getByLabelText("Messaggio per la struttura"), { target: { value: "Posso un'ora dopo?" } });
    fireEvent.click(screen.getByRole("button", { name: "Invia richiesta" }));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith(`/api/bookings/${base.id}/move-requests`))).toBe(true));
    const call = f.mock.calls.find(([u]) => String(u).endsWith("/move-requests"))!;
    const sent = JSON.parse(String((call[1] as RequestInit).body)) as { startAt: string; note: string };
    expect(new Date(sent.startAt).getHours()).toBe(22);
    expect(sent.note).toBe("Posso un'ora dopo?");
    expect((call[1] as RequestInit).headers).toMatchObject({ "Idempotency-Key": expect.any(String) });
    expect(await screen.findByText("Richiesta inviata.")).toBeInTheDocument();
  });

  test("errore slot_not_free: «Quell'orario non è libero.»", async () => {
    show("sposta", base, { post: () => new Response(JSON.stringify({ error: "slot_not_free" }), { status: 409 }) });
    fireEvent.change(await screen.findByLabelText("Ora"), { target: { value: "22:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Invia richiesta" }));
    expect(await screen.findByText("Quell'orario non è libero.")).toBeInTheDocument();
  });

  test("#123: l'ora va di 30 minuti; 422 start_not_aligned: «Scegli un orario alle :00 o alle :30.»", async () => {
    show("sposta", base, { post: () => new Response(JSON.stringify({ error: "start_not_aligned" }), { status: 422 }) });
    const time = await screen.findByLabelText("Ora");
    expect(time).toHaveAttribute("step", "1800");
    fireEvent.change(time, { target: { value: "22:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Invia richiesta" }));
    expect(await screen.findByText("Scegli un orario alle :00 o alle :30.")).toBeInTheDocument();
  });

  test("errore request_pending: «C'è già una richiesta in attesa.»", async () => {
    show("sposta", base, { post: () => new Response(JSON.stringify({ error: "request_pending" }), { status: 409 }) });
    fireEvent.change(await screen.findByLabelText("Ora"), { target: { value: "22:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Invia richiesta" }));
    expect(await screen.findByText("C'è già una richiesta in attesa.")).toBeInTheDocument();
  });

  test("flag spento: la pagina rimanda al dettaglio", async () => {
    show("sposta", base, { moveRequests: false });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sposta la partita" })).toBeNull();
  });
});

describe("giocatore: richiesta di spostamento della struttura (Trello #79/#80 S7)", () => {
  const asked = { ...pending, requestedBy: "gestore" };
  const post = (u: string) => (u.endsWith("/answer") ? { status: "accepted" } : {});
  const answerCalls = (f: ReturnType<typeof show>) => f.mock.calls.filter(([u, i]) => String(u).endsWith(`/api/move-requests/${asked.id}/answer`) && (i as RequestInit | undefined)?.method === "POST");

  test("banner con solo l'orario quando campo e prezzo non cambiano; «Accetta lo spostamento» e «Rifiuta»; nessun «Ritira»", async () => {
    show("dettaglio", { ...base, moveRequest: asked });
    const banner = await screen.findByText(/^La struttura chiede di spostare la partita a .+\.$/);
    expect(banner.textContent).not.toContain("Campo 2");
    expect(banner.textContent).not.toMatch(/€/);
    expect(screen.getByRole("button", { name: "Accetta lo spostamento" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rifiuta" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ritira la richiesta" })).toBeNull();
  });

  test("campo diverso e prezzo diverso compaiono nel banner, con il messaggio", async () => {
    show("dettaglio", { ...base, moveRequest: { ...asked, toFieldId: uuid(9), toFieldName: "Campo 5", toPriceCents: 1500, note: "Serve il campo" } });
    const banner = await screen.findByText(/^La struttura chiede di spostare la partita a /);
    expect(banner.textContent).toContain(" · Campo 5 · ");
    expect(banner.textContent).toMatch(/€\s?15\./);
    expect(banner.textContent).toContain("Messaggio: Serve il campo");
  });

  test("«Accetta lo spostamento»: POST answer accept e toast", async () => {
    const f = show("dettaglio", { ...base, moveRequest: asked }, { post });
    fireEvent.click(await screen.findByRole("button", { name: "Accetta lo spostamento" }));
    await waitFor(() => expect(answerCalls(f)).toHaveLength(1));
    expect(JSON.parse(String((answerCalls(f)[0]![1] as RequestInit).body))).toEqual({ answer: "accept" });
    expect(await screen.findByText("Spostamento accettato.")).toBeInTheDocument();
  });

  test("proposta che annulla se rifiuti: avviso nel banner, «Rifiuta e annulla la prenotazione», toast dell'annullamento", async () => {
    const f = show("dettaglio", { ...base, moveRequest: { ...asked, onDecline: "cancel" } }, { post: () => ({ status: "declined", cancelled: true }) });
    const banner = await screen.findByText(/^La struttura chiede di spostare la partita a /);
    expect(banner.textContent).toContain("Se rifiuti, la prenotazione viene annullata.");
    expect(screen.getByRole("button", { name: "Accetta lo spostamento" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rifiuta" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rifiuta e annulla la prenotazione" }));
    await waitFor(() => expect(answerCalls(f)).toHaveLength(1));
    expect(JSON.parse(String((answerCalls(f)[0]![1] as RequestInit).body))).toEqual({ answer: "decline", cancelBooking: true });
    expect(await screen.findByText("Prenotazione annullata.")).toBeInTheDocument();
  });

  test("dopo il rifiuto che annulla la lettura torna CANCELLED: banner e pulsanti spariscono, «Annullata dalla struttura.»", async () => {
    let answered = false;
    const f = show("dettaglio", { ...base, moveRequest: { ...asked, onDecline: "cancel" } }, { post: () => ((answered = true), { status: "declined", cancelled: true }) });
    // la lettura cambia dopo la risposta
    const inner = (globalThis.fetch as unknown as typeof fetch);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (answered && init?.method !== "POST" && url.includes("/api/bookings/") && !url.includes("/alternatives")) {
        return new Response(JSON.stringify({ booking: { ...base, status: "CANCELLED", moveRequest: null, cancellation: { by: "gestore", reason: "structure", structureReason: null } } }), { status: 200 });
      }
      return inner(input, init);
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Rifiuta e annulla la prenotazione" }));
    await waitFor(() => expect(answered).toBe(true));
    expect(await screen.findByText("Annullata dalla struttura.")).toBeInTheDocument();
    expect(screen.queryByText(/^La struttura chiede di spostare la partita a /)).toBeNull();
    expect(screen.queryByRole("button", { name: "Rifiuta e annulla la prenotazione" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Accetta lo spostamento" })).toBeNull();
    void f;
  });

  test("risposta duplicate con cancelled: toast «Prenotazione annullata.»", async () => {
    show("dettaglio", { ...base, moveRequest: { ...asked, onDecline: "cancel" } }, { post: () => ({ status: "duplicate", cancelled: true }) });
    fireEvent.click(await screen.findByRole("button", { name: "Rifiuta e annulla la prenotazione" }));
    expect(await screen.findByText("Prenotazione annullata.")).toBeInTheDocument();
  });

  test("proposta con onDecline keep: nessun avviso e «Rifiuta» di sempre", async () => {
    show("dettaglio", { ...base, moveRequest: { ...asked, onDecline: "keep" } });
    const banner = await screen.findByText(/^La struttura chiede di spostare la partita a /);
    expect(banner.textContent).not.toContain("annullata");
    expect(screen.getByRole("button", { name: "Rifiuta" })).toBeInTheDocument();
  });

  test("«Rifiuta» manda decline", async () => {
    const f = show("dettaglio", { ...base, moveRequest: asked }, { post: () => ({ status: "declined" }) });
    fireEvent.click(await screen.findByRole("button", { name: "Rifiuta" }));
    await waitFor(() => expect(answerCalls(f)).toHaveLength(1));
    expect(JSON.parse(String((answerCalls(f)[0]![1] as RequestInit).body))).toEqual({ answer: "decline" });
    expect(await screen.findByText("Richiesta rifiutata.")).toBeInTheDocument();
  });

  test("flag spento: nessun banner", async () => {
    show("dettaglio", { ...base, moveRequest: asked }, { moveRequests: false });
    expect(await screen.findByRole("link", { name: "Apri indicazioni" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accetta lo spostamento" })).toBeNull();
  });
});
