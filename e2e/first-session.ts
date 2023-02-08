// Automated first-session task script, shared by the desktop and mobile
// runs. A scripted newcomer opens the home page, starts a quick game and
// plays only through what is visible: it looks for an enabled control for
// the decision it must make, clicks it, and records how often that control
// was missing from view, hidden behind scrolling, or disabled without an
// explanation. These are proxies for confusion, not a substitute for
// observing real people.

import type { Page } from '@playwright/test';

export interface SessionMetrics {
  viewport: { width: number; height: number };
  msToBoard: number;
  clicksToFirstRoll: number;
  decisions: number;
  clicks: number;
  keyboardDecisions: number;
  /** Decisions where no enabled control for the mandatory step was in view without scrolling. */
  offscreenMandatory: number;
  /** Decisions where the script found no enabled control at all within the wait. */
  stuck: number;
  /** Disabled buttons seen without a visible reason next to them. */
  unexplainedDisabled: number;
  disabledSeen: number;
  auctionDecisions: number;
  auctionClicks: number;
  debtDecisions: number;
  debtClicks: number;
  boardFits: boolean;
  msTotal: number;
  /** Tab presses needed to reach the decision button, sampled at several decisions. */
  tabsToDecision: number[];
  /** Same, starting from the site logo (added in iteration 2). */
  tabsFromTop: number[];
  /** Decisions marked mandatory on screen with no enabled control found (added in iteration 2). */
  stuckMandatory: number;
  /** Auctions the newcomer left with the standing pass option (added in iteration 2). */
  autoPassUsed: number;
  /** Controls that changed under the pointer before the click landed. */
  retries: number;
  /** Sampled decisions where keyboard focus was already on a decision button. */
  focusedOnArrival: number;
  focusSamples: number;
  /** Auction task: decline the first offered deed and place a bid of exactly minimum + 7. */
  auctionTask: { ok: boolean; actions: number; ms: number } | null;
  mortgageTask: { clicks: number; ms: number; ok: boolean } | null;
  /** Decision panels that state what must be decided, out of those seen. */
  explained: number;
  panelsSeen: number;
}

const PRIMARY = /^(Roll|Doubles! Roll again|End turn|Buy for|Decline \(auction\)|Pass|Bid |Pay |Declare |Keep mortgaged|Mortgage |Sell |Declare bankruptcy|Roll for first turn)/;

async function auditDisabled(page: Page, m: SessionMetrics): Promise<void> {
  const r = await page.evaluate(() => {
    let seen = 0;
    let bare = 0;
    for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.decision button:disabled, .sheet button:disabled'))) {
      seen++;
      const host = b.closest('.act');
      const why = host?.querySelector('.why');
      if (!why || !why.textContent?.trim()) bare++;
    }
    return { seen, bare };
  });
  m.disabledSeen += r.seen;
  m.unexplainedDisabled += r.bare;
}

/** In the viewport and actually hit-testable at its center (not clipped by a scrolled container). */
async function inView(page: Page, sel: ReturnType<Page['locator']>): Promise<boolean> {
  const box = await sel.boundingBox({ timeout: 1500 }).catch(() => null);
  if (!box) return false;
  const vp = page.viewportSize()!;
  if (box.y < 0 || box.y + box.height > vp.height || box.x < 0 || box.x + box.width > vp.width) return false;
  return sel.evaluate((el, p) => {
    const hit = document.elementFromPoint(p.x, p.y);
    return !!hit && (hit === el || el.contains(hit));
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { timeout: 1500 }).catch(() => false);
}

/**
 * Tab presses until focus lands on an enabled decision button (cap 80).
 * fromTop starts at the site logo, the path a keyboard user takes after a
 * page change; otherwise from wherever focus is (iteration 1 definition).
 */
async function tabsToDecision(page: Page, fromTop: boolean): Promise<number> {
  if (fromTop) await page.locator('.topbar .logo').focus();
  const already = await page.evaluate(() => !!document.activeElement?.closest('.decision') && document.activeElement?.tagName === 'BUTTON');
  if (already) return 0;
  if (!fromTop) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let n = 1; n <= 80; n++) {
    await page.keyboard.press('Tab');
    // A keyboard user follows a skip link when one is offered (iteration 3).
    if (fromTop && (await page.evaluate(() => document.activeElement?.classList.contains('skip') ?? false))) {
      await page.keyboard.press('Enter');
      n++;
    }
    const ok = await page.evaluate(() => {
      const el = document.activeElement as HTMLButtonElement | null;
      return !!el && el.tagName === 'BUTTON' && !el.disabled && !!el.closest('.decision');
    });
    if (ok) return n;
  }
  return 80;
}

/** Mortgage the first owned deed and lift it again through the visible UI; returns clicks used or -1. */
async function mortgageTask(page: Page): Promise<{ clicks: number; ms: number; ok: boolean }> {
  const t0 = Date.now();
  let clicks = 0;
  const open = page.getByRole('button', { name: /^My deeds/ }).first();
  if (!(await open.isVisible().catch(() => false))) return { clicks: -1, ms: 0, ok: false };
  await open.click();
  clicks++;
  const mort = page.locator('.sheet').getByRole('button', { name: /^Mortgage for/ }).first();
  if (!(await mort.isEnabled().catch(() => false))) {
    await page.keyboard.press('Escape');
    return { clicks: -1, ms: Date.now() - t0, ok: false };
  }
  await mort.scrollIntoViewIfNeeded();
  await mort.click();
  clicks++;
  const lift = page.locator('.sheet').getByRole('button', { name: /^Lift for/ }).first();
  await lift.waitFor({ timeout: 5000 }).catch(() => { });
  const ok = await lift.isVisible().catch(() => false);
  if (ok && (await lift.isEnabled())) {
    await lift.click();
    clicks++;
  }
  await page.keyboard.press('Escape');
  clicks++;
  return { clicks, ms: Date.now() - t0, ok };
}

function isAuctionText(text: string): boolean {
  return text.startsWith('Auction') || text.includes('\nAuction');
}

export async function firstSession(page: Page, opts: { decisions: number; keyboardEvery: number; budgetMs?: number; progress?: (s: string) => void }): Promise<SessionMetrics> {
  const vp = page.viewportSize()!;
  const m: SessionMetrics = {
    viewport: vp,
    msToBoard: 0,
    clicksToFirstRoll: 0,
    decisions: 0,
    clicks: 0,
    keyboardDecisions: 0,
    offscreenMandatory: 0,
    stuck: 0,
    unexplainedDisabled: 0,
    disabledSeen: 0,
    auctionDecisions: 0,
    auctionClicks: 0,
    debtDecisions: 0,
    debtClicks: 0,
    boardFits: false,
    msTotal: 0,
    tabsToDecision: [],
    tabsFromTop: [],
    stuckMandatory: 0,
    autoPassUsed: 0,
    retries: 0,
    focusedOnArrival: 0,
    focusSamples: 0,
    auctionTask: null,
    mortgageTask: null,
    explained: 0,
    panelsSeen: 0,
  };
  const t0 = Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: 'Play now' }).click();
  m.clicks++;
  await page.locator('.board').waitFor();
  m.msToBoard = Date.now() - t0;
  const board = await page.locator('.board').boundingBox();
  m.boardFits = !!board && board.width <= vp.width + 1 && board.x >= -1;
  let firstRoll = false;
  const deadline = t0 + (opts.budgetMs ?? 150_000);
  for (let i = 0; i < opts.decisions * 6 && m.decisions < opts.decisions && Date.now() < deadline; i++) {
    if (await page.getByText('Game over').isVisible().catch(() => false)) break;
    opts.progress?.(`${Math.round((Date.now() - t0) / 1000)}s i=${i} decisions=${m.decisions}`);
    const panel = page.locator('.decision').first();
    const text = (await panel.innerText().catch(() => '')) ?? '';
    const candidates = page.locator('.decision button:enabled, .offers button:enabled');
    // Read every label in one evaluation: the panel can change between a
    // count and a per-button read when a bot acts, which would leave nth(k)
    // pointing at nothing.
    const names = (await candidates.allInnerTexts().catch(() => [] as string[])).map((x) => x.trim());
    const count = names.length;
    let label: string | null = null;
    for (let k = 0; k < count; k++) {
      const name = names[k]!;
      if (!PRIMARY.test(name)) continue;
      // Simple newcomer preferences: buy when offered, pass auctions, pay debts.
      if (/^Decline/.test(name) && text.includes('short')) {
        label = name;
        break;
      }
      if (/^Buy for/.test(name) || /^Pay /.test(name) || /^Roll|^Doubles|^End turn|^Declare |^Keep/.test(name)) {
        label = name;
        break;
      }
      if (/^Pass/.test(name) && !label) label = name;
      if (/^Mortgage |^Sell /.test(name) && !label) label = name;
      if (/^Declare bankruptcy/.test(name) && !label) label = name;
    }
    if (!label) {
      const mine = /Your turn|for sale|Auction|You owe|scarce|Place your|Rolling for first turn/.test(text) && count > 0;
      if (mine) m.stuck++;
      if ((await page.locator('.decision-wrap[data-mandatory="true"]').count()) > 0) m.stuckMandatory++;
      await page.waitForTimeout(250);
      continue;
    }
    const target = candidates.and(page.getByRole('button', { name: label, exact: true })).first();
    if (!(await target.isVisible())) {
      m.retries++;
      continue;
    }
    await auditDisabled(page, m);
    if (!(await inView(page, target))) m.offscreenMandatory++;
    m.panelsSeen++;
    if (await page.locator('.decision .hint, .decision .coach').first().isVisible().catch(() => false)) m.explained++;
    if (opts.keyboardEvery > 0 && m.tabsToDecision.length < 6 && m.decisions % 7 === 3) {
      m.focusSamples++;
      if (await page.evaluate(() => !!document.activeElement?.closest('.decision') && document.activeElement?.tagName === 'BUTTON')) m.focusedOnArrival++;
      m.tabsToDecision.push(await tabsToDecision(page, false));
      m.tabsFromTop.push(await tabsToDecision(page, true));
    }
    // A newcomer who passes an auction and is offered a standing pass takes it.
    if (/^Pass/.test(label) && isAuctionText(text)) {
      const box = page.getByLabel('Pass for the rest of this auction');
      if (await box.isVisible().catch(() => false)) {
        // Clicking sends the pass at once, which removes the checkbox; do not wait for a checked state.
        await box.click({ timeout: 5000 }).catch(() => { });
        m.autoPassUsed++;
        m.clicks++;
        m.decisions++;
        m.auctionDecisions++;
        m.auctionClicks++;
        await page.waitForTimeout(300);
        continue;
      }
    }
    // Focused task 1: send the first offered deed to auction and bid exactly minimum + 7.
    if (!m.auctionTask && /^Buy for/.test(label)) {
      const t1 = Date.now();
      let actions = 0;
      const seq0 = await page.evaluate(() => Number(document.body.dataset.seq ?? -1));
      await page.getByRole('button', { name: /^Decline \(auction\)/ }).click();
      actions++;
      await page.waitForFunction((s) => Number(document.body.dataset.seq ?? -1) > s, seq0, { timeout: 8000 }).catch(() => { });
      const input = page.getByLabel('Custom bid');
      let ok = false;
      if (await input.isVisible().catch(() => false)) {
        const min = Number(((await page.locator('.decision').first().innerText()).match(/(?:Opening bid is|minimum bid is) Đ?([\d,]+)/i)?.[1] ?? '10').replace(/,/g, ''));
        const want = String(min + 7);
        await input.fill(want);
        actions += want.length;
        const seq1 = await page.evaluate(() => Number(document.body.dataset.seq ?? -1));
        await page.keyboard.press('Enter');
        actions++;
        await page.waitForFunction((s) => Number(document.body.dataset.seq ?? -1) > s, seq1, { timeout: 8000 }).catch(() => { });
        ok = (await page.locator('.decision').first().innerText().catch(() => '')).includes(`Đ${min + 7}`);
      }
      m.auctionTask = { ok, actions, ms: Date.now() - t1 };
      m.decisions++;
      continue;
    }
    // Focused task 2: once a deed is owned, mortgage it and lift it again.
    if (!m.mortgageTask && /^End turn/.test(label) && (await page.locator('.player.me .meta').innerText().catch(() => '0 deeds')).match(/^[1-9]/)) {
      m.mortgageTask = await mortgageTask(page);
    }
    const isAuction = text.startsWith('Auction');
    const isDebt = text.startsWith('You owe');
    const seq = await page.evaluate(() => Number(document.body.dataset.seq ?? -1));
    const useKeys = opts.keyboardEvery > 0 && m.decisions % opts.keyboardEvery === 0 && (/^Roll/.test(label) || /^End turn/.test(label) || /^Buy for/.test(label) || /^Pass/.test(label));
    if (useKeys) {
      const key = /^Roll/.test(label) ? 'r' : /^End turn/.test(label) ? 'e' : /^Buy/.test(label) ? 'b' : 'p';
      await page.keyboard.press(key);
      m.keyboardDecisions++;
    } else {
      // The control can be replaced by a re-render between finding and
      // clicking it (a bot acted first); that is a retry, not a failure.
      try {
        await target.scrollIntoViewIfNeeded({ timeout: 5000 });
        await target.click({ timeout: 5000 });
        m.clicks++;
      } catch {
        m.retries++;
        continue;
      }
    }
    if (!firstRoll) {
      m.clicksToFirstRoll = m.clicks;
      if (/^Roll/.test(label)) firstRoll = true;
    }
    if (isAuction) {
      m.auctionDecisions++;
      m.auctionClicks += useKeys ? 0 : 1;
    }
    if (isDebt) {
      m.debtDecisions++;
      m.debtClicks += 1;
    }
    m.decisions++;
    await page.waitForFunction((s) => Number(document.body.dataset.seq ?? -1) > s, seq, { timeout: 8000 }).catch(() => { });
  }
  m.msTotal = Date.now() - t0;
  return m;
}
