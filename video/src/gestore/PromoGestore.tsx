import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import { C } from "../theme";
import { clamp, ramp } from "../anim";
import { FPS, Durations } from "../script-common";
import { LINE_ORDER, AIRONE_LINE, AIRONE_MURMURS, PLAYER_LINE, Timeline, TEXT, buildTimeline, musicVolume, pagesVolume } from "../script-gestore";
import { Caption } from "../components/Caption";
import { Closing } from "../components/Closing";
import { Flight } from "../components/Flight";
import { Opening } from "../components/Opening";
import { StepTitles } from "../components/StepTitle";
import { GNODES, Stage } from "./Stage";
import { LedgerPanel } from "./LedgerPanel";

export type PromoGestoreProps = { durations: Durations };

/** Video A «Per i gestori» (≈124 s): il vecchio modo, due telefoni a confronto, il calendario che si riempie. */
export const PromoGestore: React.FC<PromoGestoreProps> = ({ durations }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const tl: Timeline = buildTimeline(durations);
  const stageOn = t >= tl.S1b.from && t < tl.S5.to;
  const call = ramp(t, tl.S3.from, tl.S3.from + 0.4) * (1 - ramp(t, tl.T4, tl.T4 + 0.4));
  const fade = clamp((tl.S5.to - t) / (12 / FPS));
  const pos = { left: 960, top: 36, center: true };
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <Opening frame={frame} to={tl.S1.to} hero={TEXT.open.hero} eyebrow={TEXT.open.eyebrow} />
      {t >= tl.S0.from && t < tl.S0.to && <LedgerPanel t={t} tl={tl} />}
      {stageOn && <Stage frame={frame} tl={tl} />}
      {stageOn && t >= tl.S2.from && <StepTitles t={t} steps={tl.steps} dark={call} fade={fade} pos={pos} />}
      {stageOn && (
        <div style={{ opacity: fade }}>
          {tl.flights.map((f, i) => (
            <Flight key={i} f={f} t={t} nodes={GNODES} />
          ))}
        </div>
      )}
      {tl.captions.map((c, i) => (c.from - 0.2 < t && t < c.to + 0.2 ? <Caption key={i} cap={c} t={t} cx={960} bottom={26} maxWidth={1500} size={34} /> : null))}
      <Closing frame={frame} from={tl.S6.from} to={tl.S6.to} lead={TEXT.closing.lead} accent={TEXT.closing.accent} />

      {/* musica: due istanze (il brano dura 103 s, il video ≈ 124): la seconda parte da music.switchAt con dissolvenza incrociata */}
      <Sequence from={0} durationInFrames={Math.round(tl.music.firstTo * FPS)} layout="none">
        <Audio src={staticFile("music/soccer-football.mp3")} volume={(f) => musicVolume(f / FPS, tl) * (1 - clamp((f / FPS - tl.music.switchAt) / tl.music.fade))} />
      </Sequence>
      <Sequence from={Math.round(tl.music.switchAt * FPS)} layout="none">
        <Audio src={staticFile("music/soccer-football.mp3")} volume={(f) => musicVolume(f / FPS + tl.music.switchAt, tl) * clamp(f / FPS / tl.music.fade)} />
      </Sequence>
      <Sequence from={Math.round(tl.ledger.askAt * FPS)} layout="none">
        <Audio src={staticFile(`voice/${PLAYER_LINE}.mp3`)} volume={1} />
      </Sequence>
      <Sequence from={Math.round(tl.ledger.answerAt * FPS)} layout="none">
        <Audio src={staticFile(`voice/${AIRONE_LINE}.mp3`)} volume={1} />
      </Sequence>
      {AIRONE_MURMURS.map((id, i) => (
        <Sequence key={id} from={Math.round((i === 0 ? tl.ledger.a1At : tl.ledger.a2At) * FPS)} layout="none">
          <Audio src={staticFile(`voice/${id}.mp3`)} volume={0.9} />
        </Sequence>
      ))}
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
      <Sequence from={Math.round(tl.S0.from * FPS)} durationInFrames={Math.round((tl.S0.to - tl.S0.from) * FPS)} layout="none">
        <Audio src={staticFile("sfx/pages.mp3")} loop loopVolumeCurveBehavior="extend" volume={(f) => pagesVolume(f / FPS + tl.S0.from, tl)} />
      </Sequence>
    </AbsoluteFill>
  );
};
