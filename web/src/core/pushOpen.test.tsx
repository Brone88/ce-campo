import "@testing-library/jest-dom/vitest";
import { act, render } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PushOpenListener } from "./pushOpen";

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}

let handlers: Array<(e: MessageEvent) => void> = [];
const controller = { postMessage: vi.fn() };

beforeEach(() => {
  handlers = [];
  controller.postMessage.mockClear();
  Object.defineProperty(navigator, "serviceWorker", {
    value: {
      controller,
      addEventListener: (_: string, fn: (e: MessageEvent) => void) => handlers.push(fn),
      removeEventListener: (_: string, fn: (e: MessageEvent) => void) => void (handlers = handlers.filter((h) => h !== fn)),
    },
    configurable: true,
  });
});
afterEach(() => Reflect.deleteProperty(navigator, "serviceWorker"));

const send = (data: unknown, source: unknown = null) => act(() => handlers.forEach((h) => h({ data, source } as unknown as MessageEvent)));

function mount(initial = "/gestore/account") {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <PushOpenListener />
      <Where />
    </MemoryRouter>,
  );
}

describe("clic su una push: la pagina conferma e naviga nell'app", () => {
  test("conferma subito al mittente e naviga con il router (nessun reload)", () => {
    const s = mount();
    const source = { postMessage: vi.fn() };
    send({ type: "open-url", id: "x1", url: `${window.location.origin}/gestore/calendario?verifica=c1` }, source);
    expect(source.postMessage).toHaveBeenCalledWith({ type: "open-url-ack", id: "x1" });
    expect(s.getByTestId("where")).toHaveTextContent("/gestore/calendario?verifica=c1");
  });

  test("senza source risponde tramite il controller del service worker; URL relativo valido", () => {
    const s = mount();
    send({ type: "open-url", id: "x2", url: "/gestore/prenotazioni/b1" });
    expect(controller.postMessage).toHaveBeenCalledWith({ type: "open-url-ack", id: "x2" });
    expect(s.getByTestId("where")).toHaveTextContent("/gestore/prenotazioni/b1");
  });

  test("altra origine, messaggi di altro tipo o malformati: nessuna conferma e nessuna navigazione", () => {
    const s = mount();
    send({ type: "open-url", id: "x3", url: "https://evil.example/gestore/calendario" });
    send({ type: "open-url", id: "x3", url: "//evil.example/x" });
    send({ type: "altro", id: "x3", url: "/gestore/calendario" });
    send({ type: "open-url", url: "/gestore/calendario" });
    send({ type: "open-url", id: "x3" });
    send(null);
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(s.getByTestId("where")).toHaveTextContent("/gestore/account");
  });

  test("lo stesso link a una verifica riapre il dialog anche dopo X: la navigazione riporta `?verifica` (il registro `seen` non c'entra)", () => {
    const s = mount("/gestore/calendario");
    send({ type: "open-url", id: "a", url: "/gestore/calendario?verifica=c1" });
    expect(s.getByTestId("where")).toHaveTextContent("/gestore/calendario?verifica=c1");
    // X: il dialog toglie il parametro; una seconda push per la stessa verifica lo rimette
    send({ type: "open-url", id: "b", url: "/gestore/calendario" });
    send({ type: "open-url", id: "c", url: "/gestore/calendario?verifica=c1" });
    expect(s.getByTestId("where")).toHaveTextContent("/gestore/calendario?verifica=c1");
  });

  test("allo smontaggio l'ascolto sparisce", () => {
    const s = mount();
    s.unmount();
    expect(handlers).toHaveLength(0);
  });
});
