import { html, nothing, render, type TemplateResult } from "lit-html";
import { keyed } from "lit-html/directives/keyed.js";
import type { DB, Fragment, Task } from "../db";

let timer: number | undefined;

// The router replaces the notice host on account or workspace changes.
export function notice(source: HTMLElement, message: string, action?: TemplateResult) {
  const host = source.closest("#app")?.querySelector<HTMLElement>(".workspace-notice");
  if (!host?.isConnected) { return; }
  clearTimeout(timer);
  render(html`<div class="toast"><span>${message}</span>${keyed(action, action)}</div>`, host);
  timer = window.setTimeout(() => render(nothing, host), action ? 6000 : 2000);
}

export function offerUndo(source: HTMLElement, db: DB, item: Task | Fragment) {
  const key = item._key;
  const message = "status" in item
    ? `${item.status === "done" ? "Completed" : "Reopened"}: ${item.title}`
    : item.archived ? "Fragment archived." : "Fragment restored.";
  const undo = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await db.write(async (tx) => {
        if ("status" in item) {
          const tasks = tx.table("tasks");
          if ((await tasks.get(key))?.status !== item.status) {
            throw new Error("The task changed or was deleted.");
          }
          await tasks.set(key, { status: item.status === "done" ? "todo" : "done" });
        } else {
          const fragments = tx.table("fragments");
          if ((await fragments.get(key))?.archived !== item.archived) {
            throw new Error("The fragment changed or was deleted.");
          }
          await fragments.set(key, { archived: !item.archived });
        }
      });
      notice(button, "Change undone.");
    } catch (error) { notice(button, `Could not undo: ${String(error)}`); }
  };
  notice(source, message, html`<button type="button" class="quiet-action" @click=${undo}>
    Undo</button>`);
}
