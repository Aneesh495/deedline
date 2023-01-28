// Server hardening over a real socket: malformed and hostile input,
// unauthorized connections, rate limits, and spectator privacy.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { DeedlineServer } from '../src/index.ts';

let srv: DeedlineServer | null = null;
afterEach(async () => {
  await srv?.close();
  srv = null;
});

async function boot() {
  srv = new DeedlineServer({ port: 0, host: '127.0.0.1', dataDir: mkdtempSync(join(tmpdir(), 'dl-hard-')), staticDir: null, expertModelPath: null, maxRooms: 3, log: () => {} });
  const port = await srv.listen();
  return { base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}` };
}

function connect(url: string): Promise<{ ws: WebSocket; msgs: Record<string, unknown>[]; closed: Promise<number> }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const msgs: Record<string, unknown>[] = [];
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    ws.on('open', () => resolve({ ws, msgs, closed }));
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('server hardening', () => {
  it('closes connections with unknown tokens and survives malformed messages', async () => {
    const { base, ws } = await boot();
    const made = (await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', playerName: 'A', bots: ['easy'], autostart: true, settings: { botDelayMs: 0, turnSeconds: 0 } }) })).json()) as { roomId: string; token: string };
    const bad = await connect(`${ws}/ws?room=${made.roomId}`);
    bad.ws.send(JSON.stringify({ t: 'hello', token: 'nope' }));
    expect(await bad.closed).toBe(4003);

    const good = await connect(`${ws}/ws?room=${made.roomId}`);
    good.ws.send(JSON.stringify({ t: 'hello', token: made.token }));
    await wait(100);
    for (const junk of ['{', '[]', '{"t":"cmd"}', JSON.stringify({ t: 'cmd', id: 'x', seq: 0, action: { t: 'bid', amount: 1e300 } }), JSON.stringify({ t: 'lobby', op: 'settings', settings: { board: '../../etc' } })]) good.ws.send(junk);
    good.ws.send(JSON.stringify({ t: 'ping', at: 7 }));
    await wait(200);
    expect(good.msgs.some((m) => m.t === 'pong' && m.at === 7)).toBe(true);
    expect(good.msgs.filter((m) => m.t === 'error').length).toBeGreaterThanOrEqual(3);
    const health = (await (await fetch(`${base}/api/health`)).json()) as { ok: boolean };
    expect(health.ok).toBe(true);
    good.ws.close();
  });

  it('closes a connection that sends a frame above the size limit, without affecting the room', async () => {
    const { base, ws } = await boot();
    const made = (await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', playerName: 'A', bots: ['easy'], autostart: true, settings: { botDelayMs: 0, turnSeconds: 0 } }) })).json()) as { roomId: string; token: string };
    const c = await connect(`${ws}/ws?room=${made.roomId}`);
    c.ws.send(JSON.stringify({ t: 'hello', token: made.token }));
    await wait(100);
    c.ws.send('x'.repeat(20_000));
    expect(await c.closed).toBe(1009);
    const again = await connect(`${ws}/ws?room=${made.roomId}`);
    again.ws.send(JSON.stringify({ t: 'hello', token: made.token }));
    await wait(200);
    expect(again.msgs.some((m) => m.t === 'welcome')).toBe(true);
    again.ws.close();
  });

  it('rate-limits a flood of commands with explicit rejections', async () => {
    const { base, ws } = await boot();
    const made = (await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', playerName: 'A', bots: ['easy'], autostart: true, settings: { botDelayMs: 2000, turnSeconds: 0 } }) })).json()) as { roomId: string; token: string };
    const c = await connect(`${ws}/ws?room=${made.roomId}`);
    c.ws.send(JSON.stringify({ t: 'hello', token: made.token }));
    await wait(100);
    for (let i = 0; i < 150; i++) c.ws.send(JSON.stringify({ t: 'cmd', id: `f${i}`, seq: 9999, action: { t: 'roll' } }));
    await wait(300);
    const rejects = c.msgs.filter((m) => m.t === 'reject');
    expect(rejects.some((m) => m.code === 'rateLimited')).toBe(true);
    expect(rejects.some((m) => m.code === 'stale')).toBe(true);
    c.ws.close();
  });

  it('refuses rooms beyond the configured limit and oversized request bodies', async () => {
    const { base } = await boot();
    const mk = () => fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'r', playerName: 'A' }) });
    for (let i = 0; i < 3; i++) expect((await mk()).status).toBe(201);
    expect((await mk()).status).toBe(503);
    const big = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(10_000) }) }).catch(() => null);
    expect(big === null || big.status === 413 || big.status === 503).toBe(true);
  });

  it('gives spectators the public view only', async () => {
    const { base, ws } = await boot();
    const made = (await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', playerName: 'A', bots: ['standard', 'standard'], autostart: true, settings: { botDelayMs: 0, turnSeconds: 0, turnCap: 300 } }) })).json()) as { roomId: string; invite: string };
    const sp = (await (await fetch(`${base}/api/rooms/${made.roomId}/spectate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite: made.invite }) })).json()) as { token: string; role: string };
    expect(sp.role).toBe('spectator');
    const c = await connect(`${ws}/ws?room=${made.roomId}`);
    c.ws.send(JSON.stringify({ t: 'hello', token: sp.token }));
    await wait(1500);
    const states = c.msgs.filter((m) => m.t === 'state') as { legal: unknown; obs: { offers: unknown[]; viewer: number } }[];
    expect(states.length).toBeGreaterThan(0);
    for (const s of states) {
      expect(s.legal).toBeNull();
      expect(s.obs.offers).toEqual([]);
      expect(s.obs.viewer).toBe(-1);
      expect(JSON.stringify(s)).not.toContain('"rng"');
    }
    c.ws.send(JSON.stringify({ t: 'cmd', id: 'z', seq: 0, action: { t: 'roll' } }));
    await wait(100);
    expect(c.msgs.some((m) => m.t === 'reject' && m.code === 'spectator')).toBe(true);
    c.ws.close();
  });
});
