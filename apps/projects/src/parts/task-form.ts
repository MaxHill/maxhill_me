import { html } from "lit-html";
import type { Project, Task } from "../db";

export type TaskInput = Pick<Task, "title" | "description" | "status" | "projectId">;

/** Native controls share the app tokens and keep form validation and keyboard semantics. */
export function taskForm(options: {
  task?: TaskInput;
  onSubmit?: (input: TaskInput) => void;
  onChange?: (field: "title" | "description", value: string, immediate: boolean) => void;
  onStatus?: (status: Task["status"]) => void;
  onClear?: () => void;
  busy?: boolean;
  add?: { expanded: boolean;
    projects: Project[]; projectId: string;
    onToggle: () => void;
    onProject: (projectId: string) => void;
  };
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
      status: "todo",
      ...(options.add?.projectId ? { projectId: options.add.projectId } : {}) });
  };
  const change = (event: Event) => {
    const input = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (input.name === "title") { input.setCustomValidity(""); }
    if (input.name === "title" || input.name === "description") {
      options.onChange?.(input.name, input.value, event.type === "focusout");
    }
  };
  const title = html`<label class="field task-title-field">
        <span>${options.add ? "New task title" : "Title (required)"}</span>
        <input name="title" required .value=${options.task?.title ?? ""}
          placeholder=${options.add ? "Add a task…" : "What needs to happen?"}
          autocomplete="off" enterkeyhint="done">
      </label>`;
  return html`<form class="task-form stack" data-gap="4"
      aria-label=${options.task ? "Edit task" : "New task"} @submit=${submit}
      @input=${change} @focusout=${change}>
      ${options.add ? html`<div class="task-add-row">
        ${title}
        <button type="button" class="button" data-variant="secondary"
          aria-label="Task details" aria-expanded=${options.add.expanded}
          aria-controls="task-add-details" @click=${options.add.onToggle}>
          <span class="details-label">${options.add.expanded ? "Less" : "Details"}</span>
          <span aria-hidden="true">${options.add.expanded ? "↓" : "↑"}</span>
        </button>
        <button type="submit" class="button" ?disabled=${options.busy}>Add task</button>
      </div>
      <div id="task-add-details" class="task-add-details" ?hidden=${!options.add.expanded}
        ?inert=${!options.add.expanded}>
        <div class="stack" data-gap="3">
          <label class="field">Description (optional)<textarea name="description" rows="2"
            placeholder="Add a little context…"></textarea></label>
          <label class="field">Project<select name="projectId" aria-label="Project"
              .value=${options.add.projectId}
              @change=${(event: Event) => options.add?.onProject(
                (event.target as HTMLSelectElement).value)}>
              <option value="" ?selected=${!options.add.projectId}>No project</option>
              ${options.add.projects.map((project) => html`<option value=${project._key}
                ?selected=${options.add?.projectId === project._key}>${project.title}</option>`)}
            </select></label>
          <button type="button" class="button" data-variant="secondary"
            @click=${options.onClear} ?disabled=${options.busy}>Clear draft</button>
        </div>
      </div>` : html`${title}${taskDetails(options.task, options.onStatus)}`}
    </form>`;
}

function taskDetails(task?: TaskInput, onStatus?: (status: Task["status"]) => void) {
  return html`<label class="field">Description (optional)
    <textarea name="description" rows="5" .value=${task?.description ?? ""}
      placeholder="Add a little context…"></textarea>
    </label>
    <m-combobox class="task-status-picker" density="compact" name="status"
      label="Status" clearable="false"
      value=${task?.status ?? "todo"} required
      @m-combobox-select=${(event: CustomEvent<{ option: { value: string } }>) => {
        const status = event.detail.option.value;
        if (status === "todo" || status === "done") { onStatus?.(status); }
      }}>
      <span slot="after" aria-hidden="true">▾</span>
      <!-- Keep both choices available when the input displays the current status. -->
      ${(["todo", "done"] as const).map((status) => html`
        <m-option value=${status} data-keywords="todo done"
          aria-label=${status === "todo" ? "Todo" : "Done"}
          ?selected=${(task?.status ?? "todo") === status}>
          ${status === "todo" ? "Todo" : "Done"}
        </m-option>`)}
    </m-combobox>`;
}
