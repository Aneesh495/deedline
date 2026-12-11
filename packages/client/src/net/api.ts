// REST calls and the per-room token store. Tokens are secrets that let a
// browser reclaim its seat after a reload or a dropped connection; they are
// kept in localStorage keyed by room id and never put in URLs.

import type { BotLevel, JoinResponse, RoomSettings, RoomView } from '@deedline/protocol';

const TOKENS = 'deedline.tokens.v1';

export function saveToken(room: string, token: string, invite: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(TOKENS) ?? '{}') as Record<string, { token: string; invite: string }>;
    all[room] = { token, invite };
    localStorage.setItem(TOKENS, JSON.stringify(all));
  } catch {
    sessionTokens.set(room, { token, invite });
  }
}

const sessionTokens = new Map<string, { token: string; invite: string }>();

export function loadToken(room: string): { token: string; invite: string } | null {
  try {
    const all = JSON.parse(localStorage.getItem(TOKENS) ?? '{}') as Record<string, { token: string; invite: string }>;
    return all[room] ?? sessionTokens.get(room) ?? null;
  } catch {
    return sessionTokens.get(room) ?? null;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : null });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

export function createRoom(req: { name: string; privacy: 'invite' | 'open'; bots: BotLevel[]; autostart: boolean; playerName: string; settings?: Partial<RoomSettings> }): Promise<JoinResponse> {
  return call<JoinResponse>('POST', '/api/rooms', req);
}

export function joinRoom(room: string, invite: string, name: string): Promise<JoinResponse> {
  return call<JoinResponse>('POST', `/api/rooms/${encodeURIComponent(room)}/join`, { invite, name });
}

export function getRoom(room: string, invite: string): Promise<{ room: RoomView }> {
  return call('GET', `/api/rooms/${encodeURIComponent(room)}?invite=${encodeURIComponent(invite)}`);
}

export function getReplay(room: string): Promise<unknown> {
  return call('GET', `/api/replays/${encodeURIComponent(room)}`);
}

export function spectateRoom(room: string, invite: string): Promise<JoinResponse> {
  return call<JoinResponse>('POST', `/api/rooms/${encodeURIComponent(room)}/spectate`, { invite });
}

/** Open rooms still in their lobby, for quick joining from the home page. */
export async function openRooms(): Promise<RoomView[]> {
  const r = await call<{ rooms: RoomView[] }>('GET', '/api/open');
  return r.rooms;
}

export function spectatorLink(room: string, invite: string): string {
  return `${location.origin}/r/${room}?invite=${invite}&watch=1`;
}

/** Accepts a full invite link, "room/code" or "room?invite=code". */
export function parseInvite(text: string): { room: string; invite: string; watch?: true } | null {
  const s = text.trim();
  const link = s.match(/\/r\/([a-z0-9]{6,20})\?([^\s#]+)/i);
  if (link) {
    const query = new URLSearchParams(link[2]);
    const invite = query.get('invite');
    if (!invite || !/^[a-z0-9]{4,16}$/i.test(invite)) return null;
    const target = { room: link[1]!.toLowerCase(), invite: invite.toLowerCase() };
    return query.get('watch') === '1' ? { ...target, watch: true } : target;
  }
  const code = s.match(/^([a-z0-9]{6,20})[/?# ]+(?:invite=)?([a-z0-9]{4,16})$/i);
  return code ? { room: code[1]!.toLowerCase(), invite: code[2]!.toLowerCase() } : null;
}

export function inviteLink(room: string, invite: string): string {
  return `${location.origin}/r/${room}?invite=${invite}`;
}
