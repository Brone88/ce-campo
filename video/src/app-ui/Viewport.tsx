// Viewport del telefono: un iframe di 390 x 821 px CSS. Le media query della PWA (da 1024 px: barra laterale del gestore) leggono la larghezza
// dell'iframe e non quella del video (1920): la PWA si comporta come su un telefono. Gli stili dei moduli CSS, iniettati nella pagina,
// si copiano nell'iframe; il contenuto è un portale React (i contesti di Remotion passano).
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDelayRender } from "remotion";

export const VIEW_W = 390;
export const VIEW_H = 821;

export const Viewport: React.FC<{ children: React.ReactNode; scale: number }> = ({ children, scale }) => {
  const ref = useRef<HTMLIFrameElement>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const { delayRender, continueRender } = useDelayRender();
  const [handle] = useState(() => delayRender("viewport iframe"));
  const done = useRef(false);

  const setup = () => {
    const doc = ref.current?.contentDocument;
    if (!doc || !doc.body || done.current) return;
    done.current = true;
    doc.documentElement.style.cssText = "background:transparent;";
    doc.body.style.cssText = "margin:0;overflow:hidden;position:relative;";
    for (const el of Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'))) doc.head.appendChild(el.cloneNode(true));
    setBody(doc.body);
  };
  // dopo il montaggio del portale: attende font e un fotogramma di layout
  useEffect(() => {
    if (!body) return;
    const id = requestAnimationFrame(() => continueRender(handle));
    return () => cancelAnimationFrame(id);
  }, [body, continueRender, handle]);

  return (
    <>
      <iframe
        ref={ref}
        title="app"
        srcDoc="<!doctype html><html><head></head><body></body></html>"
        onLoad={setup}
        style={{ width: VIEW_W, height: VIEW_H, border: 0, display: "block", transform: `scale(${scale})`, transformOrigin: "0 0", background: "transparent" }}
      />
      {body && createPortal(children, body)}
    </>
  );
};
