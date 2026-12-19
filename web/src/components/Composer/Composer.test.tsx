import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithApp } from "../../test/helpers";
import { ToastProvider } from "../Toast/Toast";
import { appendDictation, Composer } from "./Composer";

/** MediaRecorder finto: allo stop consegna un pezzo di audio. */
class FakeRecorder {
  static created: FakeRecorder[] = [];
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    FakeRecorder.created.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"]) });
    this.onstop?.();
  }
}

const transcriptOf = (text: string) => new Response(JSON.stringify({ transcript: { type: "transcript", label: "Trascrizione", text, actions: [] } }), { status: 200 });

let stopTrack: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
let answer: (r: Response) => void;

beforeEach(() => {
  FakeRecorder.created = [];
  stopTrack = vi.fn();
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) } });
  fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const mount = (props: Partial<Parameters<typeof Composer>[0]> = {}) =>
  renderWithApp(
    <ToastProvider>
      <Composer dictation="player" {...props} />
    </ToastProvider>,
  );

const micIdle = () => screen.getByRole("button", { name: "Detta a AgenteProva" });
const startRecording = async () => {
  fireEvent.click(micIdle());
  return await screen.findByRole("button", { name: "Ferma la dettatura" });
};

describe("Composer: dettatura (Trello #158)", () => {
  test("microfono accanto all'invio, prima di lui; assente senza `dictation`", () => {
    const { unmount } = mount();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Detta a AgenteProva", "Scrivi a AgenteProva"]);
    expect(buttons[0]).toHaveAttribute("type", "button");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "false");
    unmount();
    renderWithApp(<Composer />);
    expect(screen.queryByRole("button", { name: "Detta a AgenteProva" })).toBeNull();
  });

  test("browser che non sa registrare: niente microfono", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    mount();
    expect(screen.queryByRole("button", { name: "Detta a AgenteProva" })).toBeNull();
    expect(screen.getByRole("button", { name: "Scrivi a AgenteProva" })).toBeInTheDocument();
  });

  test("ascolto, trascrizione, testo in coda a quello scritto con il fuoco; niente invio automatico", async () => {
    const onSubmit = vi.fn();
    mount({ onSubmit });
    const box = screen.getByRole("textbox", { name: "Scrivi a AgenteProva…" });
    fireEvent.change(box, { target: { value: "Domani alle 19" } });

    const stop = await startRecording();
    expect(stop).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("0:00")).toBeInTheDocument();
    expect(box).toHaveAttribute("placeholder", "In ascolto…");
    expect(screen.getByText("Sto ascoltando… tocca di nuovo il microfono per terminare.")).toHaveAttribute("role", "status");

    fireEvent.click(stop);
    const busy = await screen.findByRole("button", { name: "Sto trascrivendo…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveAttribute("aria-pressed", "false");
    expect(box).toHaveAttribute("placeholder", "Sto trascrivendo…");
    expect(screen.queryByText("0:00")).toBeNull();
    // un altro tocco durante la trascrizione non registra e non invia di nuovo
    fireEvent.click(busy);
    expect(FakeRecorder.created).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => answer(transcriptOf(" un campo da calcetto ")));
    await waitFor(() => expect(box).toHaveValue("Domani alle 19 un campo da calcetto"));
    expect(box).toHaveFocus();
    expect((box as HTMLTextAreaElement).selectionStart).toBe("Domani alle 19 un campo da calcetto".length);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(micIdle()).toHaveAttribute("aria-pressed", "false");
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  test("la durata avanza mentre si registra", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount();
      await startRecording();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(screen.getByText("1:05")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test("inviare mentre si registra: parte solo il testo, il microfono si rilascia e l'audio non parte", async () => {
    const onSubmit = vi.fn();
    mount({ onSubmit });
    const box = screen.getByRole("textbox", { name: "Scrivi a AgenteProva…" });
    await startRecording();
    fireEvent.change(box, { target: { value: "ciao" } });
    fireEvent.submit(box.closest("form")!);
    expect(onSubmit).toHaveBeenCalledWith("ciao");
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.created[0]!.state).toBe("inactive");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(micIdle()).toBeInTheDocument();
  });

  test("smontato mentre si registra (si lascia la chat): microfono rilasciato, niente audio", async () => {
    const { unmount } = mount();
    await startRecording();
    unmount();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("errore nel toast, con il testo del ruolo: il gestore legge «servizio sospeso»", async () => {
    mount({ dictation: "gestore" });
    fireEvent.click(await startRecording());
    await screen.findByRole("button", { name: "Sto trascrivendo…" });
    await act(async () => answer(new Response(JSON.stringify({ error: "transcription_plan_limit" }), { status: 429 })));
    expect(await screen.findByText("Il servizio è sospeso: per ora non posso trascrivere. Per ripartire attiva l'abbonamento.")).toBeInTheDocument();
    expect(micIdle()).toBeInTheDocument();
  });

  test("permesso negato: toast e pulsante di nuovo a riposo", async () => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => Promise.reject(new DOMException("no", "NotAllowedError"))) } });
    mount();
    fireEvent.click(micIdle());
    expect(await screen.findByText("Microfono non disponibile. Controlla i permessi del browser.")).toBeInTheDocument();
    expect(micIdle()).toHaveAttribute("aria-pressed", "false");
  });

  test("composer spento: microfono spento", () => {
    mount({ disabled: true });
    expect(micIdle()).toBeDisabled();
  });

  test("appendDictation: spazio tra testo e dettato, niente spazio dopo un a capo, dettato vuoto ignorato", () => {
    expect(appendDictation("", " ciao ")).toBe("ciao");
    expect(appendDictation("  ", "ciao")).toBe("ciao");
    expect(appendDictation("uno", "due")).toBe("uno due");
    expect(appendDictation("uno\n", "due")).toBe("uno\ndue");
    expect(appendDictation("uno", "  ")).toBe("uno");
  });
});
