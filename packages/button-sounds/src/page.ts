// Local addition (not upstream): page-wide click sounds and a persisted mute
// setting, shared by the maxhill.me apps.
import { isMuted, load, setMuted } from './core/player';
import type { SoundName } from './core/sprite-data';
import type { WireUpOptions } from './core/types';
import { press, release } from './index';

const MUTED_KEY = 'sounds-muted';
const SOUND_TARGETS = [
  'button',
  'a.button',
  'summary',
  '[role="button"]',
  '[role="option"]',
  '[role="tab"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'label:has(input[type="checkbox"], input[type="radio"])',
  '[data-button-sound]',
].join(', ');

// The pressed control, including controls inside open shadow roots, where
// event.target is retargeted to the shadow host.
function pressedControl(event: Event): Element | undefined {
  return event
    .composedPath()
    .find((node): node is Element => node instanceof Element && node.matches(SOUND_TARGETS));
}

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
 * Play `name` when a control in SOUND_TARGETS is pressed, including controls
 * added later and controls in open shadow roots. Every `.sound-toggle` button
 * mutes and unmutes, clicking only when it turns sound on; its `aria-pressed`
 * is true while muted. The setting persists in localStorage and syncs across
 * tabs.
 */
export function installPageSounds(
  name: SoundName,
  { volume, pitchVariation }: Pick<WireUpOptions, 'volume'> & { pitchVariation?: number } = {},
): void {
  setMuted(storedMuted());
  load(name);

  const play = (variant: typeof press): void =>
    variant(name, { volume, playbackRate: pitchToRate(pitchVariation) });

  document.addEventListener('pointerdown', (event) => {
    const target = pressedControl(event);
    // The mute toggle plays its own click, and only when it turns sound on.
    if (!target || target.matches(':disabled, .sound-toggle')) {
      return;
    }
    play(press);
    window.addEventListener('pointerup', () => play(release), { once: true });
  });

  document.addEventListener('click', (event) => {
    if (!pressedControl(event)?.matches('.sound-toggle')) {
      return;
    }
    setMuted(!isMuted());
    try {
      localStorage.setItem(MUTED_KEY, String(isMuted()));
    } catch {
      // Keep the in-memory setting when storage is unavailable.
    }
    syncToggles();
    if (!isMuted()) {
      play(press);
      setTimeout(() => play(release), 80);
    }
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
