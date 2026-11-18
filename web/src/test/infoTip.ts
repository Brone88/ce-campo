import { vi } from "vitest";

type Listener = () => void;

/** matchMedia finto: restituisce il setter di «puntatore fine». */
export function stubMedia(fine: boolean) {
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
export function stubPopover() {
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
