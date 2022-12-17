// User preferences kept in localStorage, plus synthesized sound effects.
// Sounds are generated with the Web Audio API at play time; the project
// ships no audio files.

export interface Prefs {
  lowMotion: boolean;
  sound: boolean;
  name: string;
}

const KEY = 'deedline.prefs.v1';

export function loadPrefs(): Prefs {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>;
    return { lowMotion: raw.lowMotion ?? reduce, sound: raw.sound ?? true, name: typeof raw.name === 'string' ? raw.name.slice(0, 24) : '' };
  } catch {
    return { lowMotion: reduce, sound: true, name: '' };
  }
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage may be unavailable in private windows; preferences then last for the session.
  }
}

let audio: AudioContext | null = null;

function ac(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  audio ??= new AudioContext();
  return audio;
}

type Sound = 'dice' | 'coin' | 'build' | 'bad' | 'turn' | 'gavel';

/** Short synthesized cues. Each is a few oscillators or a noise burst. */
export function play(sound: Sound, enabled: boolean): void {
  if (!enabled) return;
  const ctx = ac();
  if (!ctx) return;
  const now = ctx.currentTime;
  const tone = (freq: number, start: number, dur: number, type: OscillatorType = 'sine', gain = 0.08) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, now + start);
    g.gain.setValueAtTime(gain, now + start);
    g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
    o.connect(g).connect(ctx.destination);
    o.start(now + start);
    o.stop(now + start + dur + 0.02);
  };
  switch (sound) {
    case 'dice': {
      const len = Math.floor(ctx.sampleRate * 0.18);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * (i % 900 < 300 ? 1 : 0.3);
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      g.gain.value = 0.12;
      src.buffer = buf;
      src.connect(g).connect(ctx.destination);
      src.start();
      break;
    }
    case 'coin':
      tone(988, 0, 0.12, 'triangle');
      tone(1319, 0.07, 0.18, 'triangle');
      break;
    case 'build':
      tone(392, 0, 0.1, 'square', 0.04);
      tone(523, 0.08, 0.14, 'square', 0.04);
      break;
    case 'bad':
      tone(220, 0, 0.25, 'sawtooth', 0.05);
      tone(165, 0.12, 0.3, 'sawtooth', 0.05);
      break;
    case 'turn':
      tone(660, 0, 0.12);
      break;
    case 'gavel':
      tone(140, 0, 0.08, 'square', 0.08);
      break;
  }
}
