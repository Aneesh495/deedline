import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_MESSAGE_BYTES, ProtocolError, parseClientMessage, sanitizeName } from '../src/index.ts';

describe('client message parsing', () => {
  it('accepts well-formed commands', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'cmd', id: 'c1', seq: 4, action: { t: 'roll' } }))).toMatchObject({ t: 'cmd' });
    expect(parseClientMessage(JSON.stringify({ t: 'cmd', id: 'c2', seq: 4, action: { t: 'bid', amount: 11 } }))).toMatchObject({ t: 'cmd' });
    const p = { t: 'cmd', id: 'c3', seq: 9, action: { t: 'propose', to: 1, give: { cash: 10, spaces: [1], cards: [] }, take: { cash: 0, spaces: [3], cards: ['F09'] } } };
    expect(parseClientMessage(JSON.stringify(p))).toMatchObject({ t: 'cmd' });
  });

  it('rejects malformed, oversized and unknown input', () => {
    const bad = [
      'not json',
      JSON.stringify({ t: 'cmd', id: 'x', seq: 1, action: { t: 'teleport' } }),
      JSON.stringify({ t: 'cmd', id: 'x', seq: 1.5, action: { t: 'roll' } }),
      JSON.stringify({ t: 'cmd', id: 'x', seq: 1, action: { t: 'roll', extra: 1 } }),
      JSON.stringify({ t: 'cmd', id: 'x', seq: 1, action: { t: 'bid', amount: '10' } }),
      JSON.stringify({ t: 'emote', emote: 'insult' }),
      JSON.stringify({ t: 'lobby', op: 'settings', settings: { turnSeconds: 9999 } }),
      JSON.stringify({ t: 'hello', token: 'x'.repeat(200) }),
      'x'.repeat(MAX_MESSAGE_BYTES + 1),
    ];
    for (const b of bad) expect(() => parseClientMessage(b)).toThrow(ProtocolError);
  });

  it('never throws anything but ProtocolError on arbitrary JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        try {
          parseClientMessage(JSON.stringify(v));
        } catch (e) {
          expect(e).toBeInstanceOf(ProtocolError);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('sanitizes display names', () => {
    expect(sanitizeName('  Ana <script>  ')).toBe('Ana script');
    expect(sanitizeName('')).toBe('Player');
    expect(sanitizeName('x'.repeat(50)).length).toBe(24);
  });
});
