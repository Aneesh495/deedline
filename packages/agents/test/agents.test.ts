import { describe, expect, it } from 'vitest';
import { CLASSIC_2025, HARBOR, MERIDIAN, Rng, apply, makeContext, newGame, observe, canonicalJson, cloneState } from '@deedline/engine';
import { HeuristicAgent, RandomAgent, determinize, landingModel, runGame } from '../src/index.ts';

const ctx = makeContext(HARBOR, CLASSIC_2025);

describe('landing model', () => {
  it('is a proper distribution: landing rates sum to the expected moves per turn', () => {
    const m = landingModel(ctx.b, 'stay');
    const total = m.perTurn.reduce((a, b) => a + b, 0);
    // A turn has slightly more than one roll on average; card moves add landings.
    expect(total).toBeGreaterThan(1.0);
    expect(total).toBeLessThan(1.5);
    for (const x of m.perTurn) expect(x).toBeGreaterThanOrEqual(0);
    expect(m.perTurn[30]).toBeGreaterThan(0.01);
  });

  it('agrees with long engine simulation of a non-buying player (independent Monte Carlo)', () => {
    // A single random walk through the real engine, counting landings.
    const m = landingModel(ctx.b, 'stay');
    const counts = new Float64Array(40);
    let turns = 0;
    const rec = runGame(ctx, [new RandomAgent('w0'), new RandomAgent('w1')], {
      gameId: 'mc', seed: 'mc', turnCap: 4000, record: false, onEvents: (ev, s) => {
        for (const e of ev) {
          if (e.e === 'turn') turns++;
          if (e.e === 'move' && e.via !== 'jail') counts[e.to]! += 1;
          void s;
        }
      }
    });
    expect(rec.turns).toBeGreaterThan(100);
    // Compare relative frequencies of the busiest and an average street.
    const total = counts.reduce((a, b) => a + b, 0);
    const mt = m.perTurn.reduce((a, b) => a + b, 0);
    for (const i of [0, 5, 15, 19, 24, 39]) {
      const sim = counts[i]! / total;
      const ana = m.perTurn[i]! / mt;
      expect(Math.abs(sim - ana)).toBeLessThan(0.012);
    }
  });
});

describe('determinization', () => {
  it('produces a valid full state that projects back to the same observation', () => {
    const rng = new Rng('det');
    const rec = runGame(ctx, [new HeuristicAgent('h0'), new HeuristicAgent('h1'), new HeuristicAgent('h2')], { gameId: 'd', seed: 'det-game', turnCap: 80, record: true });
    expect(rec.commands).toBeGreaterThan(50);
    // Rebuild the end state via replay of recorded commands, then determinize.
    const s = newGame(ctx, { seats: rec.seats.map((x) => ({ name: `${x.agent}#${x.seat}` })), seed: rec.seed, options: { turnCap: 80 } });
    for (const x of rec.actions!) apply(ctx, s, x.seat, x.a);
    for (const viewer of [0, 1, 2]) {
      const obs = observe(s, viewer);
      const d = determinize(ctx.b, obs, rng);
      const back = observe(d, viewer);
      expect(canonicalJson({ ...back, stack: [] })).toBe(canonicalJson({ ...obs, stack: [] }));
      expect(d.decks.fortune.queue.slice(d.decks.fortune.unseen)).toEqual(s.decks.fortune.queue.slice(s.decks.fortune.unseen));
    }
    void cloneState;
  });
});

describe('harness and baselines', () => {
  it('runs complete games with mixed agents without fallbacks from the heuristic', () => {
    for (let g = 0; g < 6; g++) {
      const agents = [new HeuristicAgent('h'), new RandomAgent('r'), new HeuristicAgent('h2'), new RandomAgent('r2')].slice(0, 2 + (g % 3));
      const rec = runGame(ctx, agents, { gameId: `g${g}`, seed: `mix-${g}`, turnCap: 1000, audit: true });
      expect(rec.error).toBeUndefined();
      expect(['finished', 'capped']).toContain(rec.status);
    }
  });

  it('the heuristic beats random play clearly over a batch of heads-up games', () => {
    let wins = 0;
    let decided = 0;
    for (let g = 0; g < 30; g++) {
      const hFirst = g % 2 === 0;
      const agents = hFirst ? [new HeuristicAgent('h'), new RandomAgent('r')] : [new RandomAgent('r'), new HeuristicAgent('h')];
      const rec = runGame(ctx, agents, { gameId: `hr${g}`, seed: `hr-${g}`, turnCap: 1500 });
      if (rec.status === 'finished') {
        decided++;
        if (rec.winner === (hFirst ? 0 : 1)) wins++;
      }
    }
    expect(decided).toBeGreaterThan(20);
    expect(wins / decided).toBeGreaterThan(0.8);
  });

  it('plays on the alternative board', () => {
    const c2 = makeContext(MERIDIAN, CLASSIC_2025);
    const rec = runGame(c2, [new HeuristicAgent('a'), new HeuristicAgent('b'), new HeuristicAgent('c')], { gameId: 'm', seed: 'mer', turnCap: 800, audit: true });
    expect(rec.error).toBeUndefined();
  });
});
