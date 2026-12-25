import { isMuted } from "./core/player";

let audio: AudioContext | undefined;

/** Streaks' triangle-wave reward notes, shared without its visual celebration. */
export function playRewardNotes(frequencies: number[], gap: number): void {
  if (isMuted()) {
    return;
  }
  audio ??= new AudioContext();
  if (audio.state === "suspended") {
    void audio.resume();
  }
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

/** The rising chime Streaks plays when a weekly goal is met, starting at C5. */
export function playCompletionReward(): void {
  const note = 523.25;
  playRewardNotes([note, note * 1.25, note * 1.5, note * 2], 0.08);
}
