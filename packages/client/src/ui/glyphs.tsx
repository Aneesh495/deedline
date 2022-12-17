// Original line-art glyphs for space types, drawn as inline SVG.

import type { ReactElement } from 'react';

const common = { width: '100%', height: '100%', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export function TransitGlyph(): ReactElement {
  return (
    <svg {...common}>
      <rect x="5" y="4" width="14" height="12" rx="3" />
      <path d="M5 10h14M9 20l-2 2M15 20l2 2M8 16v3M16 16v3" />
      <circle cx="9" cy="13" r="0.8" fill="currentColor" />
      <circle cx="15" cy="13" r="0.8" fill="currentColor" />
    </svg>
  );
}

export function PowerGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M13 2 5 14h6l-1 8 8-12h-6z" />
    </svg>
  );
}

export function WaterGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z" />
      <path d="M9 15a3 3 0 0 0 3 3" />
    </svg>
  );
}

export function FortuneGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z" />
    </svg>
  );
}

export function CommonsGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M4 10h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path d="M4 10l2-5h12l2 5M10 14h4" />
    </svg>
  );
}

export function TaxGlyph(): ReactElement {
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v10M9.5 9.5c0-1 1-1.8 2.5-1.8s2.5.8 2.5 1.8-1 1.6-2.5 1.8-2.5.8-2.5 1.9 1 1.8 2.5 1.8 2.5-.8 2.5-1.8" />
    </svg>
  );
}

export function LaunchGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M20 12H5M10 6l-6 6 6 6" />
    </svg>
  );
}

export function LockupGlyph(): ReactElement {
  return (
    <svg {...common}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M9 4v16M15 4v16" />
    </svg>
  );
}

export function PlazaGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M12 3a5 5 0 0 1 5 5c0 3-2 5-5 5s-5-2-5-5a5 5 0 0 1 5-5zM12 13v8M7 21h10" />
    </svg>
  );
}

export function ToLockupGlyph(): ReactElement {
  return (
    <svg {...common}>
      <path d="M5 19 19 5M9 5h10v10" />
    </svg>
  );
}

export function HouseGlyph(): ReactElement {
  return (
    <svg viewBox="0 0 10 10" width="100%" height="100%" aria-hidden>
      <path d="M1 5 5 1.5 9 5v4H1z" fill="currentColor" />
    </svg>
  );
}
