import { isMuted } from "@maxhill/button-sounds";

// A major pentatonic scale from C5, so any run of notes sounds good together.
const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

let audio: AudioContext | undefined;

function playNotes(frequencies: number[], gap: number): void {
  if (isMuted()) {
    return;
  }
  audio ??= new AudioContext();
  const start = audio.currentTime;
  frequencies.forEach((frequency, index) => {
    const context = audio!;
    const time = start + index * gap;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.12, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.45);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(time);
    oscillator.stop(time + 0.5);
  });
}

function burst(origin: Element, sparks: number, reach: number): void {
  const { left, top, width, height } = origin.getBoundingClientRect();
  for (let index = 0; index < sparks; index += 1) {
    const spark = document.createElement("span");
    spark.className = "spark";
    spark.style.left = `${left + width / 2}px`;
    spark.style.top = `${top + height / 2}px`;
    document.body.append(spark);
    const angle = (index / sparks) * Math.PI * 2 + Math.random() * 0.6;
    const distance = reach * (0.6 + Math.random() * 0.4);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    spark
      .animate(
        [
          { transform: "translate(-50%, -50%) scale(1.2)", opacity: 1 },
          {
            transform: `translate(calc(${x * 0.85}px - 50%), calc(${y * 0.85}px - 50%)) scale(1)`,
            opacity: 1,
            offset: 0.6,
          },
          { transform: `translate(calc(${x}px - 50%), calc(${y}px - 50%)) scale(0)`, opacity: 0 },
        ],
        { duration: 550 + Math.random() * 250, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" },
      )
      .finished.then(() => spark.remove(), () => spark.remove());
  }
}

/**
 * Reward one registration from the pressed day button: a pop, sparks, a
 * haptic tick, and a note that climbs with `step`, the week's count so far.
 * Reaching the weekly goal gets a bigger burst and a rising chime.
 */
export function celebrate(origin: Element, options: { step: number; goalMet: boolean }): void {
  const { step, goalMet } = options;
  navigator.vibrate?.(goalMet ? [15, 50, 15, 50, 30] : 12);
  const note = SCALE[Math.min(step - 1, SCALE.length - 1)] ?? SCALE[0]!;
  playNotes(goalMet ? [note, note * 1.25, note * 1.5, note * 2] : [note], 0.08);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const peak = `scale(${goalMet ? 1.3 : 1.18})`;
  origin.animate(
    [{ transform: "scale(1)" }, { transform: peak }, { transform: "scale(1)" }],
    { duration: goalMet ? 450 : 320, easing: "cubic-bezier(0.3, 1.6, 0.5, 1)" },
  );
  burst(origin, goalMet ? 28 : 12, goalMet ? 110 : 48);
  if (goalMet) {
    origin.closest(".habit-row, .page")?.querySelector(".progress")?.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }],
      { duration: 500, easing: "cubic-bezier(0.3, 1.6, 0.5, 1)" },
    );
  }
}
