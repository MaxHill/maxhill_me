import { html, nothing, type TemplateResult } from "lit-html";

export type HabitInput = { name: string; timesPerWeek: number };

const SAVE_PAUSE_MS = 500;
// One form edits at a time, so one timer covers it.
let saveTimer: number | undefined;

/** Make a stepper button change the number input next to it. */
function step(direction: 1 | -1) {
  return (event: Event) => {
    const input = (event.currentTarget as HTMLElement).parentElement?.querySelector("input");
    if (direction > 0) {
      input?.stepUp();
    } else {
      input?.stepDown();
    }
    // stepUp and stepDown fire no events; tell an auto-saving form about the change.
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  };
}

function read(form: HTMLFormElement): HabitInput {
  const data = new FormData(form);
  return {
    name: String(data.get("name") ?? "").trim(),
    timesPerWeek: Number(data.get("timesPerWeek")),
  };
}

/**
 * Name and weekly target for a habit. With `onSubmit` it is a form with a submit button,
 * for a new habit. With `onChange` it has no buttons and saves as you edit: after a short
 * pause in typing, or at once when a field loses focus.
 */
export function habitForm(options: {
  habit?: HabitInput;
  submitLabel?: string;
  onSubmit?: (input: HabitInput) => void;
  onChange?: (input: HabitInput) => void;
  onCancel?: () => void;
}): TemplateResult {
  const { habit, submitLabel, onSubmit, onChange, onCancel } = options;
  const target = habit?.timesPerWeek ?? 3;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    onSubmit?.(read(event.currentTarget as HTMLFormElement));
  };
  const save = (form: HTMLFormElement) => {
    clearTimeout(saveTimer);
    const input = read(form);
    const changed = input.name !== habit?.name || input.timesPerWeek !== habit?.timesPerWeek;
    const valid = input.name && input.timesPerWeek >= 1 && input.timesPerWeek <= 99;
    if (onChange && changed && valid) {
      onChange(input);
    }
  };
  const autosave = onChange && {
    input: (event: Event) => {
      const form = event.currentTarget as HTMLFormElement;
      clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => save(form), SAVE_PAUSE_MS);
    },
    focusout: (event: Event) => save(event.currentTarget as HTMLFormElement),
  };
  return html`
    <form class="habit-form stack" data-gap="4" @submit=${submit}
      @input=${autosave ? autosave.input : nothing}
      @focusout=${autosave ? autosave.focusout : nothing}>
      <m-input
        name="name"
        label="Habit"
        placeholder="Run, read, stretch…"
        required
        value=${habit?.name ?? ""}
      ></m-input>
      <fieldset class="target">
        <legend>Times per week</legend>
        <div class="stepper">
          <button type="button" class="button" data-variant="secondary" aria-label="Fewer"
            @click=${step(-1)}>−</button>
          <input type="number" name="timesPerWeek" min="1" max="99" required
            aria-label="Times per week" value=${target} />
          <button type="button" class="button" data-variant="secondary" aria-label="More"
            @click=${step(1)}>+</button>
        </div>
      </fieldset>
      ${onSubmit
        ? html`<div class="form-actions">
            <button class="button">${submitLabel}</button>
            ${onCancel
              ? html`<button type="button" class="button" data-variant="secondary"
                  @click=${onCancel}>Cancel</button>`
              : nothing}
          </div>`
        : nothing}
    </form>
  `;
}
