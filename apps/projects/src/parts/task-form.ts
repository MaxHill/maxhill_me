import { html } from "lit-html";
import type { MInput } from "@maxhill/components/m-input";
import type { MTextarea } from "@maxhill/components/m-textarea";
import type { Task } from "../db";
import { picker } from "./picker";

export function taskForm(options: {
  task: Task;
  onChange: (field: "title" | "description", value: string, immediate: boolean) => void;
  onStatus: (status: Task["status"]) => void;
}) {
  const change = (event: Event) => {
    const input = event.target as MInput | MTextarea;
    if (input.name === "title" || input.name === "description") {
      options.onChange(input.name, String(input.value ?? ""), event.type === "focusout");
    }
  };
  return html`<form class="task-form stack" data-gap="4" aria-label="Edit task"
      @submit=${(event: Event) => event.preventDefault()} @input=${change} @focusout=${change}>
    <m-input class="field" label="Title (required)" name="title" required
      .value=${options.task.title} autocomplete="off"></m-input>
    <m-textarea class="field" label="Description (optional)" name="description" rows="4"
      .value=${options.task.description} placeholder="Add a little context…"></m-textarea>
    ${picker({ label: "Status", value: options.task.status,
      choices: [{ value: "todo", label: "Todo" }, { value: "done", label: "Done" }],
      onPick: (status) => {
        if (status === "todo" || status === "done") { options.onStatus(status); }
      },
    })}
  </form>`;
}
