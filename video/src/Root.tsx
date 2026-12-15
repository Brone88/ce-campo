import React from "react";
import { Composition, staticFile } from "remotion";
import { getAudioDurationInSeconds } from "@remotion/media-utils";
import { Promo, PromoProps } from "./Promo";
import { DEFAULT_DURATIONS, Durations, FPS, HEIGHT, LINE_ORDER, WIDTH, buildTimeline } from "./script";

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Promo"
    component={Promo}
    width={WIDTH}
    height={HEIGHT}
    fps={FPS}
    durationInFrames={Math.round(buildTimeline(DEFAULT_DURATIONS).total * FPS)}
    defaultProps={{ durations: DEFAULT_DURATIONS } satisfies PromoProps}
    calculateMetadata={async ({ props }) => {
      // le durate reali delle voci governano i tempi di S4 (e quindi la durata totale)
      const durations = { ...props.durations } as Durations;
      for (const id of LINE_ORDER) {
        try {
          durations[id] = await getAudioDurationInSeconds(staticFile(`voice/${id}.mp3`));
        } catch {
          /* file mancante: durata di riserva */
        }
      }
      return { durationInFrames: Math.ceil(buildTimeline(durations).total * FPS), props: { durations } };
    }}
  />
);
