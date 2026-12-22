import { describe, expect, it } from 'vitest';
import { Rng } from '@deedline/engine';
import { Adam, Mlp, loadModel, loadOptimizer, maskedSoftmaxXent, modelId, saveModel, saveOptimizer, softmaxMasked } from '../src/index.ts';

function lossOf(net: Mlp, x: Float32Array, t: Float32Array, m: Float32Array, batch: number, k: number): number {
  const out = net.forward(x, batch);
  return maskedSoftmaxXent(out, t, m, batch, k, new Float32Array(out.length));
}

describe('mlp', () => {
  const spec = { inputs: 7, hidden: [6, 5], outputs: 4, hiddenAct: 'tanh' as const };

  it('backward matches central finite differences', () => {
    const net = new Mlp(spec, 'gc');
    const rng = new Rng('gc-data');
    const batch = 3;
    const x = Float32Array.from({ length: batch * 7 }, () => rng.normal());
    const t = new Float32Array(batch * 4);
    const m = new Float32Array(batch * 4).fill(1);
    for (let n = 0; n < batch; n++) t[n * 4 + (n % 3)] = 1;
    m[3] = 0; // one masked slot
    const out = net.forward(x, batch);
    const d = new Float32Array(out.length);
    maskedSoftmaxXent(out, t, m, batch, 4, d);
    net.zeroGrad();
    net.backward(d);
    let checked = 0;
    for (const { p, g } of net.params()) {
      for (let i = 0; i < p.length; i += 3) {
        const old = p[i]!;
        const h = 1e-2;
        p[i] = old + h;
        const lp = lossOf(net, x, t, m, batch, 4);
        p[i] = old - h;
        const lm = lossOf(net, x, t, m, batch, 4);
        p[i] = old;
        const num = (lp - lm) / (2 * h);
        expect(Math.abs(num - g[i]!)).toBeLessThan(2e-3 + 2e-2 * Math.abs(num));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('single-sample predict equals the batched forward pass', () => {
    const net = new Mlp({ ...spec, hiddenAct: 'relu' }, 'eq');
    const rng = new Rng('eq');
    const x = Float32Array.from({ length: 7 }, () => rng.normal());
    const a = net.predict(x);
    const b = net.forward(x, 1);
    for (let i = 0; i < 4; i++) expect(a[i]).toBeCloseTo(b[i]!, 5);
  });

  it('learns a separable toy problem and parameters change', () => {
    const net = new Mlp({ inputs: 2, hidden: [8], outputs: 2, hiddenAct: 'tanh' }, 'toy');
    const before = Float32Array.from(net.layers[0]!.w);
    const opt = new Adam(net, { lr: 0.05 });
    const rng = new Rng('toy-data');
    let last = Infinity;
    for (let epoch = 0; epoch < 200; epoch++) {
      const batch = 32;
      const x = new Float32Array(batch * 2);
      const t = new Float32Array(batch * 2);
      for (let n = 0; n < batch; n++) {
        const a = rng.normal();
        const b = rng.normal();
        x[2 * n] = a;
        x[2 * n + 1] = b;
        t[2 * n + (a + b > 0 ? 0 : 1)] = 1;
      }
      const out = net.forward(x, batch);
      const d = new Float32Array(out.length);
      last = maskedSoftmaxXent(out, t, new Float32Array(batch * 2).fill(1), batch, 2, d);
      net.zeroGrad();
      net.backward(d);
      opt.step();
    }
    expect(last).toBeLessThan(0.2);
    expect(net.layers[0]!.w.some((w, i) => w !== before[i])).toBe(true);
  });

  it('serializes with a content id and rejects tampering', () => {
    const net = new Mlp(spec, 'ser');
    const f = saveModel(net, { run: 'test' });
    const back = loadModel(JSON.parse(JSON.stringify(f)));
    expect(modelId(back)).toBe(f.id);
    const bad = JSON.parse(JSON.stringify(f));
    bad.tensors[0].data = saveModel(new Mlp(spec, 'other'), {}).tensors[0]!.data;
    expect(() => loadModel(bad)).toThrow(/id mismatch/);
    expect(() => loadModel(f, 'f'.repeat(64))).toThrow(/expected model/);
  });

  it('rejects inconsistent serialized tensor shape metadata', () => {
    const good = saveModel(new Mlp({ inputs: 3, hidden: [4], outputs: 2, hiddenAct: 'tanh' }, 'shape'), {});
    expect(modelId(loadModel(good))).toBe(good.id);
    for (const [index, shape] of [[0, [4, 3, 1]], [1, [2, 4]], [1, [1, 4, 1]]] as const) {
      const bad = structuredClone(good);
      bad.tensors[index]!.shape = [...shape] as unknown as [number, number];
      expect(() => loadModel(bad)).toThrow(/shape mismatch/);
    }
  });

  it('optimizer state round-trips so resumed training is identical', () => {
    const mk = () => new Mlp({ inputs: 3, hidden: [4], outputs: 2, hiddenAct: 'tanh' }, 'resume');
    const train = (net: Mlp, opt: Adam, steps: number, seed: string) => {
      const rng = new Rng(seed);
      for (let s = 0; s < steps; s++) {
        const x = Float32Array.from({ length: 6 }, () => rng.normal());
        const out = net.forward(x, 2);
        const d = new Float32Array(4);
        maskedSoftmaxXent(out, Float32Array.from([1, 0, 0, 1]), new Float32Array(4).fill(1), 2, 2, d);
        net.zeroGrad();
        net.backward(d);
        opt.step();
      }
    };
    const a = mk();
    const oa = new Adam(a);
    train(a, oa, 10, 'r1');
    train(a, oa, 10, 'r2');
    const b = mk();
    const ob = new Adam(b);
    train(b, ob, 10, 'r1');
    const saved = JSON.parse(JSON.stringify({ m: saveModel(b, {}), o: saveOptimizer(ob) }));
    const c = loadModel(saved.m);
    const oc = loadOptimizer(c, saved.o);
    train(c, oc, 10, 'r2');
    expect(modelId(c)).toBe(modelId(a));
  });

  it('masked softmax ignores masked slots', () => {
    const p = softmaxMasked([1, 2, 100, 0], [1, 1, 0, 1]);
    expect(p[2]).toBe(0);
    expect(p[0]! + p[1]! + p[3]!).toBeCloseTo(1, 10);
  });
});
