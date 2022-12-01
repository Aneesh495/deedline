// Server entry point. Configuration comes from the environment:
//   PORT (default 8787), HOST (default 127.0.0.1), DATA_DIR (default data),
//   STATIC_DIR (default packages/client/dist), EXPERT_MODEL (default models/expert.model.json)

import { resolve } from 'node:path';
import { DeedlineServer } from './server.ts';

const server = new DeedlineServer({
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir: resolve(process.env.DATA_DIR ?? 'data'),
  staticDir: resolve(process.env.STATIC_DIR ?? 'packages/client/dist'),
  expertModelPath: resolve(process.env.EXPERT_MODEL ?? 'models/expert.model.json'),
  maxRooms: Number(process.env.MAX_ROOMS ?? 500),
});

const r = server.restoreAll();
if (r.failed.length) console.error(`could not restore ${r.failed.length} rooms:\n  ${r.failed.join('\n  ')}`);
const port = await server.listen();
console.log(`deedline server on http://${server.opts.host}:${port} (${r.restored} rooms restored, expert model ${server.bots.expertModelId?.slice(0, 12) ?? 'not loaded'})`);

const stop = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
