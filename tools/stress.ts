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
import { once } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CLASSIC_2025, HARBOR, checkInvariants, makeContext, replayJournal, verifyCommitment } from '@deedline/engine';
import type { JournalEntry, JournalHeader } from '@deedline/engine';
import type { RoomView, ServerMessage } from '@deedline/protocol';
import { SimClient } from '../packages/server/src/simclient.ts';

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const minutes = Number(opt('minutes', '2'));
const roomCount = Number(opt('rooms', '4'));
const drainSeconds = Number(opt('drain-seconds', '1200'));
if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isInteger(roomCount) || roomCount < 1 || roomCount > 48 || !Number.isFinite(drainSeconds) || drainSeconds <= 0) {
  throw new Error('stress needs positive minutes, 1–48 rooms, and a positive drain limit');
}
const out = resolve(opt('out', 'runs/stress.json'));
const port = Number(opt('port', '8899'));
const dataDir = mkdtempSync(join(tmpdir(), 'dl-stress-'));
const base = `http://127.0.0.1:${port}`;
const ws = `ws://127.0.0.1:${port}`;

let server: ChildProcess | null = null;
let serverLog = '';
process.on('exit', () => server?.kill('SIGKILL'));

function startServer(): Promise<void> {
  return new Promise((resolveStart, rejectStart) => {
    const child = spawn(process.execPath, ['packages/server/src/main.ts'], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, STATIC_DIR: '/nonexistent', EXPERT_MODEL: resolve('models/L-A.model.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
    server = child;
    let startup = '';
    const timer = setTimeout(() => rejectStart(new Error('server did not start')), 20_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      rejectStart(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      rejectStart(new Error(`server exited before listening (${code ?? signal})`));
    });
    child.stdout.on('data', (chunk: Buffer) => {
      serverLog += chunk.toString();
      startup = (startup + chunk.toString()).slice(-1024);
      if (startup.includes('rooms restored, expert model')) {
        clearTimeout(timer);
        resolveStart();
      }
    });
    child.stderr.on('data', (chunk: Buffer) => (serverLog += chunk.toString()));
  });
}

async function restartServer(): Promise<void> {
  const child = server!;
  if (child.exitCode === null && child.signalCode === null) {
    const ended = once(child, 'exit');
    child.kill('SIGKILL');
    await ended;
  }
  await startServer();
}

async function post<T>(path: string, body: unknown, expectedStatus: number): Promise<T> {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  if (response.status !== expectedStatus) throw new Error(`${path} returned HTTP ${response.status}`);
  return (await response.json()) as T;
}

type CreatedRoom = { roomId: string; token: string; invite: string };

async function startRoom(room: RoomRun): Promise<void> {
  const socket = new WebSocket(`${ws}/ws?room=${room.id}`);
  try {
    await new Promise<void>((resolveStart, rejectStart) => {
      const timer = setTimeout(() => rejectStart(new Error(`room ${room.id} did not confirm start`)), 5000);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (error) rejectStart(error);
        else resolveStart();
      };
      socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'hello', token: room.tokens[0] })));
      socket.addEventListener('error', () => finish(new Error(`room ${room.id} lobby socket failed`)));
      socket.addEventListener('close', () => finish(new Error(`room ${room.id} closed before confirming start`)));
      let asked = false;
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.t === 'error') {
          finish(new Error(`room ${room.id} refused to start: ${message.message}`));
        } else if (message.t === 'welcome') {
          if (!message.room.seats.some((seat) => seat.index === message.seat && seat.isHost)) {
            finish(new Error(`room ${room.id} did not recognize its host`));
            return;
          }
          socket.send(JSON.stringify({ t: 'lobby', op: 'start' }));
          asked = true;
        } else if (message.t === 'room' && asked && message.room.phase === 'playing') {
          finish();
        }
      });
    });
  } finally {
    socket.close();
  }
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
  const made = await post<CreatedRoom>('/api/rooms', { name: `stress-${r}`, privacy: 'invite', playerName: `H${r}a`, bots, settings: { botDelayMs: 5, turnSeconds: 20, turnCap: 1200, takeoverOnDisconnect: true } }, 201);
  const run: RoomRun = { id: made.roomId, invite: made.invite, clients: [], tokens: [made.token], seeds: [`s${r}-0`] };
  for (let h = 1; h < humans; h++) {
    const j = await post<{ token: string }>(`/api/rooms/${run.id}/join`, { name: `H${r}${'bc'[h - 1]}`, invite: run.invite }, 200);
    run.tokens.push(j.token);
    run.seeds.push(`s${r}-${h}`);
  }
  rooms.push(run);
}

const retired: SimClient[] = [];
const finished = new Set<string>();
function connectRoom(room: RoomRun): void {
  for (const client of room.clients) {
    client.stop();
    retired.push(client);
  }
  room.clients = room.tokens.map((token, i) => {
    const client = new SimClient({ url: ws, room: room.id, token, seed: `${room.seeds[i]}-${restarts}`, dropRate: 0.004, thinkMs: 10 });
    client.start();
    return client;
  });
}
for (const room of rooms) {
  // Confirm the start before scripted clients can make game decisions.
  await startRoom(room);
  connectRoom(room);
}

const restartAt = t0 + (minutes * 60_000) / 2;
let restarted = false;
const deadline = t0 + minutes * 60_000;
const hardStop = deadline + drainSeconds * 1000;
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
    await restartServer();
    restarts++;
    const m = serverLog.match(/\((\d+) rooms restored/g);
    restoredRooms = m ? Number(m[m.length - 1]!.match(/\d+/)![0]) : 0;
    for (const room of rooms) if (!finished.has(room.id)) connectRoom(room);
  }
  for (const room of rooms) {
    if (finished.has(room.id)) continue;
    const r = await fetch(`${base}/api/replays/${room.id}`).catch(() => null);
    if (r && r.status === 200) finished.add(room.id);
  }
  if (Date.now() < deadline && finished.size >= rooms.length - 1 && extra < 40) {
    // Keep the session busy until the time budget is used.
    const made = await post<CreatedRoom>('/api/rooms', { name: `stress-x${extra}`, privacy: 'invite', playerName: `X${extra}`, bots: ['standard', 'easy'], settings: { botDelayMs: 5, turnSeconds: 20, turnCap: 1200 } }, 201);
    const run: RoomRun = { id: made.roomId, invite: made.invite, clients: [], tokens: [made.token], seeds: [`x${extra}`] };
    rooms.push(run);
    await startRoom(run);
    connectRoom(run);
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
const pendingRooms: { id: string; phase: RoomView['phase'] | null; statesSeen: number; socketErrors: number }[] = [];
const perRoom: { id: string; commands: number; winner: number | null; status: string }[] = [];
for (const room of rooms) {
  const r = await fetch(`${base}/api/replays/${room.id}`).catch(() => null);
  if (!r || r.status !== 200) {
    const resp = await fetch(`${base}/api/rooms/${room.id}?invite=${encodeURIComponent(room.invite)}`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    const view = resp?.ok ? ((await resp.json()) as { room: RoomView }).room : null;
    pendingRooms.push({ id: room.id, phase: view?.phase ?? null, statesSeen: room.clients.reduce((n, c) => n + c.states, 0), socketErrors: room.clients.reduce((n, c) => n + c.errors, 0) });
    continue;
  }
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
  pendingRooms,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(`stress: ${result.rooms} rooms, ${result.finished} finished, ${commands} commands, ${reconnects} reconnects, ${restarts} restart(s) restoring ${restoredRooms} rooms, ${leaks} leaks, ${invariantFailures} invariant failures, peak ${result.peakRssMb} MB`);
if (pendingRooms.length) console.error(`pending rooms: ${JSON.stringify(pendingRooms)}`);
process.exit(invariantFailures || leaks || errors || replayFailures || finished.size < rooms.length ? 1 : 0);
