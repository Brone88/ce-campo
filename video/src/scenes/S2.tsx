import React from "react";
import { Flight } from "../components/Flight";
import { Timeline } from "../script";

/** S2 richiesta: volo del messaggio (la chat vive nello Stage; i titoli dei passi sono in StepTitles). */
export const S2: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    {tl.flights.filter((f) => f.start >= tl.S2.from && f.start < tl.S2.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
