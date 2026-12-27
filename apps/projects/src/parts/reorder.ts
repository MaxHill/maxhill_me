import { html } from "lit-html";
import type { DB, Fragment, Project, Task } from "../db";
import { moveRow } from "../order";

type Row = Task | Project | Fragment;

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
      result(`Moved ${label} to ${index + offset + 1} of ${visible.length}.`, false);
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
