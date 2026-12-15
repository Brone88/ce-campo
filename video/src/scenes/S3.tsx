import React from "react";
import { Flight } from "../components/Flight";
import { StepTitle } from "../components/StepTitle";
import { TEXT, Timeline } from "../script";

/** S3 da chiedere: la card risultato e la bolla sono nello Stage; qui titolo e volo «?». */
export const S3: React.FC<{ t: number; tl: Timeline }> = ({ t, tl }) => (
  <>
    <StepTitle text={TEXT.steps[1]} from={tl.S3.from} to={tl.S3.to} t={t} />
    {tl.flights.filter((f) => f.start >= tl.S3.from && f.start < tl.S3.to).map((f, i) => <Flight key={i} f={f} t={t} />)}
  </>
);
