// Rule profiles. A profile is a versioned, immutable description of one
// edition's mechanics. The default is the pinned classic edition; every other
// profile is a labeled variant that must be chosen explicitly and is never
// substituted for the classic profile in tests or evaluation.
//
// Section references (§) point at the headings of the pinned instructions,
// listed in docs/rules/FEATURE_MATRIX.md.

import type { Money } from './types.ts';

export interface RuleProfile {
  schema: 'deedline.rules/1';
  id: string;
  version: string;
  label: string;
  /** 'classic' for the pinned edition, 'variant' for anything else. */
  standing: 'classic' | 'variant';
  edition: string;
  players: { min: number; max: number };
  startingCash: Money;
  salary: Money;
  stock: { houses: number; hotels: number };
  dice: { count: 2; sides: number };
  /** Rolling this many doubles in a row sends the player to jail. */
  doublesLimit: number;
  jail: {
    fine: Money;
    /** Failed doubles attempts allowed before the fine becomes mandatory. */
    maxAttempts: number;
  };
  auction: {
    openingBid: Money;
    increment: Money;
    /** A bid may not exceed the bidder's cash on hand at the time of bidding. */
    bidsLimitedToCash: boolean;
  };
  shortage: {
    /** When demand for the last buildings exceeds stock, units are auctioned. */
    auction: boolean;
    openingBid: Money;
    increment: Money;
  };
  mortgage: {
    /**
     * Fee rate charged to a new owner who receives a mortgaged property and
     * keeps it mortgaged. Zero in the pinned edition.
     */
    transferFeeRate: number;
  };
  rent: {
    /** Unimproved street rent multiplier when the owner holds the full set. */
    fullSetMultiplier: number;
    /** Transit rent multiplier from the nearest-transit card. */
    transitCardMultiplier: number;
    /** Utility dice multiplier from the nearest-utility card. */
    utilityCardMultiplier: number;
  };
  /** House rule: cash collected on the rest space. Always false in classic. */
  restSpacePayout: boolean;
}

/**
 * Classic edition, item G0009, 2025 print. Values below were read from the
 * pinned instructions except where noted in the feature matrix.
 */
export const CLASSIC_2025: RuleProfile = Object.freeze({
  schema: 'deedline.rules/1',
  id: 'classic-2025',
  version: '1.0.0',
  label: 'Classic (2025 instructions)',
  standing: 'classic',
  edition: 'G0009-2025',
  players: { min: 2, max: 6 },
  startingCash: 1500,
  salary: 200,
  stock: { houses: 32, hotels: 12 },
  dice: { count: 2, sides: 6 },
  doublesLimit: 3,
  jail: { fine: 50, maxAttempts: 3 },
  auction: { openingBid: 10, increment: 1, bidsLimitedToCash: true },
  shortage: { auction: true, openingBid: 10, increment: 1 },
  mortgage: { transferFeeRate: 0 },
  rent: { fullSetMultiplier: 2, transitCardMultiplier: 2, utilityCardMultiplier: 10 },
  restSpacePayout: false,
}) as RuleProfile;

/**
 * Labeled variant: earlier printings charged 10 percent of the mortgage value
 * when a mortgaged property changed hands and the new owner did not lift the
 * mortgage at once. Everything else matches the classic profile.
 */
export const VARIANT_TRANSFER_FEE: RuleProfile = Object.freeze({
  ...CLASSIC_2025,
  id: 'variant-transfer-fee',
  version: '1.0.0',
  label: 'Variant: 10% fee on receiving a mortgaged property',
  standing: 'variant',
  edition: 'earlier-printings',
  mortgage: { transferFeeRate: 0.1 },
}) as RuleProfile;

export const RULE_PROFILES: readonly RuleProfile[] = [CLASSIC_2025, VARIANT_TRANSFER_FEE];

export function ruleProfile(id: string): RuleProfile {
  const p = RULE_PROFILES.find((r) => r.id === id);
  if (!p) throw new RangeError(`unknown rule profile ${id}`);
  return p;
}

/** Fee owed when a mortgaged property with the given mortgage value is received. */
export function transferFee(rules: RuleProfile, mortgage: Money): Money {
  return Math.ceil(mortgage * rules.mortgage.transferFeeRate);
}
