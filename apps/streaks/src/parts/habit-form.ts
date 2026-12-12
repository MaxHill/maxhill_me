import { html, nothing, type TemplateResult } from "lit-html";

export type HabitInput = { name: string; timesPerWeek: number };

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
        <legend>Days per week</legend>
        <div class="target-options">
          ${[1, 2, 3, 4, 5, 6, 7].map(
            (count) => html`
              <label>
                <input type="radio" name="timesPerWeek" value=${count}
                  ?checked=${count === target} />
                <span>${count}</span>
              </label>
            `,
          )}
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
