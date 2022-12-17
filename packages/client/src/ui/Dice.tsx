// Dice that show the actual rolled values. The tumble animation is purely
// decorative and is skipped in low-motion mode; the final faces always come
// from the server's event, never from a client-side random number.

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

const PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [[28, 28], [72, 72]],
  3: [[28, 28], [50, 50], [72, 72]],
  4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
  6: [[28, 26], [72, 26], [28, 50], [72, 50], [28, 74], [72, 74]],
};

function Die({ value, rolling }: { value: number; rolling: boolean }): ReactElement {
  return (
    <svg className={`die${rolling ? ' rolling' : ''}`} viewBox="0 0 100 100" role="img" aria-label={`die showing ${value}`}>
      <rect x="4" y="4" width="92" height="92" rx="18" />
      {(PIPS[value] ?? []).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="9" />
      ))}
    </svg>
  );
}

export function Dice({ d, rollKey, lowMotion }: { d: [number, number] | null; rollKey: number; lowMotion: boolean }): ReactElement | null {
  const [rolling, setRolling] = useState(false);
  useEffect(() => {
    if (lowMotion || rollKey === 0) return;
    setRolling(true);
    const h = setTimeout(() => setRolling(false), 450);
    return () => clearTimeout(h);
  }, [rollKey, lowMotion]);
  if (!d) return null;
  return (
    <div className="dice" aria-live="polite" aria-label={`rolled ${d[0]} and ${d[1]}`}>
      <Die value={d[0]} rolling={rolling} />
      <Die value={d[1]} rolling={rolling} />
      {d[0] === d[1] && <span className="doubles">doubles</span>}
    </div>
  );
}
