import { html, nothing, type TemplateResult } from "lit-html";
import { parseDate } from "../week";

const LONG_PRESS_MS = 500;
export const weekday = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
const fullDate = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});

// One pointer presses at a time, so one timer covers every strip.
let pressTimer: number | undefined;
let longPressed = false;

function cancelPress(): void {
  clearTimeout(pressTimer);
  pressTimer = undefined;
}

/**
 * One button per day, showing how many times the habit was done. A tap
 * registers one more; a long press or right-click removes the latest one.
 * Days after `today` cannot be registered yet. A `compact` strip shows only the
 * count, as one row of the history grid.
 */
export function weekStrip(options: {
  days: string[];
  counts: ReadonlyMap<string, number>;
  today: string;
  onAdd: (date: string, button: HTMLElement) => void;
  onRemove: (date: string) => void;
  compact?: boolean;
}): TemplateResult {
  const { days, counts, today, onAdd, onRemove, compact = false } = options;
  const remove = (date: string) => {
    longPressed = true;
    navigator.vibrate?.(20);
    onRemove(date);
  };
  return html`
    <div class="week-strip" ?data-compact=${compact}>
      ${days.map((date) => {
        const count = counts.get(date) ?? 0;
        const day = parseDate(date);
        const label = `${fullDate.format(day)}, done ${count} ${count === 1 ? "time" : "times"}`;
        return html`
          <button
            type="button"
            class="day"
            aria-label=${label}
            ?data-done=${count > 0}
            ?data-today=${date === today}
            ?disabled=${date > today}
            @pointerdown=${() => {
              longPressed = false;
              cancelPress();
              if (count > 0) {
                pressTimer = window.setTimeout(() => remove(date), LONG_PRESS_MS);
              }
            }}
            @pointerup=${cancelPress}
            @pointerleave=${cancelPress}
            @contextmenu=${(event: Event) => {
              event.preventDefault();
              if (!longPressed && count > 0) {
                cancelPress();
                remove(date);
              }
            }}
            @click=${(event: Event) => {
              if (!longPressed) {
                onAdd(date, event.currentTarget as HTMLElement);
              }
              longPressed = false;
            }}
          >
            ${compact
              ? html`${count > 0 ? count : nothing}`
              : html`
                <span class="day-name">${weekday.format(day)}</span>
                <span class="day-number">${day.getDate()}</span>
                ${count > 1 ? html`<span class="day-count">×${count}</span>` : nothing}`}
          </button>
        `;
      })}
    </div>
  `;
}
