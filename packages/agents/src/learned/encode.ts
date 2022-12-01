// Observation encoder for the value network.
//
// All features are relative to the viewer: seat slot 0 is the viewer, slot k
// is the k-th seat after it in turn order. Money is scaled by the starting
// cash so boards with different economies share a scale. The layout is
// versioned; a model records the encoder version it was trained with and
// refuses to load against a different one.

import type { Observation, Seat } from '@deedline/engine';
import { BANK, propertyDef } from '@deedline/engine';
import type { Econ } from '../analysis/econ.ts';
import { exposure, incomePerRound, liquidation, netWorthObs } from '../analysis/econ.ts';
import { DEFAULT_VALUATION, positionValue } from '../valuation.ts';

export const ENCODER_VERSION = 'enc-2';
export const SLOTS = 6;
const FRAME_KINDS = ['turn-pre', 'turn-post', 'buy', 'auction', 'debt', 'shortage', 'place', 'transferFee', 'other'] as const;
const PER_SEAT = 18;
const PER_PROP = 2 + (SLOTS + 1);
const FRAME_EXTRA = 12;

export function encoderSize(e: Econ): number {
  const props = e.b.properties.length;
  const groups = e.b.groupIds.length;
  return 4 + FRAME_KINDS.length + SLOTS * PER_SEAT + props * PER_PROP + groups * (SLOTS + 1) + FRAME_EXTRA;
}

/** Seats in viewer-relative order; missing slots are -1. */
export function slotOrder(obs: Observation, viewer: Seat): Seat[] {
  const n = obs.players.length;
  const order = obs.order.length === n ? obs.order : obs.players.map((p) => p.seat);
  const start = order.indexOf(viewer);
  const out: Seat[] = [];
  for (let k = 0; k < SLOTS; k++) out.push(k < n ? order[(start + k) % n]! : -1);
  return out;
}

const clip = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);

export function encode(e: Econ, obs: Observation, viewer: Seat, out?: Float32Array): Float32Array {
  const D = encoderSize(e);
  const x = out ?? new Float32Array(D);
  x.fill(0);
  const scale = e.ctx.r.startingCash;
  const slots = slotOrder(obs, viewer);
  const slotOf = new Map<Seat, number>();
  slots.forEach((s, k) => s >= 0 && slotOf.set(s, k));
  let o = 0;

  const alive = obs.players.filter((p) => !p.bankrupt).length;
  x[o++] = clip(obs.turn / 200, 0, 3);
  x[o++] = alive / SLOTS;
  x[o++] = obs.bank.houses / e.ctx.r.stock.houses;
  x[o++] = obs.bank.hotels / e.ctx.r.stock.hotels;

  const top = obs.stack[obs.stack.length - 1];
  let fk: (typeof FRAME_KINDS)[number] = 'other';
  if (top?.k === 'turn') fk = top.step === 'pre' ? 'turn-pre' : 'turn-post';
  else if (top && (FRAME_KINDS as readonly string[]).includes(top.k)) fk = top.k as (typeof FRAME_KINDS)[number];
  x[o + FRAME_KINDS.indexOf(fk)] = 1;
  o += FRAME_KINDS.length;

  const pv = slots.map((seat) => (seat >= 0 && !obs.players[seat]!.bankrupt ? positionValue(e, obs, seat, DEFAULT_VALUATION) : 0));
  const pvTotal = Math.max(1, pv.reduce((a, b) => a + b, 0));
  for (let k = 0; k < SLOTS; k++) {
    const seat = slots[k]!;
    if (seat < 0) {
      o += PER_SEAT;
      continue;
    }
    const p = obs.players[seat]!;
    x[o] = 1;
    x[o + 1] = p.bankrupt ? 0 : 1;
    if (!p.bankrupt) {
      const ex = exposure(e, obs, seat);
      x[o + 2] = obs.active === seat ? 1 : 0;
      x[o + 3] = clip(p.cash / scale, 0, 5);
      x[o + 4] = Math.log1p(p.cash) / 8;
      x[o + 5] = clip(netWorthObs(e, obs, seat) / (2 * scale), 0, 5);
      x[o + 6] = clip(liquidation(e, obs, seat) / (2 * scale), 0, 5);
      x[o + 7] = p.inJail ? 1 : 0;
      x[o + 8] = p.jailAttempts / 3;
      x[o + 9] = p.cards.length / 2;
      x[o + 10] = clip(incomePerRound(e, obs, seat) / (scale / 3), 0, 5);
      x[o + 11] = clip(ex.expected / (scale / 5), 0, 5);
      x[o + 12] = clip(ex.worst / scale, 0, 3);
      let sets = 0;
      for (const g of e.b.groupIds) if (e.b.groupStreets.get(g)!.every((j) => obs.props[j]!.owner === seat)) sets++;
      x[o + 13] = sets / 4;
      let deeds = 0;
      let levels = 0;
      for (const i of e.b.properties) {
        const pr = obs.props[i]!;
        if (pr.owner === seat) {
          deeds++;
          levels += pr.level;
        }
      }
      x[o + 14] = deeds / e.b.properties.length;
      x[o + 15] = levels / 40;
      // Hand-built position value as an input: the network learns how far to
      // trust it and what it misses.
      x[o + 16] = (pv[k] ?? 0) / pvTotal;
      x[o + 17] = Math.log1p(pv[k] ?? 0) / 10;
    }
    o += PER_SEAT;
  }

  for (const i of e.b.properties) {
    const pr = obs.props[i]!;
    const def = propertyDef(e.b, i);
    x[o] = pr.mortgaged ? 1 : 0;
    x[o + 1] = def.kind === 'street' ? pr.level / 5 : 0;
    const slot = pr.owner === BANK ? 0 : 1 + (slotOf.get(pr.owner) ?? 0);
    x[o + 2 + slot] = 1;
    o += PER_PROP;
  }

  for (const g of e.b.groupIds) {
    const members = e.b.groupStreets.get(g)!;
    const counts = new Array<number>(SLOTS).fill(0);
    let built = 0;
    for (const j of members) {
      const pr = obs.props[j]!;
      if (pr.level > 0) built = 1;
      if (pr.owner !== BANK) {
        const k = slotOf.get(pr.owner);
        if (k !== undefined) counts[k]! += 1;
      }
    }
    for (let k = 0; k < SLOTS; k++) x[o + k] = counts[k]! / members.length;
    x[o + SLOTS] = built;
    o += SLOTS + 1;
  }

  // Frame details: auction price and leader, debt size, buy price.
  if (top?.k === 'auction') {
    x[o] = clip(top.high / scale, 0, 3);
    const lk = top.leader === BANK ? -1 : (slotOf.get(top.leader) ?? -1);
    if (lk >= 0) x[o + 1 + lk] = 1;
    x[o + 7] = top.item.kind === 'deed' ? clip(propertyDef(e.b, top.item.space).price / scale, 0, 1) : 0.1;
  } else if (top?.k === 'debt') {
    x[o + 8] = clip(top.amount / scale, 0, 3);
    x[o + 9] = top.debtor === viewer ? 1 : 0;
  } else if (top?.k === 'buy') {
    x[o + 10] = clip(propertyDef(e.b, top.space).price / scale, 0, 1);
    x[o + 11] = top.seat === viewer ? 1 : 0;
  }
  o += FRAME_EXTRA;
  if (o !== D) throw new Error(`encoder wrote ${o} features, expected ${D}`);
  return x;
}

/** Mask of slots that can still win: present and solvent. */
export function slotMask(obs: Observation, viewer: Seat): Float32Array {
  const m = new Float32Array(SLOTS);
  slotOrder(obs, viewer).forEach((s, k) => {
    if (s >= 0 && !obs.players[s]!.bankrupt) m[k] = 1;
  });
  return m;
}
