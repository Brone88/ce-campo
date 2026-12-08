import { afterEach, describe, expect, test, vi } from "vitest";
import { ACK_RETRY_MS, ackPush, isAckUrl, pushData, showThenAck, type AckFetch } from "./swAck";

const URL_OK = "https://api.example.test/api/push/ack?t=abc";
const now = () => Promise.resolve();
afterEach(() => vi.useRealTimers());

describe("ackPush", () => {
  test("https: POST senza corpo né intestazioni, credenziali omesse, keepalive, cors, con timeout", async () => {
    const f = vi.fn<AckFetch>(async () => ({ ok: true }));
    await ackPush({ ackUrl: URL_OK }, f);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(URL_OK);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", keepalive: true, mode: "cors" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init).not.toHaveProperty("body");
    expect(init).not.toHaveProperty("headers");
  });

  test("senza ackUrl o con un indirizzo non https: non chiama", async () => {
    const f = vi.fn<AckFetch>(async () => ({ ok: true }));
    await ackPush({}, f);
    await ackPush({ ackUrl: 12 }, f);
    await ackPush({ ackUrl: "http://api.example.test/x" }, f);
    await ackPush({ ackUrl: "javascript:alert(1)" }, f);
    await ackPush({ ackUrl: "non un indirizzo" }, f);
    expect(f).not.toHaveBeenCalled();
  });

  test("http solo per localhost", () => {
    expect(isAckUrl("http://localhost:3000/api/push/ack?t=1")).toBe(true);
    expect(isAckUrl("http://127.0.0.1:3000/x")).toBe(true);
  });

  test("errore di rete o risposta non 2xx: un solo nuovo tentativo dopo ~2 s, poi basta; non rifiuta mai", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    const f = vi.fn<AckFetch>().mockRejectedValueOnce(new TypeError("network")).mockResolvedValueOnce({ ok: false });
    await expect(ackPush({ ackUrl: URL_OK }, f, wait)).resolves.toBeUndefined();
    expect(f).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([ACK_RETRY_MS]);
    const g = vi.fn<AckFetch>().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    await ackPush({ ackUrl: URL_OK }, g, wait);
    expect(g).toHaveBeenCalledTimes(2);
  });
});

describe("showThenAck (la composizione del push handler)", () => {
  test("conferma solo dopo che la notifica è stata mostrata", async () => {
    const log: string[] = [];
    const show = async () => {
      await now();
      log.push("show");
    };
    const f: AckFetch = async () => (log.push("ack"), { ok: true });
    await showThenAck({ ackUrl: URL_OK }, show, f);
    expect(log).toEqual(["show", "ack"]);
  });

  test("se showNotification rifiuta, nessuna conferma", async () => {
    const f = vi.fn<AckFetch>(async () => ({ ok: true }));
    await expect(showThenAck({ ackUrl: URL_OK }, () => Promise.reject(new Error("no")), f)).rejects.toThrow("no");
    expect(f).not.toHaveBeenCalled();
  });

  test("conferma che fallisce: la notifica è comunque mostrata e non rifiuta", async () => {
    const show = vi.fn(async () => undefined);
    const f = vi.fn<AckFetch>(async () => Promise.reject(new TypeError("network")));
    await expect(showThenAck({ ackUrl: URL_OK }, show, f, now)).resolves.toBeUndefined();
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe("pushData", () => {
  test("JSON valido: l'oggetto; null, valori semplici, array: oggetto vuoto; JSON non valido: il testo come corpo", () => {
    expect(pushData(() => ({ title: "x" }), () => "t")).toEqual({ title: "x" });
    expect(pushData(() => null, () => "t")).toEqual({});
    expect(pushData(() => 5, () => "t")).toEqual({});
    expect(pushData(() => [1], () => "t")).toEqual({});
    expect(
      pushData(() => {
        throw new SyntaxError("x");
      }, () => "testo"),
    ).toEqual({ body: "testo" });
  });
});
