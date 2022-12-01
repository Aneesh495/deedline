// Worker thread entry. Messages:
//   { type: 'model', key, file }  cache a model for later games
//   { type: 'game', id, spec }    run a game and reply { type: 'done', id, result }
// Sample buffers are transferred, not copied, back to the main thread.

import { parentPort } from 'node:worker_threads';
import type { ModelFile } from '@deedline/nn';
import { executeGame } from './run.ts';
import type { GameSpec } from './specs.ts';
import { ModelCache } from './specs.ts';

const models = new ModelCache();

type Msg = { type: 'model'; key: string; file: ModelFile } | { type: 'game'; id: number; spec: GameSpec };

parentPort!.on('message', (m: Msg) => {
  if (m.type === 'model') {
    models.put(m.key, m.file);
    parentPort!.postMessage({ type: 'modelOk', key: m.key });
    return;
  }
  try {
    const result = executeGame(m.spec, models);
    const transfer: ArrayBuffer[] = [];
    for (const b of result.samples) transfer.push(b.x.buffer as ArrayBuffer, b.mask.buffer as ArrayBuffer, b.v.buffer as ArrayBuffer);
    parentPort!.postMessage({ type: 'done', id: m.id, result }, transfer);
  } catch (e) {
    parentPort!.postMessage({ type: 'fail', id: m.id, error: (e as Error).stack ?? String(e) });
  }
});
