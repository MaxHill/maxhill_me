import { html, nothing, type TemplateResult } from "lit-html";

export type HabitInput = { name: string; timesPerWeek: number };

/** Make a stepper button change the number input next to it. */
function step(direction: 1 | -1) {
  return (event: Event) => {
    const input = (event.currentTarget as HTMLElement).parentElement?.querySelector("input");
    if (direction > 0) {
      input?.stepUp();
    } else {
      input?.stepDown();
    }
  };
}

/** Name and weekly target for a new or existing habit. */
export function habitForm(options: {
  habit?: HabitInput;
  submitLabel: string;
  onSubmit: (input: HabitInput) => void;
  onCancel?: () => void;
}): TemplateResult {
  const { habit, submitLabel, onSubmit, onCancel } = options;
  const target = habit?.timesPerWeek ?? 3;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    onSubmit({
      name: String(data.get("name") ?? "").trim(),
      timesPerWeek: Number(data.get("timesPerWeek")),
    });
  };
  return html`
    <form class="habit-form stack" data-gap="4" @submit=${submit}>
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
      <div class="form-actions">
        <button class="button">${submitLabel}</button>
        ${onCancel
          ? html`<button type="button" class="button" data-variant="secondary" @click=${onCancel}>
              Cancel
            </button>`
          : nothing}
      </div>
    </form>
  `;
}
