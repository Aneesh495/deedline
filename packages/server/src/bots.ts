// Bot construction by difficulty level. Easy bots are a deliberately weak
// heuristic, standard bots use the tuned heuristic, experimental bots use the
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
  private expert: { encoder: string; value: NetValue } | null = null;
  readonly expertModelId: string | null;

  constructor(opts: BotFactoryOptions) {
    let id: string | null = null;
    if (opts.expertModelPath && existsSync(opts.expertModelPath)) {
      try {
        const file = JSON.parse(readFileSync(opts.expertModelPath, 'utf8')) as ModelFile;
        const value = new NetValue(loadModel(file, file.id), file.id);
        this.expert = { value, encoder: String(file.meta.encoder ?? '') };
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
        const model = this.compatibleModel(ctx);
        if (model) return new LearnedAgent(`expert:${name}`, model, { cashCounters: true, headsUpOnly: true });
        return new SearchAgent(`expert-search:${name}`, { rollouts: 16, horizonTurns: 10, cashCounters: true });
      }
    }
  }

  private compatibleModel(ctx: EngineContext): NetValue | null {
    if (!this.expert) return null;
    const { value, encoder } = this.expert;
    try {
      NetValue.check(econ(ctx), value.net, encoder);
      return value;
    } catch {
      // Keep a room playable if an explicit model cannot encode its board.
      return null;
    }
  }
}
