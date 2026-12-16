import React from "react";
import { Flight } from "../components/Flight";
import { Timeline } from "../script";

/** S4 chiamata: volo della cornetta; squillo/voci sono nello Stage. */
export const S4: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    {tl.flights.filter((f) => f.start >= tl.S4.from && f.start < tl.S4.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
