import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import { C } from "./theme";
import { clamp } from "./anim";
import { FPS, Durations, LINE_ORDER, Timeline, buildTimeline, musicVolume, pagesVolume } from "./script";
import { Stage } from "./components/Stage";
import { Caption } from "./components/Caption";
import { StepTitles } from "./components/StepTitle";
import { S1 } from "./scenes/S1";
import { S2 } from "./scenes/S2";
import { S3 } from "./scenes/S3";
import { S4 } from "./scenes/S4";
import { S5 } from "./scenes/S5";
import { S6 } from "./scenes/S6";

export type PromoProps = {
  durations: Durations;
};

const within = (t: number, r: { from: number; to: number }) => t >= r.from && t < r.to;

export const Promo: React.FC<PromoProps> = ({ durations }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const tl: Timeline = buildTimeline(durations);
  const stageOn = t >= tl.S1b.from && t < tl.S5.to;
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <S1 frame={frame} tl={tl} />
      {stageOn && <Stage frame={frame} tl={tl} />}
      {stageOn && <StepTitles t={t} tl={tl} />}
      {within(t, tl.S2) && <S2 t={t} tl={tl} />}
      {within(t, tl.S3) && <S3 t={t} tl={tl} />}
      {within(t, tl.S4) && <S4 t={t} tl={tl} />}
      {within(t, tl.S5) && <S5 t={t} tl={tl} />}
      {tl.captions.map((c, i) => (c.from - 0.2 < t && t < c.to + 0.2 ? <Caption key={i} cap={c} t={t} /> : null))}
      <S6 frame={frame} tl={tl} />

      {/* musica: due istanze incrociate in 2 s sotto la prima battuta (il brano dura 103 s, il video di piu; nessun loop) */}
      <Sequence from={0} durationInFrames={Math.round((tl.line.J1a.start + 2) * FPS)} layout="none">
        <Audio src={staticFile("music/soccer-football.mp3")} volume={(f) => musicVolume(f / FPS, tl) * (1 - clamp((f / FPS - tl.line.J1a.start) / 2))} />
      </Sequence>
      <Sequence from={Math.round(tl.line.J1a.start * FPS)} layout="none">
        <Audio src={staticFile("music/soccer-football.mp3")} volume={(f) => musicVolume(f / FPS + tl.line.J1a.start, tl) * clamp(f / FPS / 2)} />
      </Sequence>
      {LINE_ORDER.map((id) => (
        <Sequence key={id} from={Math.round(tl.line[id].start * FPS)} layout="none">
          <Audio src={staticFile(`voice/${id}.mp3`)} volume={1} />
        </Sequence>
      ))}
      {tl.sfx.map((s, i) => {
        const frames = s.cut ? Math.round((s.cut - s.at) * FPS) : undefined;
        return (
          <Sequence key={i} from={Math.round(s.at * FPS)} durationInFrames={frames} layout="none">
            <Audio
              src={staticFile(`sfx/${s.id}.mp3`)}
              playbackRate={s.rate ?? 1}
              volume={(f) => (s.cut ? s.vol * clamp((frames! - f) / 3) : s.vol)}
            />
          </Sequence>
        );
      })}
      <Sequence from={Math.round(tl.ledger.show * FPS)} layout="none">
        <Audio src={staticFile("sfx/pages.mp3")} loop loopVolumeCurveBehavior="extend" volume={(f) => pagesVolume(f / FPS + tl.ledger.show, tl)} />
      </Sequence>
    </AbsoluteFill>
  );
};
