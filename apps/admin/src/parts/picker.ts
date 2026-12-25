import { html, type TemplateResult } from "lit-html";
import type { MListboxSelectEvent } from "@maxhill/components/m-listbox";

type Option = { value: string; label: string; selected?: boolean };

/**
 * A quiet text button that opens a listbox in a popover. Picking an option closes it
 * and calls `onPick`. `id` must be unique on the page.
 */
export function picker({ id, label, trigger, options, onPick }: {
  id: string;
  label: string;
  trigger: string;
  options: Option[];
  onPick: (value: string) => void;
}): TemplateResult {
  const menuId = `${id}-menu`;
  const pick = (event: MListboxSelectEvent) => {
    (event.currentTarget as HTMLElement).closest<HTMLElement>("m-popover-menu")?.hidePopover();
    onPick(event.detail.option.value);
  };
  // Move focus into the list on open, so arrow keys and Enter work at once.
  const focusList = (event: ToggleEvent) => {
    if (event.newState === "open") {
      (event.currentTarget as HTMLElement).querySelector<HTMLElement>("m-listbox")?.focus();
    }
  };
  return html`
    <button type="button" class="picker-button" id=${id} popovertarget=${menuId}
      aria-haspopup="listbox" aria-label=${label}
      >${trigger}<span aria-hidden="true">▾</span></button>
    <m-popover-menu id=${menuId} popover anchor=${id} role="dialog" aria-label=${label}
      @toggle=${focusList}>
      <m-listbox variant="simple" mode="single-focus" aria-label=${label} @m-listbox-select=${pick}>
        ${options.map((option) => html`
          <m-option value=${option.value} ?selected=${option.selected}>${option.label}</m-option>`)}
      </m-listbox>
    </m-popover-menu>
  `;
}
