import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import { C } from "../theme";
import { clamp } from "../anim";
import { FPS, Durations } from "../script-common";
import { LINE_ORDER, Timeline, buildTimeline, musicVolume } from "../script-giocatore";
import { Caption } from "../components/Caption";
import { Closing } from "../components/Closing";
import { Flight } from "../components/Flight";
import { Opening } from "../components/Opening";
import { StepTitles } from "../components/StepTitle";
import { ramp } from "../anim";
import { Stage } from "./Stage";

export type PromoGiocatoreProps = {
  durations: Durations;
};

/** Video B «Per chi gioca» (≈80 s): una prenotazione dall'inizio alla fine. */
export const PromoGiocatore: React.FC<PromoGiocatoreProps> = ({ durations }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const tl: Timeline = buildTimeline(durations);
  const stageOn = t >= tl.S1b.from && t < tl.stageTo;
  const dark = ramp(t, tl.S4.from, tl.S4.from + 0.4) * (1 - ramp(t, tl.T, tl.T + 0.4));
  const fade = clamp((tl.stageTo - t) / (12 / FPS));
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <Opening frame={frame} to={tl.S1.to} />
      {stageOn && <Stage frame={frame} tl={tl} />}
      {stageOn && <StepTitles t={t} steps={tl.steps} dark={dark} fade={fade} />}
      {stageOn && (
        <div style={{ opacity: fade }}>
          {tl.flights.map((f, i) => (
            <Flight key={i} f={f} t={t} />
          ))}
        </div>
      )}
      {tl.captions.map((c, i) => (c.from - 0.2 < t && t < c.to + 0.2 ? <Caption key={i} cap={c} t={t} /> : null))}
      <Closing frame={frame} from={tl.S6.from} to={tl.S6.to} />

      {/* musica: un'istanza sola (il brano dura 103 s, il video 80), dissolvenza finale di 2 s */}
      <Audio src={staticFile("music/soccer-football.mp3")} volume={(f) => musicVolume(f / FPS, tl)} />
      {LINE_ORDER.map((id) => (
        <Sequence key={id} from={Math.round(tl.line[id].start * FPS)} layout="none">
          <Audio src={staticFile(`voice/${id}.mp3`)} volume={1} />
        </Sequence>
      ))}
      {tl.sfx.map((s, i) => {
        const frames = s.cut ? Math.round((s.cut - s.at) * FPS) : undefined;
        return (
          <Sequence key={i} from={Math.round(s.at * FPS)} durationInFrames={frames} layout="none">
            <Audio src={staticFile(`sfx/${s.id}.mp3`)} playbackRate={s.rate ?? 1} volume={(f) => (s.cut ? s.vol * clamp((frames! - f) / 3) : s.vol)} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
