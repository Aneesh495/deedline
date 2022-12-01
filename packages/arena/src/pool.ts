// Bounded worker pool. At most one game is in flight per worker, so memory
// is bounded by the worker count. A crashed worker is replaced and its game
// is reported as failed (never silently dropped or retried with a different
// seed). Results are delivered in completion order with their task index.

import { Worker } from 'node:worker_threads';
import os from 'node:os';
import type { ModelFile } from '@deedline/nn';
import type { GameResult } from './run.ts';
import type { GameSpec } from './specs.ts';

export interface TaskOutcome {
  index: number;
  spec: GameSpec;
  result?: GameResult;
  error?: string;
}

interface Slot {
  w: Worker;
  busy: boolean;
  models: Set<string>;
}

export class Pool {
  readonly size: number;
  private slots: Slot[] = [];
  private models = new Map<string, ModelFile>();

  constructor(size = Math.max(1, Math.min(7, os.cpus().length - 1))) {
    this.size = size;
    for (let i = 0; i < size; i++) this.slots.push(this.spawn());
  }

  private spawn(): Slot {
    const w = new Worker(new URL('./worker.ts', import.meta.url));
    w.unref();
    return { w, busy: false, models: new Set() };
  }

  /** Register a model; it is sent lazily to each worker before its first use. */
  setModel(key: string, file: ModelFile): void {
    this.models.set(key, file);
    for (const s of this.slots) s.models.delete(key);
  }

  private async ensureModels(slot: Slot, spec: GameSpec): Promise<void> {
    const keys = new Set<string>();
    for (const a of spec.seats) {
      if ((a.kind === 'learned' || a.kind === 'search') && a.model) keys.add(a.model.key);
    }
    for (const key of keys) {
      if (slot.models.has(key)) continue;
      const file = this.models.get(key);
      if (!file) throw new Error(`model ${key} not registered with the pool`);
      await new Promise<void>((resolve) => {
        const onMsg = (m: { type: string; key?: string }) => {
          if (m.type === 'modelOk' && m.key === key) {
            slot.w.off('message', onMsg);
            resolve();
          }
        };
        slot.w.on('message', onMsg);
        slot.w.postMessage({ type: 'model', key, file });
      });
      slot.models.add(key);
    }
  }

  private runOn(slot: Slot, index: number, spec: GameSpec): Promise<TaskOutcome> {
    return new Promise((resolve) => {
      const onMsg = (m: { type: string; id: number; result?: GameResult; error?: string }) => {
        if (m.id !== index) return;
        cleanup();
        resolve(m.type === 'done' ? { index, spec, result: m.result! } : { index, spec, error: m.error ?? 'failed' });
      };
      const onErr = (err: Error) => {
        cleanup();
        // Replace the dead worker so the pool keeps its size.
        const i = this.slots.indexOf(slot);
        if (i >= 0) this.slots[i] = this.spawn();
        resolve({ index, spec, error: `worker crashed: ${err.message}` });
      };
      const cleanup = () => {
        slot.w.off('message', onMsg);
        slot.w.off('error', onErr);
      };
      slot.w.on('message', onMsg);
      slot.w.on('error', onErr);
      slot.w.postMessage({ type: 'game', id: index, spec });
    });
  }

  /** Run all specs; onResult is called as each finishes. */
  async runAll(specs: GameSpec[], onResult: (o: TaskOutcome) => void): Promise<void> {
    let next = 0;
    const worker = async (slot0: Slot) => {
      let slot = slot0;
      while (next < specs.length) {
        const index = next++;
        const spec = specs[index]!;
        slot.busy = true;
        try {
          await this.ensureModels(slot, spec);
          const out = await this.runOn(slot, index, spec);
          onResult(out);
        } catch (e) {
          onResult({ index, spec, error: (e as Error).message });
        }
        slot.busy = false;
        const i = this.slots.indexOf(slot);
        if (i < 0) slot = this.slots.find((s) => !s.busy) ?? this.slots[0]!;
      }
    };
    await Promise.all(this.slots.map((s) => worker(s)));
  }

  async close(): Promise<void> {
    await Promise.all(this.slots.map((s) => s.w.terminate()));
    this.slots = [];
  }
}
