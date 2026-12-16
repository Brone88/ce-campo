import React from "react";
import { Composition, staticFile } from "remotion";
import { getAudioDurationInSeconds } from "@remotion/media-utils";
import { DEFAULT_DURATIONS, Durations, FPS, HEIGHT, LineId, WIDTH } from "./script-common";
import { LINE_ORDER, buildTimeline } from "./script-giocatore";
import { PromoGiocatore, PromoGiocatoreProps } from "./giocatore/PromoGiocatore";
import * as G from "./script-gestore";
import { PromoGestore, PromoGestoreProps } from "./gestore/PromoGestore";

/** Durate reali delle voci (calculateMetadata): governano i tempi della chiamata e quindi la durata totale. */
async function voiceDurations(ids: LineId[], base: Durations): Promise<Durations> {
  const durations = { ...base };
  for (const id of ids) {
    try {
      durations[id] = await getAudioDurationInSeconds(staticFile(`voice/${id}.mp3`));
    } catch {
      /* file mancante: durata di riserva */
    }
  }
  return durations;
}

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="PromoGiocatore"
      component={PromoGiocatore}
      width={WIDTH}
      height={HEIGHT}
      fps={FPS}
      durationInFrames={Math.round(buildTimeline(DEFAULT_DURATIONS).total * FPS)}
      defaultProps={{ durations: DEFAULT_DURATIONS } satisfies PromoGiocatoreProps}
      calculateMetadata={async ({ props }) => {
        const durations = await voiceDurations(LINE_ORDER, props.durations);
        return { durationInFrames: Math.ceil(buildTimeline(durations).total * FPS), props: { durations } };
      }}
    />
    <Composition
      id="PromoGestore"
      component={PromoGestore}
      width={WIDTH}
      height={HEIGHT}
      fps={FPS}
      durationInFrames={Math.round(G.buildTimeline(DEFAULT_DURATIONS).total * FPS)}
      defaultProps={{ durations: DEFAULT_DURATIONS } satisfies PromoGestoreProps}
      calculateMetadata={async ({ props }) => {
        const durations = await voiceDurations([...G.LINE_ORDER, G.PLAYER_LINE, G.AIRONE_LINE, ...G.AIRONE_MURMURS], props.durations);
        return { durationInFrames: Math.ceil(G.buildTimeline(durations).total * FPS), props: { durations } };
      }}
    />
  </>
);
