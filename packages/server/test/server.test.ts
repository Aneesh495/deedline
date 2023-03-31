// Room server integration tests over real HTTP and WebSocket connections.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLASSIC_2025, HARBOR, checkInvariants, makeContext, replayJournal, stateHash, verifyCommitment } from '@deedline/engine';
import type { JournalEntry, JournalHeader } from '@deedline/engine';
import { BotFactory, DeedlineServer } from '../src/index.ts';
import { SimClient } from '../src/simclient.ts';

const ctx = makeContext(HARBOR, CLASSIC_2025);
const servers: DeedlineServer[] = [];

async function boot(dataDir = mkdtempSync(join(tmpdir(), 'dl-srv-'))) {
  const srv = new DeedlineServer({ port: 0, host: '127.0.0.1', dataDir, staticDir: null, expertModelPath: null, maxRooms: 50, log: () => { } });
  srv.restoreAll();
  const port = await srv.listen();
  servers.push(srv);
  return { srv, base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}`, dataDir };
}

async function post(url: string, body: unknown) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

async function until(cond: () => boolean, ms = 60_000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

it('uses the packaged learned model and falls back on an incompatible encoder', () => {
  const compatible = new BotFactory({ expertModelPath: 'models/L-A.model.json' });
  expect(compatible.expertModelId).toMatch(/^877e776c/);
  expect(compatible.make('expert', ctx, 'Trial').kind).toBe('learned');
  const dir = mkdtempSync(join(tmpdir(), 'dl-model-'));
  try {
    const file = JSON.parse(readFileSync('models/L-A.model.json', 'utf8'));
    file.meta.encoder = 'model-from-other-board';
    const path = join(dir, 'model.json');
    writeFileSync(path, JSON.stringify(file));
    const incompatible = new BotFactory({ expertModelPath: path });
    expect(incompatible.make('expert', ctx, 'Safe').kind).toBe('search');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('rooms over the network', () => {
  it('invite-only rooms reject joins without the code', async () => {
    const { base } = await boot();
    const made = await post(`${base}/api/rooms`, { name: 'Private', privacy: 'invite', playerName: 'Host' });
    expect(made.status).toBe(201);
    const id = made.body.roomId as string;
    expect((await post(`${base}/api/rooms/${id}/join`, { name: 'X' })).status).toBe(403);
    expect((await post(`${base}/api/rooms/${id}/join`, { name: 'X', invite: 'wrong' })).status).toBe(403);
    expect((await fetch(`${base}/api/rooms/${id}`)).status).toBe(403);
    const ok = await post(`${base}/api/rooms/${id}/join`, { name: 'Guest', invite: made.body.invite });
    expect(ok.status).toBe(200);
    expect(ok.body.seat).toBe(1);
    expect((await fetch(`${base}/api/replays/${id}`)).status).toBe(403);
  });

  it('keeps the assigned host when a guest opens their socket first', async () => {
    const { srv, base, ws } = await boot();
    const made = await post(`${base}/api/rooms`, { name: 'Guest first', privacy: 'invite' });
    const id = made.body.roomId as string;
    const guest = await post(`${base}/api/rooms/${id}/join`, { name: 'Guest', invite: made.body.invite });
    const room = srv.rooms.get(id)!;
    const b = new SimClient({ url: ws, room: id, token: guest.body.token as string, seed: 'guest-first' });
    const a = new SimClient({ url: ws, room: id, token: made.body.token as string, seed: 'assigned-host' });
    try {
      b.start();
      await until(() => b.seat === 1);
      expect(room.view().seats.map((s) => s.isHost)).toEqual([true, false]);
      a.start();
      await until(() => a.seat === 0);
      expect(room.view().seats.map((s) => s.isHost)).toEqual([true, false]);
      a.stop();
      await until(() => room.view().seats[1]?.isHost === true);
    } finally {
      a.stop();
      b.stop();
    }
  });

  it('plays a full mixed human and bot game, with reconnects, duplicates and stale commands, then replays it exactly', async () => {
    const { srv, base, ws } = await boot();
    const made = await post(`${base}/api/rooms`, { name: 'Mixed', privacy: 'invite', playerName: 'Ana', bots: ['standard', 'easy'], settings: { botDelayMs: 0, turnSeconds: 0, turnCap: 400 } });
    const id = made.body.roomId as string;
    const second = await post(`${base}/api/rooms/${id}/join`, { name: 'Ben', invite: made.body.invite });
    const spec = await post(`${base}/api/rooms/${id}/spectate`, { invite: made.body.invite });
    const a = new SimClient({ url: ws, room: id, token: made.body.token as string, seed: 'ana', dropRate: 0.01 });
    const b = new SimClient({ url: ws, room: id, token: second.body.token as string, seed: 'ben', dropRate: 0.01 });
    const watcher = new SimClient({ url: ws, room: id, token: spec.body.token as string, seed: 'spec' });
    a.start();
    b.start();
    watcher.start();
    await until(() => a.seat !== null && b.seat !== null);
    const room = srv.rooms.get(id)!;
    // Host starts the game through the lobby protocol.
    const hostWs = new (await import('ws')).default(`${ws}/ws?room=${id}`);
    await new Promise((r) => hostWs.on('open', r));
    hostWs.send(JSON.stringify({ t: 'hello', token: made.body.token }));
    await new Promise((r) => setTimeout(r, 100));
    hostWs.send(JSON.stringify({ t: 'lobby', op: 'start' }));
    await until(() => room.phase !== 'lobby');
    hostWs.close();
    await until(() => room.phase === 'finished', 90_000);
    for (const c of [a, b, watcher]) c.stop();
    const s = room.gameState()!;
    expect(checkInvariants(ctx, s)).toEqual([]);
    expect(a.leaks).toEqual([]);
    expect(b.leaks).toEqual([]);
    expect(watcher.leaks).toEqual([]);
    expect(a.acks + b.acks).toBeGreaterThan(10);
    // Replay from the published journal and revealed seed.
    const rep = (await (await fetch(`${base}/api/replays/${id}`)).json()) as { header: JournalHeader; entries: JournalEntry[]; reveal: { seed: string; salt: string } };
    expect(verifyCommitment(rep.header, rep.reveal.seed, rep.reveal.salt)).toBe(true);
    const back = replayJournal(HARBOR, CLASSIC_2025, rep.header, rep.reveal.seed, rep.entries);
    expect(stateHash(back)).toBe(stateHash(s));
  });

  it('restores a game in progress after a server restart and continues it', async () => {
    const first = await boot();
    const made = await post(`${first.base}/api/rooms`, { name: 'Restart', privacy: 'invite', playerName: 'Solo', bots: ['standard', 'standard'], settings: { botDelayMs: 0, turnSeconds: 0, turnCap: 400 } });
    const id = made.body.roomId as string;
    const c = new SimClient({ url: first.ws, room: id, token: made.body.token as string, seed: 'solo' });
    c.start();
    await until(() => c.seat !== null);
    const room = first.srv.rooms.get(id)!;
    room.start();
    await until(() => (room.gameState()?.seq ?? 0) > 60);
    c.stop();
    const hashBefore = stateHash(room.gameState()!);
    const seqBefore = room.gameState()!.seq;
    await first.srv.close();
    servers.splice(servers.indexOf(first.srv), 1);
    appendFileSync(join(first.srv.store.dir(id), 'journal.jsonl'), '{"n":');
    const second = await boot(first.dataDir);
    const restored = second.srv.rooms.get(id)!;
    expect(restored.gameState()!.seq).toBeGreaterThanOrEqual(seqBefore);
    if (restored.gameState()!.seq === seqBefore) expect(stateHash(restored.gameState()!)).toBe(hashBefore);
    // The human reconnects with the same token and the game runs to the end.
    const c2 = new SimClient({ url: second.ws, room: id, token: made.body.token as string, seed: 'solo2' });
    c2.start();
    await until(() => restored.phase === 'finished', 90_000);
    c2.stop();
    expect(checkInvariants(ctx, restored.gameState()!)).toEqual([]);

    // Recreate the crash window after the last accepted command reached the
    // journal and before the finished phase was saved.
    const finalHash = stateHash(restored.gameState()!);
    const finishedMeta = restored.meta();
    await second.srv.close();
    servers.splice(servers.indexOf(second.srv), 1);
    second.srv.store.saveMeta({ ...finishedMeta, phase: 'playing' });
    const third = await boot(first.dataDir);
    expect(await fetch(`${third.base}/api/replays/${id}`).then((r) => r.status)).toBe(200);
    expect(third.srv.rooms.get(id)?.phase).toBe('finished');
    expect(stateHash(third.srv.rooms.get(id)!.gameState()!)).toBe(finalHash);
  });
});
