import { useEffect, type RefObject } from "react";

/** Porta in vista il primo errore di campo del modulo quando compare: può stare lontano dal pulsante di invio. */
export function useRevealError(formRef: RefObject<HTMLFormElement | null>, error: unknown) {
  useEffect(() => {
    if (!error) return;
    formRef.current?.querySelector<HTMLElement>('[role="alert"]')?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [formRef, error]);
}
