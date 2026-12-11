import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ToastProvider } from "../../components/Toast/Toast";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { CheckAnswer } from "./CheckAnswer";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const QUESTION = "Il campo è libero? Con il sì resta disponibile: AgenteProva può prenotarlo anche più avanti.";
const twoFields = [
  { fieldId: uuid(3), name: "Campo 1", ord: 1, dropped: false, wanted: true },
  { fieldId: uuid(4), name: "Campo 2", ord: 2, dropped: false, wanted: true },
];
const check = { id: uuid(5), status: "CHECKING", structureId: uuid(2), structureName: "Circolo", fieldId: null, fieldName: "calcio a 5", footballType: 5, candidates: twoFields, yesAt: null, startAt: "2099-11-12T19:00:00.000Z", endAt: "2099-11-12T20:30:00.000Z", requestedAt: "2026-11-01T10:00:00.000Z", answer: null };
const needsField = { checkId: check.id, structureName: "Circolo", footballType: 5, startAt: check.startAt, endAt: check.endAt, choices: [{ ord: 1, fieldId: uuid(3), name: "Campo 1" }, { ord: 2, fieldId: uuid(4), name: "Campo 2" }] };

/** Il primo «sì» senza campo chiede il campo; ogni altra risposta è registrata. */
function stubApi() {
  const answers: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/answer")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        answers.push(body);
        return new Response(JSON.stringify(body.answer === "yes" && !body.fieldId ? { status: "applied", needsField } : { status: "applied" }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }),
  );
  return answers;
}

function renderCheck(c: typeof check = check) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <StaticConfigProvider config={testConfig()}>
        <ToastProvider>
          <MemoryRouter>
            <CheckAnswer question={QUESTION} check={c} onOutcome={vi.fn()} />
          </MemoryRouter>
        </ToastProvider>
      </StaticConfigProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CheckAnswer: passi della scelta del campo", () => {
  test("dopo il «sì» il passo del campo non ripete la domanda e ha il titolo con il fuoco", async () => {
    stubApi();
    renderCheck();
    expect(screen.getByText(QUESTION)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sì, libero" }));
    const h = await screen.findByRole("heading", { level: 3, name: "Quale campo è libero?" });
    expect(screen.queryByText(QUESTION)).toBeNull();
    expect(h).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(h);
    expect(screen.getByRole("button", { name: "Conferma" })).toBeDisabled();
  });

  test("«Indietro» riporta a Sì/No; un nuovo «Sì, libero» riapre i campi senza un'altra risposta", async () => {
    const answers = stubApi();
    renderCheck();
    fireEvent.click(screen.getByRole("button", { name: "Sì, libero" }));
    await screen.findByRole("heading", { name: "Quale campo è libero?" });
    fireEvent.click(screen.getByRole("radio", { name: "Campo 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Indietro" }));
    expect(screen.getByText(QUESTION)).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sì, libero" }));
    expect(screen.queryByRole("heading", { name: "Quale campo è libero?" })).toBeNull();
    expect(screen.getByRole("button", { name: "No, occupato" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sì, libero" }));
    expect(screen.getByRole("heading", { name: "Quale campo è libero?" })).toBeInTheDocument();
    // la scelta di prima è stata azzerata
    expect(screen.getByRole("radio", { name: "Campo 2" })).toHaveAttribute("aria-checked", "false");
    expect(answers).toHaveLength(1);
  });

  test("«No, occupato» dopo il «sì» visto qui ritira il sì: niente ifUnanswered", async () => {
    const answers = stubApi();
    renderCheck();
    fireEvent.click(screen.getByRole("button", { name: "Sì, libero" }));
    await screen.findByRole("heading", { name: "Quale campo è libero?" });
    fireEvent.click(screen.getByRole("button", { name: "Indietro" }));
    fireEvent.click(screen.getByRole("button", { name: "No, occupato" }));
    expect(screen.getByRole("heading", { name: "Intervallo occupato" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Registra indisponibilità" }));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers[1]).toMatchObject({ answer: "no", ifUnbooked: true });
    expect(answers[1]).not.toHaveProperty("ifUnanswered");
  });

  test("un «No» senza «sì» prima invia ifUnanswered", async () => {
    const answers = stubApi();
    renderCheck();
    fireEvent.click(screen.getByRole("button", { name: "No, occupato" }));
    fireEvent.click(screen.getByRole("button", { name: "Registra indisponibilità" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({ answer: "no", ifUnanswered: true, ifUnbooked: true });
  });

  test("verifica aperta con il «sì» già dato: parte dal campo e «Indietro» → «No» ritira il sì", async () => {
    const answers = stubApi();
    renderCheck({ ...check, yesAt: "2026-11-01T10:05:00.000Z" } as unknown as typeof check);
    expect(screen.getByRole("heading", { name: "Quale campo è libero?" })).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Indietro" }));
    fireEvent.click(screen.getByRole("button", { name: "No, occupato" }));
    fireEvent.click(screen.getByRole("button", { name: "Registra indisponibilità" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({ answer: "no", ifUnbooked: true });
    expect(answers[0]).not.toHaveProperty("ifUnanswered");
  });
});
