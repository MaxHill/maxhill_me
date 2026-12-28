import { html } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { keyed } from "lit-html/directives/keyed.js";

/** An empty project is a real choice, not the combobox's unselected state. */
export function picker(options: {
  label: string;
  value: string;
  choices: { value: string; label: string }[];
  onPick: (value: string) => void;
}) {
  return keyed(JSON.stringify(options.choices), html`
    <m-combobox class="picker-field" label=${options.label} density="compact" .clearable=${false}
      @m-combobox-change=${(event: CustomEvent<{ selected: string[] }>) => {
        const selected = event.detail.selected[0];
        const value = selected === "no-project" ? "" : selected;
        if (value !== undefined && value !== options.value) { options.onPick(value); }
      }}><svg slot="after" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"
        fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 6 4 4 4-4"/></svg>
      ${options.choices.map((choice) => html`<m-option value=${choice.value || "no-project"}
        ?selected=${live(choice.value === options.value)}>${choice.label}</m-option>`)}
    </m-combobox>`);
}
