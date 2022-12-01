// The tuned heuristic baseline. Parameters come from the recorded coordinate
// search in tuned/heuristic-v1.json (see packages/arena/src/tune.ts); the
// file also keeps every comparison made, so the tuning can be audited.

import tunedJson from '../tuned/heuristic-v1.json' with { type: 'json' };
import type { HeuristicParams } from './heuristic.ts';
import { DEFAULT_HEURISTIC, mergeParams } from './heuristic.ts';

interface TunedFile {
  schema: 'deedline.tuned/1';
  totalGames: number;
  params: HeuristicParams;
}

const file = tunedJson as unknown as TunedFile;

export const TUNED_HEURISTIC: HeuristicParams = mergeParams(DEFAULT_HEURISTIC, file.params);
export const TUNING_GAMES = file.totalGames;
