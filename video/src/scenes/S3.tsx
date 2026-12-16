import React from "react";
import { Flight } from "../components/Flight";
import { Timeline } from "../script";

/** S3 da chiedere: la card risultato e la bolla sono nello Stage; qui i voli. */
export const S3: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    {tl.flights.filter((f) => f.start >= tl.S3.from && f.start < tl.S3.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
