// Integrated walkthrough on the real server and the built web client.
//
// Three people play in three browser pages. The script makes the on-screen
// choices that matter (declining a deed, bidding, mortgaging, building into
// a shortage, proposing and accepting a trade of a mortgaged deed, declaring
// bankruptcy to a creditor) through the UI, and uses the same WebSocket
// protocol as the client for routine rolls between those moments. At the
// end the room's published journal, the revealed seed, captured client
// messages and the on-screen final ledger are written for the verifier.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Action, Observation, StreetDef } from '../packages/engine/src/index.ts';
import { BANK, HARBOR, CLASSIC_2025, makeContext, propertyDef } from '../packages/engine/src/index.ts';
import { SeatDriver, top } from './driver.ts';
import { sendWithBackoff } from './rate-limit.ts';

const ctx = makeContext(HARBOR, CLASSIC_2025);
const OUT = resolve(process.env.EVIDENCE_DIR ?? 'runs/e2e-latest');
const SHOTS = join(OUT, 'live', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const shots: string[] = [];

async function shot(page: Page, name: string): Promise<void> {
  const rel = join('live', 'screenshots', `${name}.png`);
  await page.screenshot({ path: join(OUT, rel), fullPage: false });
  shots.push(rel);
}

async function asPlayer(page: Page, name: string): Promise<void> {
  await page.addInitScript((n) => localStorage.setItem('deedline.prefs.v1', JSON.stringify({ name: n, lowMotion: true, sound: false })), name);
}

function tokenOf(page: Page, room: string): Promise<string> {
  return page.evaluate((r) => JSON.parse(localStorage.getItem('deedline.tokens.v1') ?? '{}')[r].token as string, room);
}

interface Captured {
  viewer: number;
  seq: number;
  obs: Observation;
}

/** Record state messages the browser itself receives; the seat comes from the welcome frame. */
function captureFrames(page: Page, sink: Captured[], every: number): void {
  page.on('websocket', (ws) => {
    let viewer = -1;
    ws.on('framereceived', (f) => {
      const m = JSON.parse(String(f.payload));
      if (m.t === 'welcome') viewer = m.seat ?? -1;
      if (m.t !== 'state') return;
      const keep = m.seq % every === 0 || m.events.some((e: { e: string }) => ['auctionStart', 'bid', 'shortage', 'trade', 'bankrupt', 'gameOver', 'place'].includes(e.e));
      if (keep && sink.length < 1500) sink.push({ viewer, seq: m.seq, obs: m.obs });
    });
  });
}

test('invite-only room through auction, shortage, mortgaged trade and creditor bankruptcy', async ({ browser, request, baseURL }) => {
  test.setTimeout(14 * 60_000);
  const pages: Page[] = [];
  const names = ['Ana', 'Ben', 'Cy'];
  for (const n of names) {
    const c = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const p = await c.newPage();
    await asPlayer(p, n);
    pages.push(p);
  }
  const [A, B, C] = pages as [Page, Page, Page];
  const frames: Captured[] = [];
  for (const p of pages) captureFrames(p, frames, 9);

  // Host creates a private room from the home screen.
  await A.goto('/');
  await shot(A, '01-home');
  await A.getByRole('button', { name: 'Create a private room' }).click();
  await A.waitForURL(/\/r\/[a-z0-9]+\?invite=/);
  const url = new URL(A.url());
  const room = url.pathname.split('/')[2]!;
  const invite = url.searchParams.get('invite')!;
  const noCode = await request.post(`/api/rooms/${room}/join`, { data: { name: 'Intruder' } });
  const wrongCode = await request.post(`/api/rooms/${room}/join`, { data: { name: 'Intruder', invite: 'nope' } });
  const inviteRejectedWithoutCode = noCode.status() === 403 && wrongCode.status() === 403;
  expect(inviteRejectedWithoutCode).toBe(true);

  // Friends open the invite link.
  for (const p of [B, C]) await p.goto(`/r/${room}?invite=${invite}`);
  await expect(A.getByText('Ben')).toBeVisible();
  await expect(A.getByText('Cy')).toBeVisible();
  await A.getByLabel('Seconds per decision (0 = no timer)').fill('0');
  await shot(A, '02-lobby-invite');
  await A.getByRole('button', { name: 'Start game' }).click();
  await expect(A.locator('.board')).toBeVisible();

  const drivers: SeatDriver[] = [];
  const ws = baseURL!.replace('http', 'ws');
  for (const p of pages) {
    const d = new SeatDriver(ws, room, await tokenOf(p, room));
    await d.open();
    drivers.push(d);
  }
  const seatOf = drivers.map((d) => d.seat!);
  const pageOf = (seat: number) => pages[seatOf.indexOf(seat)]!;
  const [sA, sB, sC] = seatOf as [number, number, number];

  const trace: string[] = [];
  const flags = { auction: false, consolidated: false, mortgagedTrade: false, shortage: false, shortageAuction: false, bankruptcy: false };
  let targets: { a: number[]; b: number[] } | null = null;
  let buildPhase = false;
  let noTradeTurn = -1;

  const obsNow = () => drivers[0]!.last!.obs;
  const legalOf = (seat: number) => drivers[seatOf.indexOf(seat)]!.last!.legal!;
  const send = async (seat: number, a: Action) => {
    const d = drivers[seatOf.indexOf(seat)]!;
    const before = drivers[0]!.last!.seq;
    const seen = d.last?.seq ?? null;
    const r = await sendWithBackoff(() => d.send(a), () => d.last?.seq ?? null);
    if (r.ok) await drivers[0]!.next(before);
    else {
      // Keep only the protocol error identifier and counters, never a token,
      // message payload, or server error text in the published CI artifact.
      const code = r.code && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(r.code) ? r.code : 'unknown';
      trace.push(`reject ${code} action=${a.t} seat=${seat} sentSeq=${seen ?? 'none'} latestSeq=${obsNow().seq}`);
      if (trace.length > 400) trace.splice(0, 100);
    }
    return r.ok;
  };
  const syncPages = async () => {
    const seq = obsNow().seq;
    for (const p of pages) await p.waitForFunction((s) => document.body.dataset.seq === undefined || Number(document.body.dataset.seq) >= s, seq, { timeout: 3000 }).catch(() => { });
  };

  /**
   * Building targets: the four cheapest color sets (11 streets, 44 houses of
   * capacity against a stock of 32) once players own all of them; after a
   * long wait, whichever cheap sets are wholly owned.
   */
  const pickTargets = (obs: Observation) => {
    const all = ctx.b.groupIds
      .map((g) => ({ g, list: ctx.b.groupStreets.get(g)!, cost: (propertyDef(ctx.b, ctx.b.groupStreets.get(g)![0]!) as StreetDef).houseCost, price: (propertyDef(ctx.b, ctx.b.groupStreets.get(g)![0]!) as StreetDef).price }))
      .sort((x, y) => x.cost - y.cost || x.price - y.price);
    const owned = (x: (typeof all)[number]) => x.list.every((i) => obs.props[i]!.owner !== BANK && obs.props[i]!.level === 0);
    const cheapest = all.slice(0, 4);
    const groups = cheapest.every(owned) ? cheapest : rounds() > 45 ? all.filter(owned) : [];
    const a: number[] = [];
    const b: number[] = [];
    for (const x of groups) {
      if (a.length < 5) a.push(...x.list);
      else if (b.length < 5) b.push(...x.list);
    }
    return a.length + b.length >= 10 && b.length >= 3 ? { a, b } : null;
  };

  const rounds = () => obsNow().turn / 3;

  for (let guard = 0; guard < 20_000 && !drivers.some((d) => d.over); guard++) {
    const obs = obsNow();
    if (obs.status === 'finished' || obs.status === 'capped') break;
    const f = top(obs);
    if (!f) {
      await drivers[0]!.next(obs.seq, 500);
      continue;
    }

    // Consolidation and trades happen in a turn frame before the active seat
    // rolls. A rejected proposal (per-turn limit, an offer already open)
    // ends trading for this turn so the game always moves on.
    if (f.k === 'turn' && f.step === 'pre' && !f.rolled && noTradeTurn !== obs.turn) {
      if (!flags.consolidated && rounds() > 12) targets = targets ?? pickTargets(obs);
      if (!flags.consolidated && targets) {
        let moved = false;
        for (const [owner, list] of [
          [sA, targets.a],
          [sB, targets.b],
        ] as const) {
          for (const i of list) {
            const holder = obs.props[i]!.owner;
            if (holder === owner) continue;
            moved = await proposeAndAccept(holder, owner, { cash: 0, spaces: [i], cards: [] }, { cash: 0, spaces: [], cards: [] });
            if (moved || noTradeTurn === obs.turn) break;
          }
          if (moved || noTradeTurn === obs.turn) break;
        }
        if (moved || noTradeTurn === obs.turn) continue;
        flags.consolidated = true;
      }
      if (flags.consolidated) {
        // Lift any mortgage in a target set so it can be built.
        for (const seat of [sA, sB]) {
          const l = legalOf(seat);
          const lift = l.unmortgage.find((i) => [...targets!.a, ...targets!.b].includes(i));
          if (lift !== undefined && (await send(seat, { t: 'unmortgage', space: lift }))) continue;
        }
        // C passes its cash to A and B by paying for a deed, then returning it.
        if (obs.players[sC]!.cash > 600 && !obs.players[sC]!.bankrupt) {
          const spare = obs.players[sC]!.cash - 250;
          // The poorer of the two builders receives the cash.
          const to = obs.players[sA]!.cash <= obs.players[sB]!.cash ? sA : sB;
          const deed = ctx.b.properties.find((i) => obs.props[i]!.owner === to && ![...targets!.a, ...targets!.b].includes(i) && obs.props[i]!.level === 0 && !ctx.b.groupStreets.get(ctx.b.groupOf[i] ?? '')?.some((j) => obs.props[j]!.level > 0));
          if (deed !== undefined) {
            await proposeAndAccept(sC, to, { cash: spare, spaces: [], cards: [] }, { cash: 0, spaces: [deed], cards: [] });
            await proposeAndAccept(sC, to, { cash: 0, spaces: [deed], cards: [] }, { cash: 0, spaces: [], cards: [] });
            continue;
          }
        }
        // C gives away any deed it still holds.
        const cDeed = ctx.b.properties.find((i) => obs.props[i]!.owner === sC && !ctx.b.groupStreets.get(ctx.b.groupOf[i] ?? '')?.some((j) => obs.props[j]!.level > 0));
        if (cDeed !== undefined && !obs.players[sC]!.bankrupt) {
          if (await proposeAndAccept(sC, sB, { cash: 0, spaces: [cDeed], cards: [] }, { cash: 0, spaces: [], cards: [] })) continue;
        }
        if (!flags.mortgagedTrade && (await mortgagedTradeViaUi())) {
          flags.mortgagedTrade = true;
          continue;
        }
        // Save up first so that both builders' demand together exceeds the
        // bank's 32 houses; then build evenly and let the engine detect the shortage.
        const ready = buildPhase || (obs.players[sA]!.cash >= 1100 && obs.players[sB]!.cash >= 1300) || rounds() > 90;
        if (ready) buildPhase = true;
        let built = false;
        for (const seat of buildPhase ? [sA, sB] : []) {
          const l = legalOf(seat);
          const cash = obsNow().players[seat]!.cash;
          const b = l.build.find((i) => (propertyDef(ctx.b, i) as StreetDef).houseCost + 120 <= cash);
          if (b !== undefined && (await send(seat, { t: 'build', space: b }))) {
            built = true;
            break;
          }
        }
        if (built) continue;
      }
    }

    // Required decisions.
    const pending = decisionSeat(obs);
    if (pending === null) {
      trace.push(`seq ${obs.seq} ${f.k}: nobody pending`);
      await drivers[0]!.next(obs.seq, 300);
      continue;
    }
    const a = await decide(pending, obs);
    let ok = false;
    if (a) ok = await send(pending, a);
    else await drivers[0]!.next(obs.seq, 300);
    trace.push(`seq ${obs.seq} turn ${obs.turn} ${f.k} seat ${pending} ${a ? JSON.stringify(a) : 'ui/none'} ${a ? (ok ? 'ok' : 'rejected') : ''}`);
    if (trace.length > 400) trace.splice(0, 100);
    if (obs.turn > 3 * 260 && !obs.players[sB]!.bankrupt && !obs.players[sA]!.bankrupt && obs.players[sC]!.bankrupt) {
      // Long two-player endgame: Ben leaves through the UI so the game ends.
      await syncPages();
      const P = pageOf(sB);
      await P.getByRole('button', { name: 'Leave game' }).click();
      await P.getByRole('button', { name: 'Leave game' }).last().click();
      await drivers[0]!.next(obs.seq, 3000);
    }
  }

  async function proposeAndAccept(from: number, to: number, give: { cash: number; spaces: number[]; cards: string[] }, take: { cash: number; spaces: number[]; cards: string[] }): Promise<boolean> {
    const seq = obsNow().seq;
    const sent = await send(from, { t: 'propose', to, give, take });
    trace.push(`seq ${seq} propose ${from}->${to} give ${JSON.stringify(give)} take ${JSON.stringify(take)} ${sent ? 'ok' : 'rejected'}`);
    if (!sent) {
      noTradeTurn = obsNow().turn;
      return false;
    }
    await drivers[seatOf.indexOf(to)]!.next(seq);
    const offer = drivers[seatOf.indexOf(to)]!.last!.obs.offers.find((o) => o.from === from && o.to === to);
    if (!offer) return false;
    return send(to, { t: 'respond', offer: offer.id, accept: true });
  }

  function decisionSeat(obs: Observation): number | null {
    for (const d of drivers) {
      const l = d.last!.legal;
      if (l && (l.mustAct || l.respond.length)) return d.seat;
    }
    void obs;
    return null;
  }

  async function mortgagedTradeViaUi(): Promise<boolean> {
    const obs = obsNow();
    const all = [...targets!.a, ...targets!.b];
    const deed = ctx.b.properties.find((i) => obs.props[i]!.owner === sA && !all.includes(i) && !ctx.b.groupStreets.get(ctx.b.groupOf[i] ?? '')?.some((j) => obs.props[j]!.level > 0));
    // The deal builder only enables Send for a legal offer: skip this turn if
    // Ana has used her proposals or an offer to Ben is already open.
    const me = obs.players[sA]!;
    if (deed === undefined || me.proposals >= obs.options.proposalCap || obs.offers.length >= obs.options.maxOpenOffers || me.cash < 0) return false;
    const name = ctx.b.config.spaces[deed]!.name;
    await syncPages();
    if (!obs.props[deed]!.mortgaged) {
      await A.getByRole('button', { name: /^My deeds/ }).click();
      await shot(A, '05-my-deeds');
      await A.locator('.deed-row', { hasText: name }).getByRole('button', { name: /^Mortgage for/ }).click();
      await A.keyboard.press('Escape');
      await drivers[0]!.next(obs.seq);
    }
    await A.getByRole('button', { name: /^Propose trade/ }).click();
    const sheet = A.getByRole('dialog', { name: 'Propose a trade' });
    await sheet.getByRole('combobox').selectOption(String(sB));
    await sheet.locator('.picker label', { hasText: name }).first().locator('input').check();
    await sheet.getByLabel('You get Cash').fill('10');
    await shot(A, '06-deal-builder');
    await sheet.getByRole('button', { name: 'Send offer' }).click();
    await sheet.getByRole('button', { name: 'OK' }).click();
    await expect(B.getByText('Offer from Ana')).toBeVisible();
    await B.locator('.offer.in').getByRole('button', { name: 'Accept' }).click();
    await shot(B, '07-accept-summary');
    const seq = obsNow().seq;
    await B.locator('.offer.in').getByRole('button', { name: 'OK' }).click();
    await drivers[0]!.next(seq);
    expect(obsNow().props[deed]!.owner).toBe(sB);
    expect(obsNow().props[deed]!.mortgaged).toBe(true);
    return true;
  }

  /** Policy for each required decision; milestone decisions go through the UI. */
  async function decide(seat: number, obs: Observation): Promise<Action | null> {
    const l = legalOf(seat);
    const me = obs.players[seat]!;
    const f = top(obs)!;
    const has = (t: Action['t']) => l.simple.find((x) => x.t === t);
    if (l.respond.length) return { t: 'respond', offer: l.respond[0]!, accept: false };
    switch (f.k) {
      case 'orderRoll':
        return has('rollOrder') ?? null;
      case 'turn':
        if (has('payJailFine') && me.cash > 400) return has('payJailFine')!;
        return has('roll') ?? has('endTurn') ?? null;
      case 'buy': {
        const price = propertyDef(ctx.b, f.space).price;
        if (!flags.auction && seat === sB) {
          // Milestone: Ben declines on screen and Ana bids on screen.
          await syncPages();
          await B.getByRole('button', { name: /Decline \(auction\)/ }).click();
          await drivers[0]!.next(obs.seq);
          await syncPages();
          await expect(A.getByRole('button', { name: /^Bid / }).first()).toBeEnabled();
          await shot(A, '03-auction');
          const s2 = obsNow().seq;
          await A.getByRole('button', { name: /^Bid / }).first().click();
          await drivers[0]!.next(s2);
          flags.auction = true;
          return null;
        }
        return me.cash - price >= 50 ? { t: 'buy' } : { t: 'decline' };
      }
      case 'auction': {
        if (!l.bid) return has('pass') ?? null;
        if (f.reason === 'shortage') {
          flags.shortageAuction = true;
          // The seat that has won fewer units bids the minimum; the other passes.
          const lead = f.leader;
          if (lead === -1 && seat === sA && me.cash > l.bid.min + 120) return { t: 'bid', amount: l.bid.min };
          if (lead !== -1 && lead !== seat && me.cash > l.bid.min + 120 && f.bids < 3) return { t: 'bid', amount: l.bid.min };
          return has('pass') ?? null;
        }
        if (f.leader === -1 && me.cash > 300 && seat !== sC) return { t: 'bid', amount: l.bid.min };
        return has('pass') ?? null;
      }
      case 'shortage': {
        if (!l.declare) return null;
        if (!flags.shortage && seat === sA) {
          await syncPages();
          await expect(A.getByText('Houses are scarce')).toBeVisible();
          await shot(A, '04-house-shortage');
          const s2 = obsNow().seq;
          await A.getByRole('button', { name: /^Declare / }).last().click();
          await drivers[0]!.next(s2);
          flags.shortage = true;
          return null;
        }
        return { t: 'declare', count: l.declare.max };
      }
      case 'place':
        return l.place.length ? { t: 'place', space: l.place[0]! } : null;
      case 'debt': {
        if (has('payDebt')) return has('payDebt')!;
        if (has('bankrupt')) {
          if (!flags.bankruptcy && f.creditor >= 0) {
            const P = pageOf(seat);
            await syncPages();
            await expect(P.getByRole('button', { name: 'Declare bankruptcy' })).toBeEnabled();
            await shot(P, '08-debt-bankruptcy');
            const s2 = obsNow().seq;
            await P.getByRole('button', { name: 'Declare bankruptcy' }).click();
            await drivers[0]!.next(s2);
            flags.bankruptcy = true;
            return null;
          }
          return has('bankrupt')!;
        }
        if (l.mortgage.length) return { t: 'mortgage', space: l.mortgage[0]! };
        if (l.sell.length) return { t: 'sell', space: l.sell[0]! };
        if (l.sellGroups.length) return { t: 'sellGroup', group: l.sellGroups[0]!.group, levels: new Array<number>(l.sellGroups[0]!.size).fill(0) };
        return null;
      }
      case 'transferFee':
        return l.fee.length ? { t: 'feeChoice', space: l.fee[0]!, unmortgage: false } : null;
      default:
        return null;
    }
  }

  const final = obsNow();
  mkdirSync(join(OUT, 'live'), { recursive: true });
  writeFileSync(join(OUT, 'live', 'driver-trace.txt'), `${JSON.stringify(flags)}\nturn ${final.turn} status ${final.status}\n${trace.join('\n')}\n`);
  expect(final.status).toBe('finished');
  await A.waitForTimeout(500);
  await shot(A, '09-game-over');
  for (const k of ['auction', 'shortage', 'shortageAuction', 'mortgagedTrade', 'bankruptcy'] as const) expect(flags[k], k).toBe(true);

  // The on-screen ledger: cash per player as shown, and the bank line.
  const shownCash = await A.locator('.players .player .cash').allInnerTexts();
  const bankLine = await A.locator('.players .bank').first().innerText();
  const [houses, hotels] = (bankLine.match(/\d+/g) ?? []).map(Number);

  const rep = await (await request.get(`/api/replays/${room}`)).json();
  await A.getByRole('link', { name: 'Replay' }).click();
  await expect(A.getByText(/Seed commitment verified/)).toBeVisible();
  await shot(A, '10-replay-verified');

  const walkthrough = {
    schema: 'deedline.walkthrough/1',
    roomId: room,
    privacy: 'invite',
    inviteRejectedWithoutCode,
    board: rep.board,
    rules: rep.rules,
    header: rep.header,
    entries: rep.entries,
    reveal: rep.reveal,
    claims: {
      winner: final.winner,
      cash: final.players.map((p) => p.cash),
      bankHouses: houses,
      bankHotels: hotels,
      paidOut: final.bank.paidOut,
      received: final.bank.received,
      shownCash,
    },
    messages: frames,
    screenshots: shots,
  };
  mkdirSync(join(OUT, 'live'), { recursive: true });
  writeFileSync(join(OUT, 'live', 'walkthrough.json'), JSON.stringify(walkthrough));
  for (const d of drivers) d.close();
});
