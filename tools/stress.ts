// Long-session and chaos test against a live room server process.
//
// Starts the real server as a child process, opens rooms filled with
// scripted remote players and bots, drops connections at random, sends
// duplicate and stale commands, kills and restarts the server process in
// the middle of the session, and keeps going until the time budget is used
// and every room has finished. Server memory and event-loop delay are
// sampled from /api/health. Results go to a JSON file for the verifier.
//
//   node tools/stress.ts --minutes 12 --rooms 8 --out evidence/RUN/stress/stress.json

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CLASSIC_2025, HARBOR, checkInvariants, makeContext, replayJournal, verifyCommitment } from '@deedline/engine';
import type { JournalEntry, JournalHeader } from '@deedline/engine';
import { SimClient } from '../packages/server/src/simclient.ts';

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const minutes = Number(opt('minutes', '2'));
const roomCount = Number(opt('rooms', '4'));
const out = resolve(opt('out', 'runs/stress.json'));
const port = Number(opt('port', '8899'));
const dataDir = mkdtempSync(join(tmpdir(), 'dl-stress-'));
const base = `http://127.0.0.1:${port}`;
const ws = `ws://127.0.0.1:${port}`;

let server: ChildProcess | null = null;
let serverLog = '';

function startServer(): Promise<void> {
  return new Promise((res, rej) => {
    server = spawn(process.execPath, ['packages/server/src/main.ts'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, STATIC_DIR: '/nonexistent', EXPERT_MODEL: resolve('models/L-A.model.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
    const t = setTimeout(() => rej(new Error('server did not start')), 20_000);
    server.stdout!.on('data', (d: Buffer) => {
      serverLog += d.toString();
      if (serverLog.includes('deedline server on')) {
        clearTimeout(t);
        res();
      }
    });
    server.stderr!.on('data', (d: Buffer) => (serverLog += d.toString()));
  });
}

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
}

interface RoomRun {
  id: string;
  invite: string;
  clients: SimClient[];
  tokens: string[];
  seeds: string[];
}

const t0 = Date.now();
const samples: { t: number; rssMb: number; rooms: number; connections: number; lagMs: number }[] = [];
let restarts = 0;
let restoredRooms = 0;
let errors = 0;

await startServer();
const rooms: RoomRun[] = [];
for (let r = 0; r < roomCount; r++) {
  const humans = 1 + (r % 3);
  const bots = (['standard', 'easy', 'expert', 'standard'] as const).slice(0, Math.max(1, 4 - humans - (r % 2)));
  const made = await post('/api/rooms', { name: `stress-${r}`, privacy: 'invite', playerName: `H${r}a`, bots, settings: { botDelayMs: 5, turnSeconds: 20, turnCap: 1200, takeoverOnDisconnect: true } });
  const run: RoomRun = { id: made.roomId as string, invite: made.invite as string, clients: [], tokens: [made.token as string], seeds: [`s${r}-0`] };
  for (let h = 1; h < humans; h++) {
    const j = await post(`/api/rooms/${run.id}/join`, { name: `H${r}${'bc'[h - 1]}`, invite: run.invite });
    run.tokens.push(j.token as string);
    run.seeds.push(`s${r}-${h}`);
  }
  rooms.push(run);
}

const retired: SimClient[] = [];
function connectAll(): void {
  for (const room of rooms) {
    for (const c of room.clients) {
      c.stop();
      retired.push(c);
    }
    room.clients = room.tokens.map((token, i) => {
      const c = new SimClient({ url: ws, room: room.id, token, seed: `${room.seeds[i]}-${restarts}`, dropRate: 0.004, thinkMs: 10 });
      c.start();
      return c;
    });
  }
}
connectAll();
await new Promise((r) => setTimeout(r, 500));
// Hosts start their rooms through the lobby protocol.
for (const room of rooms) {
  const sock = new WebSocket(`${ws}/ws?room=${room.id}`);
  await new Promise((r) => sock.addEventListener('open', r));
  sock.send(JSON.stringify({ t: 'hello', token: room.tokens[0] }));
  await new Promise((r) => setTimeout(r, 100));
  sock.send(JSON.stringify({ t: 'lobby', op: 'start' }));
  await new Promise((r) => setTimeout(r, 100));
  sock.close();
}

const restartAt = t0 + (minutes * 60_000) / 2;
let restarted = false;
const deadline = t0 + minutes * 60_000;
const hardStop = deadline + 20 * 60_000;
const finished = new Set<string>();
const sampler = setInterval(async () => {
  const s0 = performance.now();
  try {
    const h = (await (await fetch(`${base}/api/health`)).json()) as { rooms: number; connections: number; memoryMb: number };
    samples.push({ t: Math.round((Date.now() - t0) / 1000), rssMb: h.memoryMb, rooms: h.rooms, connections: h.connections, lagMs: Math.round(performance.now() - s0) });
  } catch {
    // Expected while the server is restarting.
  }
}, 5000);

/** Rooms whose replays are available are finished. When a room finishes before the deadline, open a new one to keep load steady. */
let extra = 0;
while (Date.now() < hardStop) {
  await new Promise((r) => setTimeout(r, 2000));
  if (!restarted && Date.now() > restartAt) {
    restarted = true;
    server!.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 500));
    await startServer();
    restarts++;
    const m = serverLog.match(/\((\d+) rooms restored/g);
    restoredRooms = m ? Number(m[m.length - 1]!.match(/\d+/)![0]) : 0;
    connectAll();
  }
  for (const room of rooms) {
    if (finished.has(room.id)) continue;
    const r = await fetch(`${base}/api/replays/${room.id}`).catch(() => null);
    if (r && r.status === 200) finished.add(room.id);
  }
  if (Date.now() < deadline && finished.size >= rooms.length - 1 && extra < 40) {
    // Keep the session busy until the time budget is used.
    const made = await post('/api/rooms', { name: `stress-x${extra}`, privacy: 'invite', playerName: `X${extra}`, bots: ['standard', 'easy'], settings: { botDelayMs: 5, turnSeconds: 20, turnCap: 1200 } });
    const run: RoomRun = { id: made.roomId as string, invite: made.invite as string, clients: [], tokens: [made.token as string], seeds: [`x${extra}`] };
    rooms.push(run);
    run.clients = [new SimClient({ url: ws, room: run.id, token: run.tokens[0]!, seed: `x${extra}`, dropRate: 0.004, thinkMs: 10 })];
    run.clients[0]!.start();
    await new Promise((r) => setTimeout(r, 300));
    const sock = new WebSocket(`${ws}/ws?room=${run.id}`);
    await new Promise((r) => sock.addEventListener('open', r));
    sock.send(JSON.stringify({ t: 'hello', token: run.tokens[0] }));
    await new Promise((r) => setTimeout(r, 100));
    sock.send(JSON.stringify({ t: 'lobby', op: 'start' }));
    sock.close();
    extra++;
  }
  if (Date.now() >= deadline && finished.size === rooms.length) break;
}
clearInterval(sampler);

// Verify every finished room: commitment, exact replay, invariants.
const ctx = makeContext(HARBOR, CLASSIC_2025);
let invariantFailures = 0;
let replayFailures = 0;
let commands = 0;
const perRoom: { id: string; commands: number; winner: number | null; status: string }[] = [];
for (const room of rooms) {
  const r = await fetch(`${base}/api/replays/${room.id}`).catch(() => null);
  if (!r || r.status !== 200) continue;
  const rep = (await r.json()) as { header: JournalHeader; entries: JournalEntry[]; reveal: { seed: string; salt: string } };
  try {
    if (!verifyCommitment(rep.header, rep.reveal.seed, rep.reveal.salt)) throw new Error('commitment');
    const s = replayJournal(HARBOR, CLASSIC_2025, rep.header, rep.reveal.seed, rep.entries);
    if (checkInvariants(ctx, s).length) invariantFailures++;
    commands += rep.entries.length;
    perRoom.push({ id: room.id, commands: rep.entries.length, winner: s.winner, status: s.status });
  } catch {
    replayFailures++;
  }
}
let leaks = 0;
let reconnects = 0;
const rejects: Record<string, number> = {};
for (const c of [...retired, ...rooms.flatMap((r) => r.clients)]) {
  leaks += c.leaks.length;
  reconnects += c.reconnects;
  for (const [k, v] of Object.entries(c.rejects)) rejects[k] = (rejects[k] ?? 0) + v;
  c.stop();
}
// Connections dropped by the server restart count as reconnects for the clients that replaced them.
reconnects += retired.length;
errors += (serverLog.match(/error:/gi) ?? []).length + replayFailures;
server!.kill('SIGTERM');
const result = {
  schema: 'deedline.stress/1',
  minutes: Math.round(((Date.now() - t0) / 60_000) * 10) / 10,
  rooms: rooms.length,
  finished: finished.size,
  commands,
  reconnects,
  restarts,
  restoredRooms,
  invariantFailures,
  replayFailures,
  leaks,
  errors,
  rejects,
  peakRssMb: Math.max(0, ...samples.map((s) => s.rssMb)),
  maxHealthLatencyMs: Math.max(0, ...samples.map((s) => s.lagMs)),
  samples,
  perRoom,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(`stress: ${result.rooms} rooms, ${result.finished} finished, ${commands} commands, ${reconnects} reconnects, ${restarts} restart(s) restoring ${restoredRooms} rooms, ${leaks} leaks, ${invariantFailures} invariant failures, peak ${result.peakRssMb} MB`);
process.exit(invariantFailures || leaks || replayFailures || finished.size < rooms.length ? 1 : 0);
