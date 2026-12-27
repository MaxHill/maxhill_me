import { html } from "lit-html";
import type { Task } from "../db";
import { picker } from "./picker";

export function taskForm(options: {
  task: Task;
  onChange: (field: "title" | "description", value: string, immediate: boolean) => void;
  onStatus: (status: Task["status"]) => void;
}) {
  const change = (event: Event) => {
    const input = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (input.name === "title" || input.name === "description") {
      options.onChange(input.name, input.value, event.type === "focusout");
    }
  };
  return html`<form class="task-form stack" data-gap="4" aria-label="Edit task"
      @submit=${(event: Event) => event.preventDefault()} @input=${change} @focusout=${change}>
    <label class="field">Title (required)
      <input name="title" required .value=${options.task.title} autocomplete="off">
    </label>
    <label class="field">Description (optional)
      <textarea name="description" rows="4" .value=${options.task.description}
        placeholder="Add a little context…"></textarea>
    </label>
    ${picker({ label: "Status", value: options.task.status,
      choices: [{ value: "todo", label: "Todo" }, { value: "done", label: "Done" }],
      onPick: (status) => {
        if (status === "todo" || status === "done") { options.onStatus(status); }
      },
    })}
  </form>`;
}
