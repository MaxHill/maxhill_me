import { html } from "lit-html";
import type { DB, Fragment, Project, Task } from "../db";
import { moveRow } from "../order";
import { notice } from "./notice";

type Row = Task | Project | Fragment;

export function listHeading(id: string, label: string, count: number) {
  return html`<div class="list-heading">
    <h2 id=${`group-${id}`}>${label}<span class="count">${count}</span></h2>
    ${count < 2 ? "" : html`<button type="button" id=${`reorder-${id}`} class="quiet-action"
      aria-pressed="false" @click=${(event: Event) => {
        const button = event.currentTarget as HTMLButtonElement;
        button.ariaPressed = String(button.ariaPressed !== "true");
      }}><span>Reorder</span><span>Done</span></button>
      <m-command command="click" commandfor=${`#reorder-${id}`} data-group="Order"
        data-label=${`Toggle reorder: ${label}`}></m-command>`}
  </div>`;
}

export function reorder<T extends Row>(options: {
  db: DB;
  table: Parameters<typeof moveRow>[0]["table"];
  projectId?: string | null;
  rows: T[];
  visible: T[];
  row: T;
  label: string;
  result: (message: string, error: boolean) => void;
}) {
  const { db, table, projectId = null, rows, visible, row, label, result } = options;
  if (visible.length < 2) { return ""; }
  const index = visible.indexOf(row);
  const id = `move-${table}-${row._key}`;
  const menu = `${id}-menu`;
  const move = async (offset: number) => {
    const target = visible[index + offset];
    const handle = document.getElementById(id) as HTMLButtonElement;
    if (!target || !handle || handle.dataset["moving"] !== undefined) { return; }
    handle.dataset["moving"] = "";
    try {
      await moveRow({ db, table, projectId, rows, source: row, target, after: offset > 0 });
      result("", false);
      notice(handle, `Moved ${label} to ${index + offset + 1} of ${visible.length}.`);
    } catch (error) {
      result(`Could not move ${label}. ${error instanceof Error ? error.message : error}`, true);
    } finally {
      delete handle.dataset["moving"];
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) { handle.focus({ preventScroll: true }); }
      });
    }
  };
  return html`<button id=${id} type="button" class="icon-button drag-handle"
    aria-label=${`Move ${label}`} aria-keyshortcuts="ArrowUp ArrowDown"
    title="Drag, or use the arrow keys, to reorder" popovertarget=${menu}
    @reorder=${(event: CustomEvent<{ offset: number }>) => void move(event.detail.offset)}>
    <svg width="12" height="18" viewBox="0 0 12 18" aria-hidden="true" fill="currentColor">
      <circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/>
      <circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/>
      <circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/>
    </svg></button>
    <m-popover-menu id=${menu} popover anchor=${id} class="reorder-menu"
      role="group" aria-label=${`Move ${label}`}>
      ${[-1, 1].map((offset) => html`<button type="button" class="quiet-action"
        ?disabled=${!visible[index + offset]} @click=${() => {
          document.getElementById(menu)?.hidePopover();
          document.getElementById(id)?.focus();
          void move(offset);
        }}>${offset < 0 ? "Move up" : "Move down"}</button>`)}
    </m-popover-menu>`;
}
