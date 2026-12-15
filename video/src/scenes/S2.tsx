import React from "react";
import { Flight } from "../components/Flight";
import { StepTitle } from "../components/StepTitle";
import { TEXT, Timeline } from "../script";

/** S2 richiesta: titolo del passo e volo del messaggio (la chat vive nello Stage). */
export const S2: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    <StepTitle text={TEXT.steps[0]} from={tl.S2.from} to={tl.S2.to} t={t} />
    {tl.flights.filter((f) => f.start >= tl.S2.from && f.start < tl.S2.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
