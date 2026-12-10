// Local addition (not upstream): page-wide click sounds and a persisted mute
// setting, shared by the maxhill.me apps.
import { isMuted, load, setMuted } from './core/player';
import type { SoundName } from './core/sprite-data';
import type { WireUpOptions } from './core/types';
import { press, release } from './index';

const MUTED_KEY = 'sounds-muted';
const SOUND_TARGETS = 'button, [data-button-sound]';

function storedMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === 'true';
  } catch {
    return false;
  }
}

function pitchToRate(variation: number | undefined): number | undefined {
  return variation == null ? undefined : 1 - variation + Math.random() * 2 * variation;
}

function syncToggles(): void {
  const muted = isMuted();
  const label = muted ? 'Unmute sounds' : 'Mute sounds';
  document.querySelectorAll<HTMLElement>('.sound-toggle').forEach((toggle) => {
    toggle.setAttribute('aria-pressed', String(muted));
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  });
}

/**
 * Play `name` when any button or `[data-button-sound]` element is pressed,
 * including elements added later. Every `.sound-toggle` button mutes and
 * unmutes; its `aria-pressed` is true while muted. The setting persists in
 * localStorage and syncs across tabs.
 */
export function installPageSounds(
  name: SoundName,
  { volume, pitchVariation }: Pick<WireUpOptions, 'volume'> & { pitchVariation?: number } = {},
): void {
  setMuted(storedMuted());
  load(name);

  document.addEventListener('pointerdown', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>(SOUND_TARGETS);
    if (!target || target.matches(':disabled')) {
      return;
    }
    press(name, { volume, playbackRate: pitchToRate(pitchVariation) });
    window.addEventListener(
      'pointerup',
      () => release(name, { volume, playbackRate: pitchToRate(pitchVariation) }),
      { once: true },
    );
  });

  document.addEventListener('click', (event) => {
    if (!(event.target as Element | null)?.closest('.sound-toggle')) {
      return;
    }
    setMuted(!isMuted());
    try {
      localStorage.setItem(MUTED_KEY, String(isMuted()));
    } catch {
      // Keep the in-memory setting when storage is unavailable.
    }
    syncToggles();
  });

  window.addEventListener('storage', (event) => {
    if (event.key === MUTED_KEY || event.key === null) {
      setMuted(storedMuted());
      syncToggles();
    }
  });

  // Astro client-side navigation swaps in new toggles.
  document.addEventListener('astro:page-load', syncToggles);
  syncToggles();
}
