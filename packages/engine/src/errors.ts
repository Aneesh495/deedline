// Rule violations are reported with a stable code and parameters so the
// client can explain a disabled control in the player's language, and the
// server can reject a command without leaking state the seat cannot see.

export type RuleCode =
  | 'gameOver'
  | 'notYourDecision'
  | 'wrongPhase'
  | 'bankruptSeat'
  | 'unknownAction'
  | 'badParameter'
  | 'insufficientCash'
  | 'notOwner'
  | 'notProperty'
  | 'notStreet'
  | 'incompleteSet'
  | 'setHasMortgage'
  | 'unevenBuild'
  | 'unevenSell'
  | 'maxLevel'
  | 'noBuildings'
  | 'houseStockEmpty'
  | 'hotelStockEmpty'
  | 'hotelBreakNeedsHouses'
  | 'alreadyMortgaged'
  | 'notMortgaged'
  | 'buildingsInSet'
  | 'notInJail'
  | 'noJailCard'
  | 'jailAttemptsUsed'
  | 'mustRoll'
  | 'alreadyRolled'
  | 'bidTooLow'
  | 'bidAboveCash'
  | 'notBidder'
  | 'alreadyLeading'
  | 'alreadyPassed'
  | 'debtNotCovered'
  | 'canStillPay'
  | 'canStillRaise'
  | 'offerUnknown'
  | 'offerNotYours'
  | 'offerStale'
  | 'offerLimit'
  | 'offerEmpty'
  | 'offerSelf'
  | 'offerAssetNotHeld'
  | 'offerDuringDebt'
  | 'managementLimit'
  | 'proposalLimit'
  | 'declareRange'
  | 'placeIllegal'
  | 'feeUnknown';

export interface RuleViolation {
  code: RuleCode;
  /** Values the explanation may mention, such as a shortfall or a space index. */
  params?: Record<string, number | string>;
}

export class RuleError extends Error {
  readonly code: RuleCode;
  readonly params: Record<string, number | string>;
  constructor(v: RuleViolation) {
    super(`${v.code}${v.params ? ' ' + JSON.stringify(v.params) : ''}`);
    this.name = 'RuleError';
    this.code = v.code;
    this.params = v.params ?? {};
  }
}

export function violation(code: RuleCode, params?: Record<string, number | string>): RuleViolation {
  return params ? { code, params } : { code };
}

/** Raised when an internal invariant is broken. Always a bug, never a user error. */
export class InvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvariantError';
  }
}
