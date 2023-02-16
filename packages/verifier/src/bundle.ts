// Reading an evidence bundle defensively. Every path in a manifest is
// resolved inside the bundle and rejected if it escapes it; every file is
// size-limited before it is read; gzip members are decompressed with an
// output cap so a crafted archive cannot exhaust memory.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const MAX_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_JSON_BYTES = 64 * 1024 * 1024;
export const MAX_GUNZIP_BYTES = 1024 * 1024 * 1024;

export class VerifyError extends Error {
  readonly check: string;
  constructor(check: string, message: string) {
    super(`${check}: ${message}`);
    this.name = 'VerifyError';
    this.check = check;
  }
}

export function insidePath(root: string, rel: string): string {
  if (typeof rel !== 'string' || !rel || isAbsolute(rel)) throw new VerifyError('paths', `bad path ${String(rel)}`);
  const p = normalize(join(root, rel));
  const back = relative(root, p);
  if (back.startsWith('..') || isAbsolute(back)) throw new VerifyError('paths', `path escapes the bundle: ${rel}`);
  return p;
}

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function readBytes(root: string, rel: string, limit = MAX_FILE_BYTES): Buffer {
  const p = insidePath(root, rel);
  if (!existsSync(p)) throw new VerifyError('missing', `required file ${rel} is missing`);
  const size = statSync(p).size;
  if (size > limit) throw new VerifyError('size', `${rel} is ${size} bytes, limit ${limit}`);
  return readFileSync(p);
}

export function readJson<T>(root: string, rel: string): T {
  const buf = readBytes(root, rel, MAX_JSON_BYTES);
  try {
    return JSON.parse(buf.toString('utf8')) as T;
  } catch {
    throw new VerifyError('json', `${rel} is not valid JSON`);
  }
}

export function gunzipLines(buf: Buffer, label: string): string[] {
  let text: string;
  try {
    text = gunzipSync(buf, { maxOutputLength: MAX_GUNZIP_BYTES }).toString('utf8');
  } catch (e) {
    throw new VerifyError('gzip', `${label}: ${(e as Error).message}`);
  }
  return text.split('\n').filter((l) => l.trim().length > 0);
}

export interface ManifestEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface Manifest {
  schema: 'deedline.manifest/1';
  runId: string;
  profile: string;
  files: ManifestEntry[];
}

/**
 * Files that may exist in a bundle without a manifest entry: the manifest
 * itself, the resource sampler that keeps writing while the run finishes,
 * and the scratch report a negative control writes into its own copy.
 */
export const UNLISTED_ALLOWED: ReadonlySet<string> = new Set(['MANIFEST.json', 'RESOURCES.jsonl', '.verify.json']);

function listBundle(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.push(relative(root, p).split('\\').join('/'));
    }
  };
  walk(root);
  return out;
}

/**
 * Check every manifest entry's size and hash, that no listed file is
 * missing, and that the bundle holds no file the manifest does not list
 * (a check could otherwise read an unhashed file).
 */
export function checkManifest(root: string, m: Manifest): { files: number; bytes: number } {
  if (m.schema !== 'deedline.manifest/1') throw new VerifyError('manifest', 'unsupported manifest schema');
  const seen = new Set<string>();
  let bytes = 0;
  for (const f of m.files) {
    if (seen.has(f.path)) throw new VerifyError('manifest', `duplicate entry ${f.path}`);
    seen.add(f.path);
    const buf = readBytes(root, f.path);
    if (buf.length !== f.bytes) throw new VerifyError('integrity', `${f.path} has ${buf.length} bytes, manifest says ${f.bytes}`);
    const h = sha256(buf);
    if (h !== f.sha256) throw new VerifyError('integrity', `${f.path} hash ${h.slice(0, 12)} does not match manifest ${f.sha256.slice(0, 12)}`);
    bytes += buf.length;
  }
  const extra = listBundle(root).filter((p) => !seen.has(p) && !UNLISTED_ALLOWED.has(p));
  if (extra.length) throw new VerifyError('integrity', `${extra.length} file(s) not in the manifest, first ${extra[0]}`);
  return { files: m.files.length, bytes };
}
