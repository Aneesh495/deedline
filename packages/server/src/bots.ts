// Bot construction by difficulty level. Easy bots are a deliberately weak
// heuristic, standard bots use the tuned heuristic, expert bots use the
// trained value network shipped in models/ when it loads and verifies, and
// fall back to determinized search otherwise. Every bot sees only its seat's
// projection, through the same engine calls a human client uses.

import { existsSync, readFileSync } from 'node:fs';
import type { Agent } from '@deedline/agents';
import { DEFAULT_HEURISTIC, HeuristicAgent, LearnedAgent, NetValue, SearchAgent, TUNED_HEURISTIC, econ, mergeParams } from '@deedline/agents';
import type { EngineContext } from '@deedline/engine';
import type { ModelFile } from '@deedline/nn';
import { loadModel } from '@deedline/nn';
import type { BotLevel } from '@deedline/protocol';

export interface BotFactoryOptions {
  expertModelPath: string | null;
}

const STANDARD = mergeParams(TUNED_HEURISTIC, { cashCounters: true });
const EASY = mergeParams(DEFAULT_HEURISTIC, { trade: false, reserveMult: 1.8, buildRoi: 0.006, bidFactor: 0.6, alwaysBuyAbove: 700 });

export class BotFactory {
  private expert: { file: ModelFile; value: NetValue | null } | null = null;
  readonly expertModelId: string | null;

  constructor(opts: BotFactoryOptions) {
    let id: string | null = null;
    if (opts.expertModelPath && existsSync(opts.expertModelPath)) {
      try {
        const file = JSON.parse(readFileSync(opts.expertModelPath, 'utf8')) as ModelFile;
        loadModel(file, file.id);
        this.expert = { file, value: null };
        id = file.id;
      } catch {
        this.expert = null;
      }
    }
    this.expertModelId = id;
  }

  make(level: BotLevel, ctx: EngineContext, name: string): Agent {
    switch (level) {
      case 'easy':
        return new HeuristicAgent(`easy:${name}`, EASY);
      case 'standard':
        return new HeuristicAgent(`standard:${name}`, STANDARD);
      case 'expert': {
        if (this.expert) {
          if (!this.expert.value) {
            const net = loadModel(this.expert.file, this.expert.file.id);
            NetValue.check(econ(ctx), net, String(this.expert.file.meta.encoder ?? ''));
            this.expert.value = new NetValue(net, this.expert.file.id);
          }
          return new LearnedAgent(`expert:${name}`, this.expert.value, { cashCounters: true });
        }
        return new SearchAgent(`expert-search:${name}`, { rollouts: 16, horizonTurns: 10, cashCounters: true });
      }
    }
  }
}
