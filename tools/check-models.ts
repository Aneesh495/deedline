// Checks every committed model artifact: it loads, its content id matches
// the id it declares and the id the evaluation plan pins, the encoder
// version matches the runtime, and the training record names the same id.

import { existsSync, readFileSync } from 'node:fs';
import { CLASSIC_2025, HARBOR, makeContext } from '../packages/engine/src/index.ts';
import { ENCODER_VERSION, NetValue, econ } from '../packages/agents/src/index.ts';
import type { ModelFile } from '../packages/nn/src/index.ts';
import { loadModel, modelId } from '../packages/nn/src/index.ts';

const plan = JSON.parse(readFileSync('plans/eval-v1.json', 'utf8')) as { models: Record<string, { path: string; id: string }> };
const e = econ(makeContext(HARBOR, CLASSIC_2025));
let bad = 0;
for (const [key, m] of Object.entries(plan.models)) {
  const problems: string[] = [];
  const file = JSON.parse(readFileSync(m.path, 'utf8')) as ModelFile;
  const net = loadModel(file);
  const id = modelId(net);
  if (id !== file.id) problems.push('declared id differs from content');
  if (id !== m.id) problems.push('plan pins a different id');
  if (file.meta.encoder !== ENCODER_VERSION) problems.push(`encoder ${file.meta.encoder} != runtime ${ENCODER_VERSION}`);
  try {
    NetValue.check(e, net, String(file.meta.encoder));
  } catch (err) {
    problems.push((err as Error).message);
  }
  const man = `models/training/${key}/manifest.json`;
  if (!existsSync(man)) problems.push('no training manifest');
  else if ((JSON.parse(readFileSync(man, 'utf8')) as { modelId: string }).modelId !== id) problems.push('training manifest names a different model');
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${key} ${id.slice(0, 16)} ${net.paramCount()} parameters${problems.length ? ': ' + problems.join('; ') : ''}`);
  if (problems.length) bad++;
}
process.exit(bad ? 1 : 0);
