// HTTP and WebSocket front end for the room server.
//
// REST endpoints create and join rooms and serve finished-game replays.
// The WebSocket carries live play: a connection names its room in the URL,
// authenticates with a secret token in its first message, and from then on
// sends commands and receives its own seat's projection.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { BUILTIN_BOARDS, RULE_PROFILES } from '@deedline/engine';
import type { BotLevel, CreateRoomRequest, JoinResponse, RoomSettings } from '@deedline/protocol';
import { MAX_MESSAGE_BYTES, ProtocolError, parseClientMessage, sanitizeName } from '@deedline/protocol';
import { BotFactory } from './bots.ts';
import { KeyedLimiter, TokenBucket } from './limits.ts';
import type { Conn } from './room.ts';
import { DEFAULT_SETTINGS, Room } from './room.ts';
import { RoomStore } from './store.ts';

export interface ServerOptions {
  port: number;
  host: string;
  dataDir: string;
  staticDir: string | null;
  expertModelPath: string | null;
  maxRooms: number;
  log?: (s: string) => void;
}

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

function code(len: number): string {
  const bytes = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ROOM_ALPHABET[bytes[i]! % ROOM_ALPHABET.length];
  return s;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

export class DeedlineServer {
  readonly opts: ServerOptions;
  readonly rooms = new Map<string, Room>();
  readonly store: RoomStore;
  readonly bots: BotFactory;
  private http = createServer((req, res) => this.route(req, res));
  private wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private createLimiter = new KeyedLimiter(20 / 60, 20);
  private requestLimiter = new KeyedLimiter(20, 60);
  private nextConn = 1;
  private started = Date.now();
  private log: (s: string) => void;

  constructor(opts: ServerOptions) {
    this.opts = opts;
    this.log = opts.log ?? ((s) => console.log(s));
    this.store = new RoomStore(opts.dataDir);
    this.bots = new BotFactory({ expertModelPath: opts.expertModelPath });
    this.http.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const room = this.rooms.get(url.searchParams.get('room') ?? '');
      if (url.pathname !== '/ws' || !room) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.connect(ws, room));
    });
  }

  private deps() {
    return { store: this.store, bots: this.bots, now: () => Date.now() };
  }

  /** Load every persisted room; games in progress resume from their journals. */
  restoreAll(): { restored: number; failed: string[] } {
    let restored = 0;
    const failed: string[] = [];
    for (const id of this.store.list()) {
      try {
        this.rooms.set(id, Room.restoreFrom(this.deps(), id));
        restored++;
      } catch (e) {
        failed.push(`${id}: ${(e as Error).message}`);
      }
    }
    return { restored, failed };
  }

  listen(): Promise<number> {
    return new Promise((resolve) => {
      this.http.listen(this.opts.port, this.opts.host, () => {
        const addr = this.http.address();
        resolve(typeof addr === 'object' && addr ? addr.port : this.opts.port);
      });
    });
  }

  async close(): Promise<void> {
    for (const r of this.rooms.values()) r.dispose();
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  createRoom(req: CreateRoomRequest & { playerName?: string }): JoinResponse {
    if (this.rooms.size >= this.opts.maxRooms) throw new HttpError(503, 'server is full');
    const settings: RoomSettings = { ...DEFAULT_SETTINGS, ...(req.settings ?? {}) };
    if (!BUILTIN_BOARDS.some((b) => b.id === settings.board) || !RULE_PROFILES.some((r) => r.id === settings.rules)) throw new HttpError(400, 'unknown board or rules');
    let id = code(10);
    while (this.rooms.has(id)) id = code(10);
    const room = new Room(this.deps(), id, sanitizeName(req.name || 'Deedline room'), req.privacy === 'open' ? 'open' : 'invite', settings, code(8));
    this.store.create(room.meta(), room.secret());
    this.rooms.set(id, room);
    const me = room.join(req.playerName ?? 'Host')!;
    for (const level of (req.bots ?? []).slice(0, 5)) room.addBotSeat(level);
    if (req.autostart) room.start();
    room.persistMeta();
    this.log(`room ${id} created (${room.privacy}, ${req.bots?.length ?? 0} bots${req.autostart ? ', started' : ''})`);
    return { roomId: id, token: me.token, invite: room.inviteCode(), seat: me.seat, role: 'player' };
  }

  private connect(ws: WebSocket, room: Room): void {
    const id = this.nextConn++;
    const bucket = new TokenBucket(30, 60);
    let authed = false;
    const conn: Conn = {
      id,
      send: (m) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
      },
      close: (codeNum, reason) => ws.close(codeNum ?? 1000, reason),
    };
    const helloTimer = setTimeout(() => {
      if (!authed) ws.close(4000, 'hello timeout');
    }, 10_000);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return ws.close(1003, 'binary not supported');
      let m;
      try {
        m = parseClientMessage(data.toString());
      } catch (e) {
        conn.send({ t: 'error', message: e instanceof ProtocolError ? e.message : 'bad message' });
        return;
      }
      if (!bucket.take()) {
        // Commands get an explicit rejection carrying their id so the client
        // knows to retry; other messages are dropped with a notice.
        if (m.t === 'cmd') conn.send({ t: 'reject', id: m.id, code: 'rateLimited' });
        else conn.send({ t: 'error', message: 'slow down' });
        return;
      }
      if (!authed) {
        if (m.t !== 'hello' || !room.attach(conn, m.token)) {
          conn.send({ t: 'error', message: 'unknown token' });
          return ws.close(4003, 'unauthorized');
        }
        authed = true;
        clearTimeout(helloTimer);
        return;
      }
      try {
        room.handle(conn, m);
      } catch (e) {
        this.log(`room ${room.id} error: ${(e as Error).stack ?? e}`);
        conn.send({ t: 'error', message: 'internal error' });
      }
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      room.detach(conn);
    });
    ws.on('error', () => ws.terminate());
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = req.socket.remoteAddress ?? 'unknown';
    const url = new URL(req.url ?? '/', 'http://x');
    try {
      if (!this.requestLimiter.take(ip)) throw new HttpError(429, 'too many requests');
      if (url.pathname.startsWith('/api/')) return await this.api(req, res, url, ip);
      return this.serveStatic(url.pathname, res);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) this.log(`http error: ${(e as Error).stack ?? e}`);
      json(res, status, { error: e instanceof HttpError ? e.message : 'internal error' });
    }
  }

  private async api(req: IncomingMessage, res: ServerResponse, url: URL, ip: string): Promise<void> {
    const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'GET' && url.pathname === '/api/health') {
      let conns = 0;
      for (const r of this.rooms.values()) conns += r.connections();
      return json(res, 200, { ok: true, rooms: this.rooms.size, connections: conns, uptimeSec: Math.round((Date.now() - this.started) / 1000), memoryMb: Math.round(process.memoryUsage().rss / 1e6) });
    }
    if (req.method === 'GET' && url.pathname === '/api/meta') {
      return json(res, 200, {
        boards: BUILTIN_BOARDS.map((b) => ({ id: b.id, name: b.name, classicEconomy: b.classicEconomy })),
        rules: RULE_PROFILES.map((r) => ({ id: r.id, label: r.label, standing: r.standing })),
        botLevels: ['easy', 'standard', 'expert'],
        expertModel: this.bots.expertModelId,
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/open') {
      const open = [...this.rooms.values()].filter((r) => r.privacy === 'open' && r.phase === 'lobby').slice(0, 20).map((r) => r.view());
      return json(res, 200, { rooms: open });
    }
    if (req.method === 'POST' && url.pathname === '/api/rooms') {
      if (!this.createLimiter.take(ip)) throw new HttpError(429, 'creating rooms too fast');
      const body = (await readBody(req)) as CreateRoomRequest & { playerName?: string };
      const bots = Array.isArray(body.bots) ? body.bots.filter((b): b is BotLevel => b === 'easy' || b === 'standard' || b === 'expert') : [];
      return json(res, 201, this.createRoom({ name: String(body.name ?? ''), privacy: body.privacy === 'open' ? 'open' : 'invite', bots, settings: sanitizeSettings(body.settings), autostart: body.autostart === true, playerName: sanitizeName(body.playerName) }));
    }
    if (parts[1] === 'rooms' && parts[2]) {
      const room = this.rooms.get(parts[2]);
      if (!room) throw new HttpError(404, 'no such room');
      if (req.method === 'GET' && parts.length === 3) {
        if (!room.checkInvite(url.searchParams.get('invite') ?? '')) throw new HttpError(403, 'invite code required');
        return json(res, 200, { room: room.view() });
      }
      if (req.method === 'POST' && parts[3] === 'join') {
        const body = (await readBody(req)) as { invite?: string; name?: string };
        if (!room.checkInvite(String(body.invite ?? ''))) throw new HttpError(403, 'invite code required');
        const seat = room.join(String(body.name ?? ''));
        const out: JoinResponse = seat
          ? { roomId: room.id, token: seat.token, invite: room.inviteCode(), seat: seat.seat, role: 'player' }
          : { roomId: room.id, token: room.spectate(), invite: room.inviteCode(), seat: null, role: 'spectator' };
        return json(res, 200, out);
      }
      if (req.method === 'POST' && parts[3] === 'spectate') {
        const body = (await readBody(req)) as { invite?: string };
        if (!room.checkInvite(String(body.invite ?? ''))) throw new HttpError(403, 'invite code required');
        return json(res, 200, { roomId: room.id, token: room.spectate(), invite: room.inviteCode(), seat: null, role: 'spectator' } satisfies JoinResponse);
      }
    }
    if (req.method === 'GET' && parts[1] === 'replays' && parts[2]) {
      const room = this.rooms.get(parts[2]);
      if (!room) throw new HttpError(404, 'no such room');
      const r = room.replay();
      if (!r) throw new HttpError(403, 'replay is available after the game ends');
      return json(res, 200, r);
    }
    throw new HttpError(404, 'not found');
  }

  private serveStatic(pathname: string, res: ServerResponse): void {
    const root = this.opts.staticDir;
    if (!root || !existsSync(root)) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Deedline server is running. Build the client with `make build` to serve the web app here.');
      return;
    }
    const safe = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join(root, safe);
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
    const type = MIME[extname(file)] ?? 'application/octet-stream';
    const immutable = file.includes(`${join(root, 'assets')}`);
    res.writeHead(200, {
      'content-type': type,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'",
    });
    res.end(readFileSync(file));
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 8192) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeSettings(raw: unknown): Partial<RoomSettings> {
  if (!raw || typeof raw !== 'object') return {};
  const s = raw as Record<string, unknown>;
  const out: Partial<RoomSettings> = {};
  if (typeof s.board === 'string' && s.board.length <= 40) out.board = s.board;
  if (typeof s.rules === 'string' && s.rules.length <= 40) out.rules = s.rules;
  if (Number.isInteger(s.turnSeconds) && (s.turnSeconds as number) >= 0 && (s.turnSeconds as number) <= 600) out.turnSeconds = s.turnSeconds as number;
  if (typeof s.takeoverOnDisconnect === 'boolean') out.takeoverOnDisconnect = s.takeoverOnDisconnect;
  if (Number.isInteger(s.botDelayMs) && (s.botDelayMs as number) >= 0 && (s.botDelayMs as number) <= 5000) out.botDelayMs = s.botDelayMs as number;
  if (s.turnCap === null) out.turnCap = null;
  else if (Number.isInteger(s.turnCap) && (s.turnCap as number) >= 20 && (s.turnCap as number) <= 5000) out.turnCap = s.turnCap as number;
  return out;
}
