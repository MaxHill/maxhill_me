import { html, type TemplateResult } from "lit-html";
import { parseDate } from "../week";

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
const fullDate = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});

/**
 * One button per day. A pressed day means the habit was done that day.
 * Days after `today` cannot be checked off yet.
 */
export function weekStrip(options: {
  days: string[];
  done: ReadonlySet<string>;
  today: string;
  onToggle: (date: string, done: boolean) => void;
}): TemplateResult {
  const { days, done, today, onToggle } = options;
  return html`
    <div class="week-strip">
      ${days.map((date) => {
        const pressed = done.has(date);
        const day = parseDate(date);
        return html`
          <button
            type="button"
            class="day"
            aria-pressed=${pressed}
            aria-label=${fullDate.format(day)}
            ?data-today=${date === today}
            ?disabled=${date > today}
            @click=${() => onToggle(date, pressed)}
          >
            <span class="day-name">${weekday.format(day)}</span>
            <span class="day-number">${day.getDate()}</span>
          </button>
        `;
      })}
    </div>
  `;
}
