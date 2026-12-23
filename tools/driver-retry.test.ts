import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendWithBackoff } from '../e2e/rate-limit.ts';

test('rate-limit rejection is retried with bounded increasing waits', async () => {
  const waits: number[] = [];
  let attempts = 0;
  const result = await sendWithBackoff(async () => ++attempts <= 2
    ? {ok: false, code: 'rateLimited'} : {ok: true}, () => 8, async ms => { waits.push(ms); });
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [250, 500]);
});
test('state advances during backoff, so do not resubmit a stale action', async () => {
  let seq = 8;
  let attempts = 0;
  const result = await sendWithBackoff(async () => { attempts++; return {ok: false, code: 'rateLimited'}; },
    () => seq, async () => {seq++;});
  assert.equal(attempts, 1);
  assert.equal(result.code, 'stateChanged');
});
test('unrelated rejection not retried', async () => {
  let attempts = 0;
  const result = await sendWithBackoff(async () => { attempts++; return {ok: false, code: 'illegal'}; },
    () => 8, async () => {throw Error('unexpected wait');});
  assert.equal(attempts, 1);
  assert.equal(result.code, 'illegal');
});
test('persistent throttling fails with bounded attempts', async () => {
  let attempts = 0;
  await assert.rejects(sendWithBackoff(async () => { attempts++; return {ok: false, code: 'rateLimited'}; },
    () => 8, async () => {}), /rate limit remained/);
  assert.equal(attempts, 4);
});
