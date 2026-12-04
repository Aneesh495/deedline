// One-line explanations shown the first time a player meets a kind of
// decision (auction, debt, shortage, purchase, trade). Dismissed tips stay
// dismissed on this device. Added in UX iteration 3 after the scripted
// first sessions spent most of their decisions in auctions.

import { useState } from 'react';
import type { ReactElement } from 'react';
import type { Key } from '../i18n/index.ts';
import { t } from '../i18n/index.ts';

const KEY = 'deedline.coach.v1';

function seen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

export function Coach({ id }: { id: 'buy' | 'auction' | 'debt' | 'shortage' | 'trade' }): ReactElement | null {
  const [hidden, setHidden] = useState(() => !!seen()[id]);
  if (hidden) return null;
  return (
    <div className="coach" role="note">
      <span>{t(`coach.${id}` as Key)}</span>
      <button
        type="button"
        onClick={() => {
          try {
            localStorage.setItem(KEY, JSON.stringify({ ...seen(), [id]: true }));
          } catch {
            // Without storage the tip simply stays for this session.
          }
          setHidden(true);
        }}
      >
        {t('coach.ok')}
      </button>
    </div>
  );
}
