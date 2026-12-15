import React from "react";
import { Flight } from "../components/Flight";
import { StepTitle } from "../components/StepTitle";
import { clamp, FPS } from "../anim";
import { S5_AT, TEXT, Timeline } from "../script";

/** S5 conferma: voli del «✓» (due tratti) e dell'avviso; la card e le pill sono nello Stage. */
export const S5: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => {
  // titolo e chip dell'avviso sfumano con lo Stage negli ultimi 12 frame
  const fade = clamp((tl.S5.to - t) / (12 / FPS));
  return (
    <>
      <StepTitle text={TEXT.steps[3]} from={tl.S5.from} to={tl.T + S5_AT.montageFrom} t={t} fade={fade} />
      <StepTitle text={TEXT.s5b} from={tl.T + S5_AT.montageFrom} to={tl.S5.to} t={t} fade={fade} />
      <div style={{ opacity: fade }}>
        {tl.flights.filter((f) => f.start >= tl.S5.from && f.start < tl.S5.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
      </div>
    </>
  );
};
