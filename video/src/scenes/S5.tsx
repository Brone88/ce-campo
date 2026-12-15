import React from "react";
import { Flight } from "../components/Flight";
import { StepTitle } from "../components/StepTitle";
import { TEXT, Timeline } from "../script";

/** S5 conferma: voli del «✓» (due tratti) e dell'avviso; la card e le pill sono nello Stage. */
export const S5: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    <StepTitle text={TEXT.steps[3]} from={tl.S5.from} to={tl.S5.to} t={t} />
    {tl.flights.filter((f) => f.start >= tl.S5.from && f.start < tl.S5.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
