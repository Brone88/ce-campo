import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { it } from "../../copy/it";
import { DICTATION_MAX_MS, transcribeErrorKey, useDictation } from "./useDictation";

/** MediaRecorder finto: registra le opzioni ricevute e allo stop consegna un pezzo di audio. */
class FakeRecorder {
  static created: FakeRecorder[] = [];
  static rejectOptions = false;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(
    public stream: unknown,
    public options?: { audioBitsPerSecond?: number },
  ) {
    if (options && FakeRecorder.rejectOptions) throw new DOMException("no", "NotSupportedError");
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

const transcript = { type: "transcript", label: "Trascrizione", text: "ciao", actions: [] };

function setup(response: () => Response, role?: "player" | "gestore") {
  const fetchMock = vi.fn(async (..._args: unknown[]) => response());
  vi.stubGlobal("fetch", fetchMock);
  const onTranscript = vi.fn();
  const onError = vi.fn();
  const hook = renderHook(() => useDictation({ onTranscript, onError, role }));
  return { ...hook, onTranscript, onError, fetchMock };
}

const record = async (result: { current: ReturnType<typeof useDictation> }) => {
  act(() => result.current.start());
  await waitFor(() => expect(result.current.state).toBe("recording"));
};

beforeEach(() => {
  FakeRecorder.created = [];
  FakeRecorder.rejectOptions = false;
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dettatura: registrazione", () => {
  test("chiede al browser un audio a 32 kbit/s e consegna la trascrizione", async () => {
    const { result, onTranscript, onError } = setup(() => new Response(JSON.stringify({ transcript }), { status: 200 }));
    await record(result);
    expect(FakeRecorder.created[0]!.options).toEqual({ audioBitsPerSecond: 32_000 });
    act(() => result.current.stop());
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith(transcript));
    expect(onError).not.toHaveBeenCalled();
  });

  test("se il browser rifiuta le opzioni registra coi suoi valori", async () => {
    FakeRecorder.rejectOptions = true;
    const { result } = setup(() => new Response(JSON.stringify({ transcript }), { status: 200 }));
    await record(result);
    expect(FakeRecorder.created).toHaveLength(1);
    expect(FakeRecorder.created[0]!.options).toBeUndefined();
  });

  test("a 2 minuti si ferma da sola e invia quanto registrato", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result, fetchMock, onTranscript } = setup(() => new Response(JSON.stringify({ transcript }), { status: 200 }));
    await record(result);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DICTATION_MAX_MS - 1000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(onTranscript).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("fermata a mano: il timer dei 2 minuti non ferma una registrazione successiva", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result, fetchMock } = setup(() => new Response(JSON.stringify({ transcript }), { status: 200 }));
    await record(result);
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.state).toBe("idle"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DICTATION_MAX_MS - 1000);
    });
    await record(result);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(result.current.state).toBe("recording");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/** Microfono finto con la risposta al permesso in mano al test. */
function deferredMic() {
  const stopTrack = vi.fn();
  let grant!: () => void;
  let deny!: () => void;
  const getUserMedia = vi.fn(
    () =>
      new Promise((resolve, reject) => {
        grant = () => resolve({ getTracks: () => [{ stop: stopTrack }] });
        deny = () => reject(new DOMException("no", "NotAllowedError"));
      }),
  );
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  return { stopTrack, getUserMedia, grant: () => grant(), deny: () => deny() };
}

describe("dettatura: microfono rilasciato senza inviare audio (Trello #158)", () => {
  const ok = () => new Response(JSON.stringify({ transcript }), { status: 200 });

  test("due tocchi mentre il browser chiede il permesso: una sola registrazione", async () => {
    const mic = deferredMic();
    const { result } = setup(ok);
    act(() => result.current.toggle());
    act(() => result.current.toggle());
    act(() => result.current.start());
    expect(mic.getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => mic.grant());
    await waitFor(() => expect(result.current.state).toBe("recording"));
    expect(FakeRecorder.created).toHaveLength(1);
  });

  test("permesso concesso dopo lo smontaggio: il microfono si rilascia e non si registra", async () => {
    const mic = deferredMic();
    const { result, unmount, fetchMock, onError } = setup(ok);
    act(() => result.current.start());
    unmount();
    await act(async () => mic.grant());
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.created).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("permesso negato dopo lo smontaggio: nessun errore mostrato", async () => {
    const mic = deferredMic();
    const { result, unmount, onError } = setup(ok);
    act(() => result.current.start());
    unmount();
    await act(async () => mic.deny());
    expect(onError).not.toHaveBeenCalled();
  });

  test("annullata mentre il browser chiede il permesso: il microfono si rilascia e si può ripartire", async () => {
    const mic = deferredMic();
    const { result } = setup(ok);
    act(() => result.current.start());
    act(() => result.current.cancel());
    await act(async () => mic.grant());
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.created).toHaveLength(0);
    expect(result.current.state).toBe("idle");
    act(() => result.current.start());
    expect(mic.getUserMedia).toHaveBeenCalledTimes(2);
  });

  test("annullata mentre registra: registrazione chiusa, microfono rilasciato, niente audio al server", async () => {
    const mic = deferredMic();
    const { result, fetchMock, onTranscript, onError } = setup(ok);
    act(() => result.current.start());
    await act(async () => mic.grant());
    await waitFor(() => expect(result.current.state).toBe("recording"));
    act(() => result.current.cancel());
    expect(result.current.state).toBe("idle");
    expect(FakeRecorder.created[0]!.state).toBe("inactive");
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  test("smontata mentre registra: come sopra, e il timer dei 2 minuti non invia più niente", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mic = deferredMic();
    const { result, unmount, fetchMock } = setup(ok);
    act(() => result.current.start());
    await act(async () => mic.grant());
    await waitFor(() => expect(result.current.state).toBe("recording"));
    unmount();
    expect(FakeRecorder.created[0]!.state).toBe("inactive");
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DICTATION_MAX_MS + 1000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("smontata mentre trascrive: la risposta non arriva più a nessuno", async () => {
    let answer!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const { result, unmount } = renderHook(() => useDictation({ onTranscript, onError }));
    await record(result);
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.state).toBe("transcribing"));
    // in trascrizione un altro tocco non fa niente
    act(() => result.current.toggle());
    expect(FakeRecorder.created).toHaveLength(1);
    unmount();
    await act(async () => answer(ok()));
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("dettatura: rifiuti del server (Trello #155)", () => {
  test.each([
    [429, "transcription_limit", undefined, "dictation.limit"],
    [429, "transcription_in_progress", undefined, "dictation.inProgress"],
    [429, "transcription_plan_limit", "player", "dictation.planLimit"],
    [429, "transcription_plan_limit", "gestore", "dictation.serviceSuspended"],
    [413, "audio_too_large", undefined, "dictation.tooLong"],
    [422, "empty_transcript", undefined, "dictation.failed"],
  ] as const)("%i %s (%s): %s", async (status, error, role, key) => {
    const { result, onError, onTranscript } = setup(() => new Response(JSON.stringify({ error }), { status }), role);
    await record(result);
    act(() => result.current.stop());
    await waitFor(() => expect(onError).toHaveBeenCalledWith(key));
    expect(onTranscript).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.state).toBe("idle"));
  });

  test("ogni rifiuto ha un testo suo, diverso dall'errore generico", () => {
    const keys = [transcribeErrorKey("transcription_limit"), transcribeErrorKey("transcription_in_progress"), transcribeErrorKey("transcription_plan_limit"), transcribeErrorKey("transcription_plan_limit", "gestore"), transcribeErrorKey("audio_too_large")];
    expect(new Set(keys.map((k) => it[k])).size).toBe(keys.length);
    for (const k of keys) expect(it[k]).not.toBe(it["dictation.failed"]);
    expect(transcribeErrorKey(undefined)).toBe("dictation.failed");
  });
});
