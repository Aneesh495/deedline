import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import type WebSocket from 'ws';
import { test } from 'vitest';
import { SeatDriver } from '../../../e2e/driver.ts';

test('the walkthrough driver waits through repeated state sequences', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const driver = new SeatDriver(`ws://127.0.0.1:${address.port}`, 'fixture', 'test-only');
  try {
    const connection = once(server, 'connection');
    const opened = driver.open();
    const [socket] = await connection as [WebSocket];
    socket.send(JSON.stringify({ t: 'welcome', seat: 0 }));
    await opened;
    // A pong is queued after the preceding state frame has been handled.
    async function state(seq: number) {
      const pong = once(socket, 'pong');
      socket.send(JSON.stringify({ t: 'state', seq, obs: {}, legal: null, events: [] }));
      socket.ping();
      await pong;
    }
    await state(7);
    let resolved = false;
    const pending = driver.next(7).then(() => { resolved = true; });
    await state(7);
    assert.equal(resolved, false, 'a repeated sequence does not satisfy next(7)');
    await state(8);
    assert.equal(resolved, true, 'a newer sequence resolves without waiting for the timeout');
    await pending;
    assert.equal(driver.last?.seq, 8);
  } finally {
    driver.close();
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
