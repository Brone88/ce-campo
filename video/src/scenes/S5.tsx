import React from "react";
import { Flight } from "../components/Flight";
import { clamp, FPS } from "../anim";
import { Timeline } from "../script";

/** S5: voli del «✓», dell'avviso e delle richieste parallele; card e pill sono nello Stage. */
export const S5: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  // i voli sfumano con lo Stage negli ultimi 12 frame
  const fade = clamp((tl.S5.to - t) / (12 / FPS));
  return (
    <div style={{ opacity: fade }}>
      {tl.flights.filter((f) => f.start >= tl.S5.from && f.start < tl.S5.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
    </div>
  );
};
