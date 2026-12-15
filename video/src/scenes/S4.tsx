import React from "react";
import { Flight } from "../components/Flight";
import { StepTitle } from "../components/StepTitle";
import { C } from "../theme";
import { TEXT, Timeline } from "../script";

/** S4 chiamata: titolo lime sul pannello scuro e volo della cornetta; squillo/voci sono nello Stage. */
export const S4: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    <StepTitle text={TEXT.steps[2]} from={tl.S4.from} to={tl.S4.to} t={t} color={C.lime} dotColor={C.lime} />
    {tl.flights.filter((f) => f.start >= tl.S4.from && f.start < tl.S4.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
