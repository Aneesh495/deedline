// Board lookups written directly over BoardConfig. The oracle deliberately
// does not use the engine's BoardIndex or economy helpers, so a mistake in
// those cannot be copied into the reference.

import type { BoardConfig, RuleProfile } from '@deedline/engine';

export interface OracleBoard {
  cfg: BoardConfig;
  rules: RuleProfile;
  n: number;
  kind: string[];
  group: (string | null)[];
  members: Record<string, number[]>;
  transitList: number[];
  utilityList: number[];
  price: number[];
  mortgageValue: number[];
  liftCost: number[];
  houseCost: number[];
  deckOfCard: Record<string, 'fortune' | 'commons'>;
  keepable: Record<string, boolean>;
  jail: number;
}

export function tables(cfg: BoardConfig, rules: RuleProfile): OracleBoard {
  const n = cfg.spaces.length;
  const kind: string[] = [];
  const group: (string | null)[] = [];
  const members: Record<string, number[]> = {};
  const transitList: number[] = [];
  const utilityList: number[] = [];
  const price: number[] = [];
  const mortgageValue: number[] = [];
  const liftCost: number[] = [];
  const houseCost: number[] = [];
  let jail = -1;
  for (let i = 0; i < n; i++) {
    const sp = cfg.spaces[i]!;
    kind.push(sp.kind);
    group.push(sp.kind === 'street' ? sp.group : null);
    price.push('price' in sp ? sp.price : 0);
    mortgageValue.push('mortgage' in sp ? sp.mortgage : 0);
    liftCost.push('unmortgage' in sp ? sp.unmortgage : 0);
    houseCost.push(sp.kind === 'street' ? sp.houseCost : 0);
    if (sp.kind === 'street') (members[sp.group] ??= []).push(i);
    if (sp.kind === 'transit') transitList.push(i);
    if (sp.kind === 'utility') utilityList.push(i);
    if (sp.kind === 'jail') jail = i;
  }
  const deckOfCard: Record<string, 'fortune' | 'commons'> = {};
  const keepable: Record<string, boolean> = {};
  for (const d of ['fortune', 'commons'] as const) {
    for (const c of cfg.decks[d].cards) {
      deckOfCard[c.id] = d;
      keepable[c.id] = c.effect.type === 'jailCard';
    }
  }
  return { cfg, rules, n, kind, group, members, transitList, utilityList, price, mortgageValue, liftCost, houseCost, deckOfCard, keepable, jail };
}

export const isDeed = (t: OracleBoard, i: number): boolean => t.kind[i] === 'street' || t.kind[i] === 'transit' || t.kind[i] === 'utility';
