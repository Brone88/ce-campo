import React from "react";
import { Composition } from "remotion";
import { FPS, H, TutComposition, W, type Clip } from "./kit";
import { GIOCATORE } from "./giocatore";
import { GESTORE } from "./gestore";

const ALL: Clip[] = [...GIOCATORE, ...GESTORE];
// Remotion serializza i defaultProps: la scena (una funzione) resta nel closure di un componente per clip.
const WRAPPED = ALL.map((clip) => ({ clip, Comp: () => <TutComposition clip={clip} /> }));

export const TutorialRoot: React.FC = () => (
  <>
    {WRAPPED.map(({ clip, Comp }) => (
      <Composition
        key={`${clip.series}-${clip.id}`}
        id={`Tut-${clip.series}-${clip.id}`}
        component={Comp}
        width={W}
        height={H}
        fps={FPS}
        durationInFrames={Math.max(1, Math.round(clip.dur * FPS))}
      />
    ))}
  </>
);
