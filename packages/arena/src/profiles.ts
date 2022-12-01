// Declared training profiles. 'diag' is a small CPU diagnostic used by CI
// and smoke runs; it can never stand in for 'full', and evidence produced
// with it is labeled as diagnostic.

import type { TrainConfig } from './train.ts';

export type ProfileName = 'diag' | 'full';

export function trainProfile(name: ProfileName, runId: string, seed: string, outDir: string, workers: number): TrainConfig {
  const common = {
    runId,
    seed,
    outDir,
    lr: 1e-3,
    batch: 256,
    lambda: 0.7,
    epsilonStart: 0.15,
    epsilonEnd: 0.02,
    boards: [
      { id: 'harbor', weight: 0.8 },
      { id: 'meridian', weight: 0.2 },
    ],
    seatWeights: { '2': 0.15, '3': 0.2, '4': 0.4, '5': 0.1, '6': 0.15 },
    league: { self: 0.5, heuristic: 0.35, checkpoint: 0.15 },
    workers,
    roundCap: 150,
  };
  if (name === 'diag') {
    return {
      ...common,
      bootstrapGames: 96,
      selfplayGames: 96,
      gamesPerIter: 24,
      hidden: [64, 32],
      stepsPerIter: 20,
      bufferSize: 20_000,
      keepBootstrap: 0.25,
      keepSelfplay: 0.35,
      checkpointEvery: 2,
    };
  }
  return {
    ...common,
    bootstrapGames: 1200,
    selfplayGames: 4800,
    gamesPerIter: 48,
    hidden: [128, 64],
    stepsPerIter: 40,
    bufferSize: 60_000,
    keepBootstrap: 0.25,
    keepSelfplay: 0.35,
    checkpointEvery: 10,
  };
}
