// Checksummed model and optimizer serialization.
//
// Parameters are stored as little-endian float32 in base64. The model id is
// the SHA-256 of the canonical architecture description followed by the raw
// parameter bytes, so two files with the same id are bit-identical networks.
// Loading verifies the id and every shape before any weight is used.

import { canonicalJson, sha256Bytes } from '@deedline/engine';
import type { AdamConfig, AdamState } from './adam.ts';
import { Adam } from './adam.ts';
import type { MlpSpec } from './mlp.ts';
import { Mlp } from './mlp.ts';

export const MODEL_SCHEMA = 'deedline.model/1';

export interface ModelFile {
  schema: typeof MODEL_SCHEMA;
  id: string;
  spec: MlpSpec;
  /** Free-form provenance: encoder version, run id, seed group, games trained. */
  meta: Record<string, string | number>;
  tensors: { shape: [number, number]; data: string }[];
}

function f32ToBase64(a: Float32Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

function base64ToF32(s: string, n: number): Float32Array {
  let bytes: Uint8Array;
  if (typeof Buffer !== 'undefined') bytes = new Uint8Array(Buffer.from(s, 'base64'));
  else {
    const bin = atob(s);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  if (bytes.length !== n * 4) throw new Error(`tensor has ${bytes.length} bytes, expected ${n * 4}`);
  const out = new Float32Array(n);
  new Uint8Array(out.buffer).set(bytes);
  for (let i = 0; i < n; i++) if (!Number.isFinite(out[i]!)) throw new Error('non-finite parameter');
  return out;
}

export function modelId(net: Mlp): string {
  const head = new TextEncoder().encode(canonicalJson(net.spec));
  const parts: Uint8Array[] = [head];
  for (const L of net.layers) {
    parts.push(new Uint8Array(L.w.buffer.slice(L.w.byteOffset, L.w.byteOffset + L.w.byteLength)));
    parts.push(new Uint8Array(L.b.buffer.slice(L.b.byteOffset, L.b.byteOffset + L.b.byteLength)));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  return Array.from(sha256Bytes(all), (x) => x.toString(16).padStart(2, '0')).join('');
}

export function saveModel(net: Mlp, meta: Record<string, string | number>): ModelFile {
  const tensors: ModelFile['tensors'] = [];
  for (const L of net.layers) {
    tensors.push({ shape: [L.outDim, L.inDim], data: f32ToBase64(L.w) });
    tensors.push({ shape: [1, L.outDim], data: f32ToBase64(L.b) });
  }
  return { schema: MODEL_SCHEMA, id: modelId(net), spec: net.spec, meta: { ...meta }, tensors };
}

const MAX_PARAMS = 5_000_000;

export function loadModel(file: ModelFile, expectId?: string): Mlp {
  if (!file || file.schema !== MODEL_SCHEMA) throw new Error('unsupported model schema');
  const spec = file.spec;
  const dims = [spec.inputs, ...spec.hidden, spec.outputs];
  if (dims.some((d) => !Number.isInteger(d) || d < 1 || d > 4096)) throw new Error('model dimensions out of range');
  const net = new Mlp(spec, 'load');
  if (net.paramCount() > MAX_PARAMS) throw new Error('model too large');
  if (file.tensors.length !== net.layers.length * 2) throw new Error('tensor count mismatch');
  net.layers.forEach((L, i) => {
    const tw = file.tensors[2 * i]!;
    const tb = file.tensors[2 * i + 1]!;
    if (!Array.isArray(tw.shape) || tw.shape.length !== 2 || tw.shape[0] !== L.outDim || tw.shape[1] !== L.inDim ||
        !Array.isArray(tb.shape) || tb.shape.length !== 2 || tb.shape[0] !== 1 || tb.shape[1] !== L.outDim) {
      throw new Error(`layer ${i} shape mismatch`);
    }
    L.w.set(base64ToF32(tw.data, L.w.length));
    L.b.set(base64ToF32(tb.data, L.b.length));
  });
  const id = modelId(net);
  if (id !== file.id) throw new Error(`model id mismatch: file says ${file.id.slice(0, 12)}, content is ${id.slice(0, 12)}`);
  if (expectId !== undefined && id !== expectId) throw new Error(`expected model ${expectId.slice(0, 12)}, got ${id.slice(0, 12)}`);
  return net;
}

export interface OptimizerFile {
  cfg: AdamConfig;
  t: number;
  m: string[];
  v: string[];
}

export function saveOptimizer(opt: Adam): OptimizerFile {
  return { cfg: opt.cfg, t: opt.state.t, m: opt.state.m.map(f32ToBase64), v: opt.state.v.map(f32ToBase64) };
}

export function loadOptimizer(net: Mlp, f: OptimizerFile): Adam {
  const opt = new Adam(net, f.cfg);
  const ps = net.params();
  if (f.m.length !== ps.length || f.v.length !== ps.length) throw new Error('optimizer shape mismatch');
  const st: AdamState = {
    t: f.t,
    m: ps.map((x, i) => base64ToF32(f.m[i]!, x.p.length)),
    v: ps.map((x, i) => base64ToF32(f.v[i]!, x.p.length)),
  };
  opt.state = st;
  return opt;
}
