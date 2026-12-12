import { expect, test } from '@playwright/test';

for (const { kind, query } of [
  { kind: 'join', query: '?invite=testcode' },
  { kind: 'spectate', query: '?invite=testcode&watch=1' },
]) {
  test(`leaving during ${kind} does not open a stale room socket`, async ({ page }) => {
    const room = 'testroom';
    // Observe the next task after the client's fetch/json chain has settled,
    // so the negative assertion cannot run before the late response is handled.
    await page.addInitScript((pathname) => {
      const OriginalWebSocket = window.WebSocket;
      window.WebSocket = class extends OriginalWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          const target = new URL(url).searchParams.get('room');
          if (target === 'testroom') document.documentElement.dataset.testRoomSocket = 'true';
        }
      };
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        if (new URL(String(args[0]), location.href).pathname !== pathname) return response;
        const parse = response.json.bind(response);
        response.json = async () => {
          const result: unknown = await parse();
          setTimeout(() => { document.documentElement.dataset.roomResponseHandled = 'true'; }, 0);
          return result;
        };
        return response;
      };
    }, `/api/rooms/${room}/${kind}`);
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`**/api/rooms/${room}/${kind}`, async (route) => {
      await hold;
      await route.fulfill({ json: { roomId: room, token: 'fixture', invite: 'testcode' } });
    });

    try {
      await Promise.all([
        page.waitForRequest(`**/api/rooms/${room}/${kind}`),
        page.goto(`/r/${room}${query}`),
      ]);
      await page.getByRole('link', { name: 'Deedline home' }).click();
      await expect(page).toHaveURL('/');
    } finally {
      release();
    }
    await expect(page.locator('html')).toHaveAttribute('data-room-response-handled', 'true');
    expect(await page.locator('html').getAttribute('data-test-room-socket')).toBeNull();
  });
}
