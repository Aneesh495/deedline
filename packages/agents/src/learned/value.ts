// Value model: a network that maps an encoded observation to a probability
// over seat slots of who wins. Bankrupt and missing slots are masked out.
// A finished game is evaluated exactly instead of by the network.

import type { Observation, Seat } from '@deedline/engine';
import type { Mlp } from '@deedline/nn';
import { softmaxMasked } from '@deedline/nn';
import type { Econ } from '../analysis/econ.ts';
import { ENCODER_VERSION, SLOTS, encode, encoderSize, slotMask, slotOrder } from './encode.ts';

export interface ValueModel {
  readonly id: string;
  /** Win probability per viewer-relative slot. */
  probs(e: Econ, obs: Observation, viewer: Seat): number[];
  /** Encoded features of the last call, for training records. */
  lastFeatures(): Float32Array;
}

export class NetValue implements ValueModel {
  readonly id: string;
  readonly net: Mlp;
  private buf: Float32Array | null = null;
  private out = new Float64Array(SLOTS);
  calls = 0;

  constructor(net: Mlp, id: string) {
    this.net = net;
    this.id = id;
  }

  static check(e: Econ, net: Mlp, encoderVersion: string): void {
    if (encoderVersion !== ENCODER_VERSION) throw new Error(`model trained with ${encoderVersion}, runtime encoder is ${ENCODER_VERSION}`);
    if (net.spec.inputs !== encoderSize(e)) throw new Error(`model expects ${net.spec.inputs} inputs, encoder produces ${encoderSize(e)}`);
    if (net.spec.outputs !== SLOTS) throw new Error('model must output one logit per slot');
  }

  probs(e: Econ, obs: Observation, viewer: Seat): number[] {
    const mask = slotMask(obs, viewer);
    if (obs.status === 'finished' && obs.winner !== null) {
      const slots = slotOrder(obs, viewer);
      return slots.map((s) => (s === obs.winner ? 1 : 0));
    }
    this.buf = encode(e, obs, viewer, this.buf ?? undefined);
    this.net.predictInto(this.buf, this.out);
    this.calls++;
    return softmaxMasked(this.out, mask);
  }

  lastFeatures(): Float32Array {
    if (!this.buf) throw new Error('no features computed yet');
    return Float32Array.from(this.buf);
  }
}
