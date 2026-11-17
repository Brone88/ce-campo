import { useState } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithApp } from "../../test/helpers";
import { CheckField } from "../CheckField/CheckField";
import { Dialog } from "../Dialog/Dialog";
import { InfoTip } from "./InfoTip";

type Listener = () => void;

/** matchMedia finto: restituisce il setter di «puntatore fine». */
function stubMedia(fine: boolean) {
  const listeners = new Set<Listener>();
  let matches = fine;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, l: Listener) => listeners.add(l),
      removeEventListener: (_: string, l: Listener) => listeners.delete(l),
    })),
  );
  return (next: boolean) => {
    matches = next;
    listeners.forEach((l) => l());
  };
}

/** Popover API finta: jsdom non la conosce. */
function stubPopover() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const orig = { show: proto.showPopover, hide: proto.hidePopover };
  const openSet = new WeakSet<Element>();
  proto.showPopover = function (this: HTMLElement) {
    openSet.add(this);
    this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  };
  proto.hidePopover = function (this: HTMLElement) {
    openSet.delete(this);
    this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  };
  const matches = Element.prototype.matches;
  Element.prototype.matches = function (this: Element, sel: string) {
    return sel === ":popover-open" ? openSet.has(this) : matches.call(this, sel);
  };
  return () => {
    proto.showPopover = orig.show;
    proto.hidePopover = orig.hide;
    Element.prototype.matches = matches;
  };
}

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("InfoTip", () => {
  test("senza Popover API: sempre bottom sheet, anche con puntatore fine", () => {
    stubMedia(true);
    renderWithApp(<InfoTip title="Etichetta">Testo</InfoTip>);
    const btn = screen.getByRole("button", { name: "Informazioni" });
    expect(btn).toHaveAttribute("aria-haspopup", "dialog");
    expect(btn).not.toHaveAttribute("popovertarget");
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("puntatore grossolano: sheet con titolo e testo, si chiude con la X", () => {
    stubMedia(false);
    restore = stubPopover();
    renderWithApp(<InfoTip title="Etichetta">Testo</InfoTip>);
    const btn = screen.getByRole("button", { name: "Informazioni" });
    expect(btn).toHaveAttribute("aria-haspopup", "dialog");
    expect(btn).not.toHaveAttribute("popovertarget");
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    const sheet = screen.getByRole("dialog", { name: "Etichetta" });
    expect(sheet).toHaveTextContent("Testo");
    expect(sheet.className).toContain("sheet");
    fireEvent.click(screen.getByRole("button", { name: "Chiudi" }));
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("puntatore fine con Popover API: tooltip, aria e nessun sheet", () => {
    stubMedia(true);
    restore = stubPopover();
    renderWithApp(
      <InfoTip title="Etichetta" id="tip-1">
        Testo
      </InfoTip>,
    );
    const btn = screen.getByRole("button", { name: "Informazioni" });
    expect(btn).toHaveAttribute("popovertarget", "tip-1");
    expect(btn).toHaveAttribute("aria-controls", "tip-1");
    expect(btn).toHaveAttribute("aria-describedby", "tip-1");
    expect(btn).not.toHaveAttribute("aria-haspopup");
    const tip = document.getElementById("tip-1")!;
    expect(tip).toHaveAttribute("role", "tooltip");
    expect(tip).toHaveAttribute("popover", "auto");
    expect(btn).toHaveAccessibleDescription("Testo");
    expect(document.querySelector("dialog")).toBeNull();

    act(() => tip.showPopover());
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(tip.dataset.side).toBeDefined();
    // Esc e click fuori li gestisce il browser: al componente arriva la chiusura
    act(() => tip.hidePopover());
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("hover: apre dopo 150ms e chiude 100ms dopo l'uscita; il click lo fissa", () => {
    vi.useFakeTimers();
    stubMedia(true);
    restore = stubPopover();
    renderWithApp(
      <InfoTip title="Etichetta" id="tip-2">
        Testo
      </InfoTip>,
    );
    const btn = screen.getByRole("button", { name: "Informazioni" });
    fireEvent.pointerEnter(btn, { pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(149));
    expect(btn).toHaveAttribute("aria-expanded", "false");
    act(() => void vi.advanceTimersByTime(2));
    expect(btn).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerLeave(btn);
    act(() => void vi.advanceTimersByTime(101));
    expect(btn).toHaveAttribute("aria-expanded", "false");

    // riapre da hover: il click lo fissa (preventDefault) e l'uscita non lo chiude
    fireEvent.pointerEnter(btn, { pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(151));
    expect(fireEvent.click(btn)).toBe(false);
    fireEvent.pointerLeave(btn);
    act(() => void vi.advanceTimersByTime(500));
    expect(btn).toHaveAttribute("aria-expanded", "true");
  });

  test("il cambio della media query passa da sheet a tooltip", () => {
    const setFine = stubMedia(false);
    restore = stubPopover();
    renderWithApp(
      <InfoTip title="Etichetta" id="tip-3">
        Testo
      </InfoTip>,
    );
    const btn = screen.getByRole("button", { name: "Informazioni" });
    expect(btn).not.toHaveAttribute("popovertarget");
    act(() => setFine(true));
    expect(btn).toHaveAttribute("popovertarget", "tip-3");
  });
});

describe("CheckField con InfoTip", () => {
  test("il testo è la descrizione di casella e bottone, non una nota visibile", () => {
    stubMedia(false);
    renderWithApp(<CheckField checked={false} onChange={vi.fn()} label="Etichetta" hint="Nota" />);
    expect(screen.getByRole("checkbox")).toHaveAccessibleDescription("Nota");
    expect(screen.getByRole("button", { name: "Informazioni" })).toHaveAccessibleDescription("Nota");
    expect(screen.getByText("Nota")).not.toBeVisible();
  });
});

describe("Dialog annidati", () => {
  function Nested({ onParentClose }: { onParentClose: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <Dialog
        open={open}
        title="Modifica campo"
        locked
        onClose={() => {
          onParentClose();
          setOpen(false);
        }}
      >
        <CheckField checked={false} onChange={vi.fn()} label="Preferito" hint="Istruzione" />
      </Dialog>
    );
  }

  test("chiudere il sheet non chiude il dialog padre; Esc sul sheet non è bloccato dal locked del padre", () => {
    stubMedia(false);
    const onParentClose = vi.fn();
    renderWithApp(<Nested onParentClose={onParentClose} />);
    const parent = screen.getByRole("dialog", { name: "Modifica campo", hidden: true });
    const btn = screen.getByRole("button", { name: "Informazioni", hidden: true });
    fireEvent.click(btn);
    const sheet = screen.getByRole("dialog", { name: "Preferito", hidden: true });

    const sheetCancel = new Event("cancel", { cancelable: true });
    fireEvent(sheet, sheetCancel);
    expect(sheetCancel.defaultPrevented).toBe(false);
    const parentCancel = new Event("cancel", { cancelable: true });
    fireEvent(parent, parentCancel);
    expect(parentCancel.defaultPrevented).toBe(true);

    fireEvent(sheet, new Event("close"));
    expect(onParentClose).not.toHaveBeenCalled();
    expect(btn).toHaveAttribute("aria-expanded", "false");
    fireEvent(parent, new Event("close"));
    expect(onParentClose).toHaveBeenCalledTimes(1);
  });

  const rect = { left: 0, right: 100, top: 100, bottom: 200, width: 100, height: 100, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;

  test("fondale: chiude solo il sheet, e solo se il click è fuori dal riquadro", () => {
    const onClose = vi.fn();
    renderWithApp(
      <Dialog open variant="sheet" title="Sheet" onClose={onClose}>
        <p>Corpo</p>
      </Dialog>,
    );
    const sheet = screen.getByRole("dialog", { hidden: true });
    vi.spyOn(sheet, "getBoundingClientRect").mockReturnValue(rect);
    fireEvent.click(sheet, { clientX: 50, clientY: 150 }); // sul padding: dentro
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Corpo"), { clientX: 500, clientY: 500 }); // il target non è il dialog
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(sheet, { clientX: 50, clientY: 50 }); // fondale
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("un dialog normale non chiude al click sul fondale", () => {
    const plain = vi.fn();
    renderWithApp(
      <Dialog open title="Normale" onClose={plain}>
        <p>Corpo</p>
      </Dialog>,
    );
    const d = screen.getByRole("dialog", { name: "Normale", hidden: true });
    vi.spyOn(d, "getBoundingClientRect").mockReturnValue(rect);
    fireEvent.click(d, { clientX: 50, clientY: 50 });
    expect(plain).not.toHaveBeenCalled();
  });
});
