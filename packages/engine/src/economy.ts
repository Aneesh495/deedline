// Economic rules that do not depend on the continuation stack: rent,
// building legality and effects, mortgages, liquidation and net worth.
// Every money movement goes through transfer() so the ledger stays balanced.

import type { StreetDef } from './board.ts';
import { propertyDef, spaceDef, streetDef } from './board.ts';
import type { RuleViolation } from './errors.ts';
import { violation } from './errors.ts';
import type { EngineContext } from './state.ts';
import { ownsFullGroup, player } from './state.ts';
import type { BuildingType, GameEvent, GameState, LandingMod, Money, Party, Seat, SpaceIdx } from './types.ts';
import { BANK, HOTEL_LEVEL, MAX_HOUSES } from './types.ts';

/** Move money between two parties and record it. Amount must be a positive integer. */
export function transfer(s: GameState, from: Party, to: Party, amount: Money, reason: string, ev: GameEvent[]): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    if (amount === 0) return;
    throw new RangeError(`transfer amount must be a positive integer, got ${amount}`);
  }
  if (from === to) throw new RangeError('transfer to self');
  if (from === BANK) s.bank.paidOut += amount;
  else {
    const p = player(s, from);
    if (p.cash < amount) throw new RangeError(`transfer overdraws seat ${from}: ${p.cash} < ${amount}`);
    p.cash -= amount;
  }
  if (to === BANK) s.bank.received += amount;
  else player(s, to).cash += amount;
  ev.push({ e: 'transfer', from, to, amount, reason });
}

export function countOwned(s: GameState, list: readonly SpaceIdx[], seat: Seat): number {
  let n = 0;
  for (const i of list) if (s.props[i]!.owner === seat) n++;
  return n;
}

/**
 * Rent owed for landing on `space`. `dice` is the total that determines
 * utility rent; callers pass the movement roll or a fresh roll.
 * Mortgaged properties earn nothing, but they still count toward the owner's
 * transit and utility totals and toward full-set ownership (§ Rent).
 */
export function rentFor(ctx: EngineContext, s: GameState, space: SpaceIdx, dice: number, mod: LandingMod): Money {
  const pr = s.props[space];
  if (!pr || pr.owner === BANK || pr.mortgaged) return 0;
  const def = propertyDef(ctx.b, space);
  switch (def.kind) {
    case 'street': {
      if (pr.level === 0) {
        const full = ownsFullGroup(s, ctx, pr.owner, def.group);
        return def.rents[0] * (full ? ctx.r.rent.fullSetMultiplier : 1);
      }
      return def.rents[pr.level] as Money;
    }
    case 'transit': {
      const n = countOwned(s, ctx.b.transit, pr.owner);
      const base = def.rents[n - 1] as Money;
      return mod === 'transitDouble' ? base * ctx.r.rent.transitCardMultiplier : base;
    }
    case 'utility': {
      const n = countOwned(s, ctx.b.utilities, pr.owner);
      const mult = mod === 'utilityTen' ? ctx.r.rent.utilityCardMultiplier : (def.multipliers[n - 1] as number);
      return mult * dice;
    }
  }
}

export function groupLevels(ctx: EngineContext, s: GameState, group: string): number[] {
  return (ctx.b.groupStreets.get(group) ?? []).map((i) => s.props[i]!.level);
}

function groupHasMortgage(ctx: EngineContext, s: GameState, group: string): boolean {
  for (const i of ctx.b.groupStreets.get(group) ?? []) if (s.props[i]!.mortgaged) return true;
  return false;
}

export function groupHasBuildings(ctx: EngineContext, s: GameState, group: string): boolean {
  for (const i of ctx.b.groupStreets.get(group) ?? []) if (s.props[i]!.level > 0) return true;
  return false;
}

export function buildTypeAt(level: number): BuildingType {
  return level === MAX_HOUSES ? 'hotel' : 'house';
}

/**
 * Legality of adding one level on `space`, apart from cash when `ignoreCash`.
 * Order of checks matches what a player would want to hear first.
 */
export function checkBuild(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx, ignoreCash = false): RuleViolation | null {
  const def = spaceDef(ctx.b, space);
  if (def.kind !== 'street') return violation('notStreet', { space });
  const pr = s.props[space]!;
  if (pr.owner !== seat) return violation('notOwner', { space });
  if (!ownsFullGroup(s, ctx, seat, def.group)) return violation('incompleteSet', { space });
  if (groupHasMortgage(ctx, s, def.group)) return violation('setHasMortgage', { space });
  if (pr.level >= HOTEL_LEVEL) return violation('maxLevel', { space });
  const levels = groupLevels(ctx, s, def.group);
  const min = Math.min(...levels);
  if (pr.level > min) return violation('unevenBuild', { space, min });
  if (pr.level === MAX_HOUSES) {
    if (s.bank.hotels < 1) return violation('hotelStockEmpty');
  } else if (s.bank.houses < 1) {
    return violation('houseStockEmpty');
  }
  if (!ignoreCash && player(s, seat).cash < def.houseCost) {
    return violation('insufficientCash', { need: def.houseCost - player(s, seat).cash });
  }
  return null;
}

/** Add one level and adjust stock. Payment is handled by the caller. */
export function addLevel(s: GameState, space: SpaceIdx): number {
  const pr = s.props[space]!;
  if (pr.level === MAX_HOUSES) {
    s.bank.hotels -= 1;
    s.bank.houses += MAX_HOUSES;
  } else {
    s.bank.houses -= 1;
  }
  pr.level += 1;
  return pr.level;
}

export function checkSell(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx): RuleViolation | null {
  const def = spaceDef(ctx.b, space);
  if (def.kind !== 'street') return violation('notStreet', { space });
  const pr = s.props[space]!;
  if (pr.owner !== seat) return violation('notOwner', { space });
  if (pr.level === 0) return violation('noBuildings', { space });
  const max = Math.max(...groupLevels(ctx, s, def.group));
  if (pr.level < max) return violation('unevenSell', { space, max });
  if (pr.level === HOTEL_LEVEL && s.bank.houses < MAX_HOUSES) {
    return violation('hotelBreakNeedsHouses', { available: s.bank.houses });
  }
  return null;
}

/** Remove one level, adjust stock, and refund half the building cost. */
export function removeLevel(ctx: EngineContext, s: GameState, space: SpaceIdx, ev: GameEvent[]): void {
  const def = streetDef(ctx.b, space);
  const pr = s.props[space]!;
  if (pr.level === HOTEL_LEVEL) {
    s.bank.hotels += 1;
    s.bank.houses -= MAX_HOUSES;
  } else {
    s.bank.houses += 1;
  }
  pr.level -= 1;
  transfer(s, BANK, pr.owner, def.houseCost / 2, 'sellBuilding', ev);
  ev.push({ e: 'sell', seat: pr.owner, space, level: pr.level });
}

const housesAt = (level: number): number => (level === HOTEL_LEVEL ? 0 : level);
const hotelsAt = (level: number): number => (level === HOTEL_LEVEL ? 1 : 0);

/**
 * Selling a whole group down to target levels in one exchange with the bank.
 * This is how a hotel is broken up when the bank lacks four houses: the
 * target must be even, never above the current level on any street, and the
 * net houses handed back to the player must be available in the bank.
 */
export function checkSellGroup(ctx: EngineContext, s: GameState, seat: Seat, group: string, levels: number[]): RuleViolation | null {
  const list = ctx.b.groupStreets.get(group);
  if (!list) return violation('badParameter', { group });
  if (!Array.isArray(levels) || levels.length !== list.length) return violation('badParameter', { levels: 'length' });
  let decreased = false;
  let houseDelta = 0;
  for (let k = 0; k < list.length; k++) {
    const i = list[k] as SpaceIdx;
    const pr = s.props[i]!;
    const target = levels[k] as number;
    if (pr.owner !== seat) return violation('notOwner', { space: i });
    if (!Number.isInteger(target) || target < 0 || target > pr.level) return violation('badParameter', { space: i });
    if (target < pr.level) decreased = true;
    houseDelta += housesAt(target) - housesAt(pr.level);
  }
  if (!decreased) return violation('noBuildings', { group });
  if (Math.max(...levels) - Math.min(...levels) > 1) return violation('unevenSell', { group });
  if (houseDelta > s.bank.houses) return violation('hotelBreakNeedsHouses', { available: s.bank.houses, need: houseDelta });
  return null;
}

export function applySellGroup(ctx: EngineContext, s: GameState, group: string, levels: number[], ev: GameEvent[]): void {
  const list = ctx.b.groupStreets.get(group)!;
  let refundLevels = 0;
  let owner: Seat = BANK;
  for (let k = 0; k < list.length; k++) {
    const i = list[k] as SpaceIdx;
    const pr = s.props[i]!;
    const target = levels[k] as number;
    owner = pr.owner;
    s.bank.houses += housesAt(pr.level) - housesAt(target);
    s.bank.hotels += hotelsAt(pr.level) - hotelsAt(target);
    refundLevels += pr.level - target;
    if (target !== pr.level) {
      pr.level = target;
      ev.push({ e: 'sell', seat: owner, space: i, level: target });
    }
  }
  const def = streetDef(ctx.b, list[0] as SpaceIdx);
  transfer(s, BANK, owner, (refundLevels * def.houseCost) / 2, 'sellBuilding', ev);
}

export function checkMortgage(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx): RuleViolation | null {
  const pr = s.props[space];
  if (!pr) return violation('notProperty', { space });
  if (pr.owner !== seat) return violation('notOwner', { space });
  if (pr.mortgaged) return violation('alreadyMortgaged', { space });
  const def = spaceDef(ctx.b, space);
  if (def.kind === 'street' && groupHasBuildings(ctx, s, def.group)) return violation('buildingsInSet', { space });
  return null;
}

export function checkUnmortgage(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx): RuleViolation | null {
  const pr = s.props[space];
  if (!pr) return violation('notProperty', { space });
  if (pr.owner !== seat) return violation('notOwner', { space });
  if (!pr.mortgaged) return violation('notMortgaged', { space });
  const cost = propertyDef(ctx.b, space).unmortgage;
  const cash = player(s, seat).cash;
  if (cash < cost) return violation('insufficientCash', { need: cost - cash });
  return null;
}

/** Cash the seat could hold after selling every building and mortgaging everything. */
export function liquidationValue(ctx: EngineContext, s: GameState, seat: Seat): Money {
  let v = player(s, seat).cash;
  for (const i of ctx.b.properties) {
    const pr = s.props[i]!;
    if (pr.owner !== seat) continue;
    const def = propertyDef(ctx.b, i);
    if (def.kind === 'street') v += (pr.level * def.houseCost) / 2;
    if (!pr.mortgaged) v += def.mortgage;
  }
  return v;
}

/**
 * Net worth at list prices: cash, deeds at price (less the cost to lift a
 * mortgage), and buildings at cost. Used for statistics and capped-game
 * reporting, never for rules.
 */
export function netWorth(ctx: EngineContext, s: GameState, seat: Seat): Money {
  const p = player(s, seat);
  if (p.bankrupt) return 0;
  let v = p.cash;
  for (const i of ctx.b.properties) {
    const pr = s.props[i]!;
    if (pr.owner !== seat) continue;
    const def = propertyDef(ctx.b, i);
    v += pr.mortgaged ? def.price - def.unmortgage : def.price;
    if (def.kind === 'street') v += pr.level * def.houseCost;
  }
  return v;
}

export function buildingsOwned(ctx: EngineContext, s: GameState, seat: Seat): { houses: number; hotels: number } {
  let houses = 0;
  let hotels = 0;
  for (const i of ctx.b.streets) {
    const pr = s.props[i]!;
    if (pr.owner !== seat) continue;
    if (pr.level === HOTEL_LEVEL) hotels++;
    else houses += pr.level;
  }
  return { houses, hotels };
}

/** Streets where the seat could legally place one unit of `type`, ignoring cash and stock. */
export function placeableSpaces(ctx: EngineContext, s: GameState, seat: Seat, type: BuildingType): SpaceIdx[] {
  const out: SpaceIdx[] = [];
  for (const g of ctx.b.groupIds) {
    if (!ownsFullGroup(s, ctx, seat, g) || groupHasMortgage(ctx, s, g)) continue;
    const list = ctx.b.groupStreets.get(g)!;
    const levels = list.map((i) => s.props[i]!.level);
    const min = Math.min(...levels);
    for (const i of list) {
      const l = s.props[i]!.level;
      if (l !== min || l >= HOTEL_LEVEL) continue;
      if (type === 'hotel' ? l === MAX_HOUSES : l < MAX_HOUSES) out.push(i);
    }
  }
  return out;
}

/**
 * Units of `type` the seat could eventually place on its sets, ignoring
 * stock, limited by what it can pay for at list price right now. This is the
 * demand measure used to decide whether a shortage claim round is needed.
 */
export function affordableCapacity(ctx: EngineContext, s: GameState, seat: Seat, type: BuildingType): number {
  let units = 0;
  let cheapest = Infinity;
  for (const g of ctx.b.groupIds) {
    if (!ownsFullGroup(s, ctx, seat, g) || groupHasMortgage(ctx, s, g)) continue;
    const list = ctx.b.groupStreets.get(g)!;
    const levels = list.map((i) => s.props[i]!.level);
    let groupUnits = 0;
    if (type === 'house') {
      for (const l of levels) if (l < MAX_HOUSES) groupUnits += MAX_HOUSES - l;
    } else if (Math.min(...levels) >= MAX_HOUSES) {
      for (const l of levels) if (l === MAX_HOUSES) groupUnits += 1;
    }
    if (groupUnits > 0) {
      units += groupUnits;
      cheapest = Math.min(cheapest, (spaceDef(ctx.b, list[0] as SpaceIdx) as StreetDef).houseCost);
    }
  }
  if (units === 0) return 0;
  return Math.min(units, Math.floor(player(s, seat).cash / cheapest));
}
