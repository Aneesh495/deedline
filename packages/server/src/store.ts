// Room persistence on the local filesystem.
//
// Layout per room (data/rooms/<id>/):
//   meta.json      room settings, seats and journal header (atomic rewrite)
//   secret.json    seed, salt, invite code and token hashes (never served)
//   journal.jsonl  one accepted command per line, append-only
//   snapshot.json  latest state snapshot with its sequence number
//
// The journal is the source of truth. A snapshot only speeds up restore and
// is checked against the journal's recorded hashes when it is used.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JournalEntry, JournalHeader } from '@deedline/engine';
import type { BotLevel, RoomSettings, SeatKind } from '@deedline/protocol';

export interface StoredSeat {
  index: number;
  kind: SeatKind;
  name: string;
  bot?: BotLevel;
  tokenHash?: string;
}

export interface RoomMeta {
  schema: 'deedline.room/1';
  id: string;
  name: string;
  privacy: 'invite' | 'open';
  createdAt: string;
  phase: 'lobby' | 'playing' | 'finished';
  settings: RoomSettings;
  seats: StoredSeat[];
  hostSeat: number | null;
  header: JournalHeader | null;
  finishedAt?: string;
}

export interface RoomSecret {
  invite: string;
  seed: string | null;
  salt: string | null;
  spectatorTokenHashes: string[];
}

export function hashToken(t: string): string {
  return createHash('sha256').update(`deedline-token/1:${t}`).digest('hex');
}

function atomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

const ROOM_ID = /^[a-z0-9]{6,20}$/;

export class RoomStore {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
    mkdirSync(join(root, 'rooms'), { recursive: true });
  }

  dir(id: string): string {
    if (!ROOM_ID.test(id)) throw new Error('bad room id');
    return join(this.root, 'rooms', id);
  }

  create(meta: RoomMeta, secret: RoomSecret): void {
    const d = this.dir(meta.id);
    mkdirSync(d, { recursive: true });
    atomic(join(d, 'secret.json'), JSON.stringify(secret));
    atomic(join(d, 'meta.json'), JSON.stringify(meta, null, 1));
    writeFileSync(join(d, 'journal.jsonl'), '');
  }

  saveMeta(meta: RoomMeta): void {
    atomic(join(this.dir(meta.id), 'meta.json'), JSON.stringify(meta, null, 1));
  }

  saveSecret(id: string, secret: RoomSecret): void {
    atomic(join(this.dir(id), 'secret.json'), JSON.stringify(secret));
  }

  append(id: string, e: JournalEntry): void {
    appendFileSync(join(this.dir(id), 'journal.jsonl'), JSON.stringify(e) + '\n');
  }

  saveSnapshot(id: string, seq: number, text: string): void {
    atomic(join(this.dir(id), 'snapshot.json'), JSON.stringify({ seq, text }));
  }

  load(id: string): { meta: RoomMeta; secret: RoomSecret; entries: JournalEntry[]; snapshot: { seq: number; text: string } | null } {
    const d = this.dir(id);
    const meta = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8')) as RoomMeta;
    const secret = JSON.parse(readFileSync(join(d, 'secret.json'), 'utf8')) as RoomSecret;
    const raw = readFileSync(join(d, 'journal.jsonl'), 'utf8');
    const entries: JournalEntry[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as JournalEntry);
      } catch {
        // A torn final line from a crash mid-append is discarded; earlier
        // lines are complete because each append is one write call.
        break;
      }
    }
    const snapPath = join(d, 'snapshot.json');
    const snapshot = existsSync(snapPath) ? (JSON.parse(readFileSync(snapPath, 'utf8')) as { seq: number; text: string }) : null;
    return { meta, secret, entries, snapshot };
  }

  list(): string[] {
    const d = join(this.root, 'rooms');
    return readdirSync(d).filter((x) => ROOM_ID.test(x) && existsSync(join(d, x, 'meta.json')));
  }
}
