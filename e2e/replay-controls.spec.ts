import { expect, test } from '@playwright/test';
import { safeFallback } from '@deedline/agents';
import { CLASSIC_2025, HARBOR, apply, decisionSeats, isOver, legalSet, makeContext, makeHeader, newGame, stateHash } from '@deedline/engine';
import type { JournalEntry } from '@deedline/engine';

function finishedGame() {
  const ctx = makeContext(HARBOR, CLASSIC_2025);
  const reveal = { seed: 'replay-controls-fixture', salt: 'fixture-salt' };
  const seats = [{ name: 'Ana' }, { name: 'Ben' }];
  const state = newGame(ctx, { seats, seed: reveal.seed, options: { turnCap: 20 } });
  const header = makeHeader(ctx, 'testroom', seats, state.options, reveal.seed, reveal.salt);
  const entries: JournalEntry[] = [];
  while (!isOver(state)) {
    const seat = decisionSeats(state)[0]!;
    const action = safeFallback(legalSet(ctx, state, seat))!;
    apply(ctx, state, seat, action);
    entries.push({ n: state.seq, seat, a: action, h: stateHash(state) });
  }
  return { header, entries, reveal, board: HARBOR.id, rules: CLASSIC_2025.id };
}

test('seeking to the end while playing stops and allows one-click restart', async ({ page }) => {
  const replay = finishedGame();
  const total = replay.entries.length;
  await page.route('**/api/replays/testroom', route => route.fulfill({ json: replay }));
  await page.clock.install({ time: new Date('2024-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2024-01-01T12:00:01Z'));
  await page.goto('/replay/testroom');
  const slider = page.getByRole('slider');
  const play = page.getByRole('button', { name: 'Play', exact: true });
  const pause = page.getByRole('button', { name: 'Pause', exact: true });
  await expect(slider).toHaveValue('0');

  await play.click();
  await expect(pause).toBeVisible();
  await slider.fill(String(total));
  await expect(slider).toHaveValue(String(total));
  await expect(play).toBeVisible();
  await play.click();
  await expect(slider).toHaveValue('0');
  await expect(pause).toBeVisible();

  await slider.fill(String(total - 1));
  await page.getByRole('button', { name: '▶', exact: true }).click();
  await expect(slider).toHaveValue(String(total));
  await expect(play).toBeVisible();
});

test('clipboard denial leaves a copyable link to the selected replay frame', async ({ page }) => {
  const replay = finishedGame();
  await page.route('**/api/replays/testroom', route => route.fulfill({ json: replay }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError')) },
    });
  });
  await page.goto('/replay/testroom?step=2');
  await expect(page.getByRole('slider')).toHaveValue('2');
  await page.getByRole('button', { name: 'Copy link to this moment' }).click();
  const link = page.getByRole('textbox', { name: 'Replay link' });
  await expect(link).toHaveValue(/\/replay\/testroom\?step=2$/);
  await expect(page.getByText('Clipboard unavailable. Copy the link below.')).toBeVisible();
  const shared = await link.inputValue();
  await page.goto(shared);
  await expect(page.getByRole('slider')).toHaveValue('2');
});

test('successful clipboard feedback reflects the current replay share', async ({ page }) => {
  const replay = finishedGame();
  await page.route('**/api/replays/testroom', route => route.fulfill({ json: replay }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (url: string) => { document.documentElement.dataset.copied = url; } },
    });
  });
  await page.goto('/replay/testroom?step=1');
  await expect(page.getByRole('slider')).toHaveValue('1');
  await page.getByRole('button', { name: 'Copy link to this moment' }).click();
  await expect(page.getByText('Replay link copied.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-copied', /\/replay\/testroom\?step=1$/);
});
