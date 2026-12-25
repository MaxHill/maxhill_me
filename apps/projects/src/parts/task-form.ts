import { html, nothing } from "lit-html";
import type { Task } from "../db";

export type TaskInput = Pick<Task, "title" | "description" | "status">;

/** Native controls share the app tokens and keep form validation and keyboard semantics. */
export function taskForm(options: {
  task?: TaskInput;
  onSubmit?: (input: TaskInput) => void;
  onChange?: (field: "title" | "description", value: string, immediate: boolean) => void;
  onStatus?: (status: Task["status"]) => void;
  onCancel?: () => void;
  busy?: boolean;
}) {
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const title = form.elements.namedItem("title") as HTMLInputElement;
    title.setCustomValidity(title.value.trim() ? "" : "Enter a task title.");
    if (!form.reportValidity()) { return; }
    const data = new FormData(form);
    options.onSubmit?.({ title: title.value.trim(),
      description: String(data.get("description") ?? ""),
      status: data.get("status") === "done" ? "done" : "todo" });
  };
  const change = (event: Event) => {
    const input = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (input instanceof HTMLInputElement && input.name === "title") {
      input.setCustomValidity("");
    }
    if (input.name === "title" || input.name === "description") {
      options.onChange?.(input.name, input.value, event.type === "focusout");
    }
  };
  return html`
    <form class="task-form stack" data-gap="4" aria-label=${options.task ? "Edit task" : "New task"}
      @submit=${submit} @input=${change} @focusout=${change}>
      <label class="field">Title (required)
        <input name="title" required .value=${options.task?.title ?? ""}
          placeholder="What needs to happen?" autocomplete="off">
      </label>
      <label class="field">Description (optional)
        <textarea name="description" rows="5" .value=${options.task?.description ?? ""}
          placeholder="Add a little context…"></textarea>
      </label>
      <m-combobox class="task-status-picker" name="status" label="Status" clearable="false"
        value=${options.task?.status ?? "todo"} required
        @m-combobox-select=${(event: CustomEvent<{ option: { value: string } }>) => {
          const status = event.detail.option.value;
          if (status === "todo" || status === "done") { options.onStatus?.(status); }
        }}>
        <span slot="after" aria-hidden="true">▾</span>
        <!-- Keep both choices available when the input displays the current status. -->
        ${(["todo", "done"] as const).map((status) => html`
          <m-option value=${status} data-keywords="todo done"
            aria-label=${status === "todo" ? "Todo" : "Done"}
            ?selected=${(options.task?.status ?? "todo") === status}>
            ${status === "todo" ? "Todo" : "Done"}
          </m-option>`)}
      </m-combobox>
      ${options.onSubmit ? html`<div class="form-actions">
        <button type="submit" class="button" ?disabled=${options.busy}>Create task</button>
        <button type="button" class="button" data-variant="secondary"
          @click=${options.onCancel}>Cancel</button>
      </div>` : nothing}
    </form>`;
}
