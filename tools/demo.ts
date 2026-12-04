// Bounded demonstration: plays one complete four-seat game headless (a
// trained learned bot, the tuned heuristic, the untuned heuristic and a
// random player), prints a readable log of the key moments, then rebuilds
// the game from its seed and command list and checks that the replay
// matches exactly and the independent ledger audit agrees.

import { readFileSync } from 'node:fs';
import { DEFAULT_HEURISTIC, HeuristicAgent, LearnedAgent, NetValue, RandomAgent, TUNED_HEURISTIC, econ, runGame } from '../packages/agents/src/index.ts';
import type { GameEvent } from '../packages/engine/src/index.ts';
import { BANK, CLASSIC_2025, HARBOR, apply, checkInvariants, makeContext, newGame, stateHash } from '../packages/engine/src/index.ts';
import type { ModelFile } from '../packages/nn/src/index.ts';
import { loadModel } from '../packages/nn/src/index.ts';
import { LedgerAuditor } from '../packages/oracle/src/index.ts';

const ctx = makeContext(HARBOR, CLASSIC_2025);
const file = JSON.parse(readFileSync('models/L-A.model.json', 'utf8')) as ModelFile;
const net = loadModel(file, file.id);
NetValue.check(econ(ctx), net, String(file.meta.encoder));
const seed = process.argv[2] ?? 'demo-1';
const agents = [new LearnedAgent('learned', new NetValue(net, file.id)), new HeuristicAgent('tuned', TUNED_HEURISTIC), new HeuristicAgent('default', DEFAULT_HEURISTIC), new RandomAgent('random')];
const name = (s: number) => (s === BANK ? 'bank' : agents[s]!.id);
const sp = (i: number) => ctx.b.config.spaces[i]!.name;
const lines: string[] = [];
const note = (turn: number, text: string) => lines.length < 60 && lines.push(`turn ${String(turn).padStart(3)}  ${text}`);
const rec = runGame(ctx, agents, {
  gameId: 'demo',
  seed,
  turnCap: 1200,
  record: true,
  onEvents: (ev: GameEvent[], s) => {
    for (const e of ev) {
      if (e.e === 'buy') note(s.turn, `${name(e.seat)} buys ${sp(e.space)} for ${e.price}`);
      else if (e.e === 'auctionEnd' && e.item.kind === 'deed' && e.winner !== BANK) note(s.turn, `${name(e.winner)} wins ${sp(e.item.space)} at auction for ${e.amount}`);
      else if (e.e === 'trade') note(s.turn, `${name(e.from)} and ${name(e.to)} trade: ${e.give.spaces.map(sp).join(', ') || 'no deeds'}${e.give.cash ? ` + ${e.give.cash}` : ''} for ${e.take.spaces.map(sp).join(', ') || 'no deeds'}${e.take.cash ? ` + ${e.take.cash}` : ''}`);
      else if (e.e === 'shortage') note(s.turn, `house shortage: ${e.available} left in the bank`);
      else if (e.e === 'bankrupt') note(s.turn, `${name(e.seat)} goes bankrupt to ${name(e.creditor)}`);
      else if (e.e === 'gameOver') note(s.turn, `${name(e.winner)} wins`);
    }
  },
});
console.log(`Deedline demo game, seed "${seed}", board ${HARBOR.name}, rules ${CLASSIC_2025.label}\n`);
console.log(lines.join('\n'));
console.log(`\n${rec.status === 'finished' ? `winner: ${name(rec.winner!)}` : 'turn limit reached, no winner'} after ${rec.turns} turns and ${rec.commands} commands`);
console.log(`trades ${rec.counts.trade}, auctions ${rec.counts.auctionStart}, buildings placed ${rec.counts.build}, fallbacks ${rec.fallbacks}`);

// Rebuild from seed and commands, audit independently.
const s = newGame(ctx, { seats: agents.map((a, i) => ({ name: `${a.id}#${i}` })), seed, options: { turnCap: 1200 } });
const audit = new LedgerAuditor(HARBOR, CLASSIC_2025, agents.length);
for (const x of rec.actions!) audit.step(apply(ctx, s, x.seat, x.a));
const same = stateHash(s) === rec.finalHash;
const ledger = audit.compare(s);
const inv = checkInvariants(ctx, s);
console.log(`replay from seed: ${same ? 'identical final state' : 'MISMATCH'}; ledger audit: ${ledger.length ? ledger.join('; ') : `agrees (${audit.rentChecks} rent charges recomputed)`}; invariants: ${inv.length ? inv.join('; ') : 'hold'}`);
console.log('\nTo play in a browser: make room, then open http://127.0.0.1:8787');
process.exit(same && !ledger.length && !inv.length ? 0 : 1);
