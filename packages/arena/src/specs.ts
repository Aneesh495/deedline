// Serializable descriptions of agents and games, so work can be shipped to
// worker threads and recorded exactly in evidence files.

import type { HeuristicParams, LearnedParams, SearchParams } from '@deedline/agents';
import {
  DEFAULT_HEURISTIC,
  HeuristicAgent,
  LearnedAgent,
  NetValue,
  RandomAgent,
  SearchAgent,
  TUNED_HEURISTIC,
  econ,
  mergeParams,
} from '@deedline/agents';
import type { Agent } from '@deedline/agents';
import type { EngineContext } from '@deedline/engine';
import { builtinBoard, makeContext, ruleProfile } from '@deedline/engine';
import type { ModelFile } from '@deedline/nn';
import { loadModel } from '@deedline/nn';

export type { HeuristicPatch } from '@deedline/agents';
import type { HeuristicPatch } from '@deedline/agents';

export interface ModelRef {
  /** Content id (SHA-256) of the model; loading fails if the file differs. */
  id: string;
  /** Key in the worker model cache (models are sent once per worker). */
  key: string;
}

export type AgentSpec =
  | { kind: 'random'; id: string }
  | { kind: 'heuristic'; id: string; params?: HeuristicPatch; base?: 'tuned' | 'default' }
  | { kind: 'search'; id: string; params?: Partial<SearchParams>; model?: ModelRef }
  | { kind: 'learned'; id: string; model: ModelRef; params?: Partial<LearnedParams> };

export interface CollectSpec {
  /** 'selfplay': samples recorded by learned agents. 'bootstrap': observations at turn starts for every seat. */
  mode: 'selfplay' | 'bootstrap';
  /** Keep each candidate sample with this probability. */
  keep: number;
}

export interface GameSpec {
  gameId: string;
  seed: string;
  board: string;
  rules: string;
  turnCap: number | null;
  seats: AgentSpec[];
  record?: boolean;
  audit?: boolean;
  hashEvery?: number;
  collect?: CollectSpec;
  /** Optional starting-cash handicap per seat for rich/poor experiments (variant, never classic). */
  cashDelta?: number[];
}

export function contextFor(board: string, rules: string): EngineContext {
  return makeContext(builtinBoard(board), ruleProfile(rules));
}

export class ModelCache {
  private files = new Map<string, ModelFile>();
  private values = new Map<string, NetValue>();
  put(key: string, file: ModelFile): void {
    this.files.set(key, file);
    this.values.delete(key);
  }
  has(key: string): boolean {
    return this.files.has(key);
  }
  value(ctx: EngineContext, ref: ModelRef): NetValue {
    let v = this.values.get(ref.key);
    if (!v) {
      const f = this.files.get(ref.key);
      if (!f) throw new Error(`model ${ref.key} not loaded in this worker`);
      const net = loadModel(f, ref.id);
      NetValue.check(econ(ctx), net, String(f.meta.encoder ?? ''));
      v = new NetValue(net, ref.id);
      this.values.set(ref.key, v);
    }
    return v;
  }
}

export function buildAgent(spec: AgentSpec, ctx: EngineContext, models: ModelCache): Agent {
  switch (spec.kind) {
    case 'random':
      return new RandomAgent(spec.id);
    case 'heuristic': {
      // The tuned parameters are the baseline; base 'default' selects the
      // untuned hand-set values for the tuning ablation. Patches apply on top.
      const base = spec.base === 'default' ? DEFAULT_HEURISTIC : TUNED_HEURISTIC;
      return new HeuristicAgent(spec.id, spec.params ? mergeParams(base, spec.params) : base);
    }
    case 'search':
      return new SearchAgent(spec.id, spec.params ?? {}, spec.model ? models.value(ctx, spec.model) : null);
    case 'learned':
      return new LearnedAgent(spec.id, models.value(ctx, spec.model), spec.params ?? {});
  }
}
