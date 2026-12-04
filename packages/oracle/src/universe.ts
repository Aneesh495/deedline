// A broad universe of candidate commands for differential legality testing.
// It deliberately includes many illegal commands (wrong spaces, boundary bid
// amounts, out-of-range counts, malformed offers) so both implementations
// are compared on rejections as well as acceptances.

import type { Action, GameState, Seat } from '@deedline/engine';

export function commandUniverse(s: GameState, seat: Seat, spaces: number): Action[] {
  const out: Action[] = [
    { t: 'rollOrder' },
    { t: 'roll' },
    { t: 'payJailFine' },
    { t: 'useJailCard' },
    { t: 'buy' },
    { t: 'decline' },
    { t: 'pass' },
    { t: 'payDebt' },
    { t: 'bankrupt' },
    { t: 'endTurn' },
    { t: 'resign' },
  ];
  const top = s.stack[s.stack.length - 1];
  const me = s.players[seat];
  const cash = me?.cash ?? 0;
  const high = top?.k === 'auction' ? top.high : 0;
  for (const amt of new Set([0, 1, 9, 10, 11, high, high + 1, high + 2, cash, cash + 1, 10.5])) out.push({ t: 'bid', amount: amt });
  for (let i = -1; i <= spaces; i++) {
    out.push({ t: 'build', space: i }, { t: 'sell', space: i }, { t: 'mortgage', space: i }, { t: 'unmortgage', space: i }, { t: 'place', space: i });
    out.push({ t: 'feeChoice', space: i, unmortgage: false }, { t: 'feeChoice', space: i, unmortgage: true });
  }
  for (let c = -1; c <= 14; c++) out.push({ t: 'declare', count: c });
  for (const o of s.offers) {
    out.push({ t: 'respond', offer: o.id, accept: true }, { t: 'respond', offer: o.id, accept: false }, { t: 'cancelOffer', offer: o.id });
  }
  out.push({ t: 'respond', offer: 9999, accept: true }, { t: 'cancelOffer', offer: 9999 });
  return out;
}
