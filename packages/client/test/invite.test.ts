import { expect, it } from 'vitest';
import { parseInvite } from '../src/net/api.ts';

it('keeps spectator links read-only when pasted into the home page', () => {
  const spectator = { room: 'abc123', invite: 'xyz9', watch: true };
  expect(parseInvite('https://example.test/r/ABC123?invite=XyZ9&watch=1')).toEqual(spectator);
  expect(parseInvite('/r/abc123?watch=1&invite=xyz9')).toEqual(spectator);
});

it('keeps player invites and shorthand in player mode', () => {
  const player = { room: 'abc123', invite: 'xyz9' };
  expect(parseInvite(' abc123/xyz9 ')).toEqual(player);
  expect(parseInvite('https://example.test/r/abc123?invite=xyz9')).toEqual(player);
  expect(parseInvite('/r/abc123?watch=1')).toBeNull();
});
