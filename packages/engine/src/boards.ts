// Built-in boards. Both are original maps; HARBOR uses the classic edition's
// economy (prices, rents, building costs, mortgage values, taxes) and is the
// default for every room and every evaluation. MERIDIAN keeps the topology
// but changes the economy and is used to test generalization.

import type { BoardConfig } from './board.ts';
import harborJson from '../boards/harbor.json' with { type: 'json' };
import meridianJson from '../boards/meridian.json' with { type: 'json' };

export const HARBOR = harborJson as unknown as BoardConfig;
export const MERIDIAN = meridianJson as unknown as BoardConfig;

export const BUILTIN_BOARDS: readonly BoardConfig[] = [HARBOR, MERIDIAN];

export function builtinBoard(id: string): BoardConfig {
  const b = BUILTIN_BOARDS.find((x) => x.id === id);
  if (!b) throw new RangeError(`unknown board ${id}`);
  return b;
}
