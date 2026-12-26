import { html } from "lit-html";
import type { MListboxSelectEvent } from "@maxhill/components/m-listbox";

/** A quiet, keyboard-accessible picker using the shared popover and listbox. */
export function picker(options: {
  id: string;
  label: string;
  value: string;
  choices: { value: string; label: string }[];
  onPick: (value: string) => void;
}) {
  const menu = `${options.id}-menu`;
  const selected = options.choices.find((choice) => choice.value === options.value);
  return html`<div class="picker-field">
    <span>${options.label}</span>
    <button type="button" class="picker-button" id=${options.id} popovertarget=${menu}
      aria-haspopup="listbox" aria-label=${options.label}>
      ${selected?.label ?? "Unavailable project"}<span aria-hidden="true">▾</span></button>
    <m-popover-menu id=${menu} popover anchor=${options.id} role="dialog"
      aria-label=${options.label} @toggle=${(event: ToggleEvent) => {
        if (event.newState === "open") {
          (event.currentTarget as HTMLElement).querySelector<HTMLElement>("m-listbox")?.focus();
        }
      }}>
      <m-listbox variant="simple" mode="single-focus" aria-label=${options.label}
        @m-listbox-select=${(event: MListboxSelectEvent) => {
          const trigger = document.getElementById(options.id);
          (event.currentTarget as HTMLElement).closest<HTMLElement>("m-popover-menu")
            ?.hidePopover();
          options.onPick(event.detail.option.value);
          requestAnimationFrame(() => trigger?.focus());
        }}>
        ${options.choices.map((choice) => html`<m-option value=${choice.value}
          ?selected=${choice.value === options.value}>${choice.label}</m-option>`)}
      </m-listbox>
    </m-popover-menu>
  </div>`;
}
