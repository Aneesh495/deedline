// First-session measurements on desktop and phone viewports. Results are
// written for the evidence bundle and, when UX_ITERATION is set, into
// docs/ux/data for the iteration log.

import { expect, test } from '@playwright/test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { firstSession } from './first-session.ts';

const OUT = resolve(process.env.EVIDENCE_DIR ?? 'runs/e2e-latest');

function save(name: string, data: unknown): void {
  mkdirSync(join(OUT, 'usability'), { recursive: true });
  writeFileSync(join(OUT, 'usability', `${name}.json`), JSON.stringify(data, null, 1));
  const it = process.env.UX_ITERATION;
  if (it) {
    mkdirSync('docs/ux/data', { recursive: true });
    writeFileSync(join('docs/ux/data', `iteration-${it}-${name}.json`), JSON.stringify({ iteration: Number(it), ...(data as object) }, null, 1));
  }
}

test('first session on a desktop screen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('deedline.prefs.v1', JSON.stringify({ name: 'Newcomer', lowMotion: true, sound: false })));
  mkdirSync(join(OUT, 'usability'), { recursive: true });
  const m = await firstSession(page, { decisions: 40, keyboardEvery: 4, progress: (s) => appendFileSync(join(OUT, 'usability', 'progress.log'), `desktop ${s}\n`) });
  await page.screenshot({ path: join(OUT, 'usability', 'desktop-session.png') });
  save('first-session', { device: 'desktop', ...m });
  expect(m.decisions).toBeGreaterThan(10);
  expect(m.unexplainedDisabled).toBe(0);
});

test('first session on a phone screen @mobile', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('deedline.prefs.v1', JSON.stringify({ name: 'Phone', lowMotion: true, sound: false })));
  const m = await firstSession(page, { decisions: 30, keyboardEvery: 0 });
  await page.screenshot({ path: join(OUT, 'usability', 'mobile-session.png') });
  save('first-session-mobile', { device: 'phone', ...m });
  expect(m.boardFits).toBe(true);
  expect(m.decisions).toBeGreaterThan(8);
});

test('pasting a spectator invite does not claim a player seat', async ({ page }) => {
  await page.route('**/api/rooms/abc123/*', route => route.fulfill({
    status: 404,
    json: { error: 'fixture room not found' },
  }));
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Room link or code' })
    .fill('https://example.test/r/abc123?invite=xyz9&watch=1');
  const request = page.waitForRequest(req =>
    /\/api\/rooms\/abc123\/(join|spectate)$/.test(new URL(req.url()).pathname));
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  const submitted = await request;
  expect(new URL(submitted.url()).pathname).toBe('/api/rooms/abc123/spectate');
  await expect(page).toHaveURL(/\/r\/abc123\?invite=xyz9&watch=1$/);
});
