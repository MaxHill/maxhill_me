import { playRewardNotes } from "@maxhill/button-sounds/reward";
import { pixelBurst } from "@maxhill/web-component-utils/pixel-burst";

// A major pentatonic scale from C5, so any run of notes sounds good together.
const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

/**
 * Reward one registration from the pressed day button: a pop, sparks, a
 * haptic tick, and a note that climbs with `step`, the week's count so far.
 * Reaching the weekly goal gets a bigger burst and a rising chime.
 */
export function celebrate(origin: Element, options: { step: number; goalMet: boolean }): void {
  const { step, goalMet } = options;
  navigator.vibrate?.(goalMet ? [15, 50, 15, 50, 30] : 12);
  const note = SCALE[Math.min(step - 1, SCALE.length - 1)] ?? SCALE[0]!;
  playRewardNotes(goalMet ? [note, note * 1.25, note * 1.5, note * 2] : [note], 0.08);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const peak = `scale(${goalMet ? 1.3 : 1.18})`;
  origin.animate(
    [{ transform: "scale(1)" }, { transform: peak }, { transform: "scale(1)" }],
    { duration: goalMet ? 450 : 320, easing: "cubic-bezier(0.3, 1.6, 0.5, 1)" },
  );
  pixelBurst(origin, goalMet ? 28 : 12, goalMet ? 110 : 48);
  if (goalMet) {
    origin.closest(".habit-row, .page")?.querySelector(".progress")?.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }],
      { duration: 500, easing: "cubic-bezier(0.3, 1.6, 0.5, 1)" },
    );
  }
}
