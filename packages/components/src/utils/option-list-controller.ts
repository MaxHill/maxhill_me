import type { MOption } from "../m-option";
import type { MFormAssociatedElement } from "./m-form-associated-element";
import {
  OptionListManager,
  type OptionLike,
  type SelectionMode,
  type SelectionResult,
} from "./option-list-manager";

/** The events a host sends; each component keeps its own names and details. */
export interface OptionListEvents {
  select(option: MOption): Event;
  unselect(option: MOption): Event;
  change(option: MOption, selected: string[]): Event;
  focus(option: MOption | null): Event;
}

export interface OptionListConfig {
  /** Selector for the options that navigation and selection may reach. */
  selector(): string;
  mode(): SelectionMode;
  events: OptionListEvents;
  /** Runs after every selection change, from the user or from code. */
  afterSelect?(): void;
  /** Runs after an option receives virtual focus. */
  afterFocus?(option: MOption): void;
}

const findOption = (event: Event) =>
  event.composedPath().find((el) => (el as HTMLElement).tagName === "M-OPTION") as
    | MOption
    | undefined;

/**
 * Keeps a host's m-option children, value, and selection events in step.
 * Every change to selection goes through `change()`, so an option's own
 * selected-change event is only handled when code outside the host set it.
 */
export class OptionListController {
  manager: OptionListManager;
  private changing = false;

  constructor(
    private host: MFormAssociatedElement,
    private config: OptionListConfig,
  ) {
    this.manager = this.createManager();
  }

  get options(): MOption[] {
    return this.manager.options as MOption[];
  }

  /**
   * Every selected, enabled option, including ones that navigation skips,
   * such as options a combobox filter hides.
   */
  get selectedOptions(): MOption[] {
    return [...this.host.querySelectorAll<MOption>("m-option")].filter(
      (option) => option.selected && !option.disabled,
    );
  }

  get selectedValues(): string[] {
    return this.selectedOptions.map((option) => option.value).filter(Boolean);
  }

  /** Rebuilds the manager after the selector or mode changes. */
  rebuild(): void {
    this.manager = this.createManager();
  }

  connect(): void {
    this.host.addEventListener("click", this.handleClick);
    this.host.addEventListener("mouseover", this.handleMouseOver);
    this.host.addEventListener("mouseout", this.handleMouseOut);
    this.host.addEventListener("m-option-selected-change", this.handleOptionChange);
  }

  disconnect(): void {
    this.host.removeEventListener("click", this.handleClick);
    this.host.removeEventListener("mouseover", this.handleMouseOver);
    this.host.removeEventListener("mouseout", this.handleMouseOut);
    this.host.removeEventListener("m-option-selected-change", this.handleOptionChange);
  }

  /** Runs a manager action that may change selection, such as selectNext. */
  change(action: (manager: OptionListManager) => void): void {
    const wasChanging = this.changing;
    this.changing = true;
    try {
      action(this.manager);
    } finally {
      this.changing = wasChanging;
    }
  }

  select(option: MOption | null): void {
    if (!option) {
      return;
    }
    if (!this.options.includes(option)) {
      console.error(`Attempted to select option not in this ${this.host.localName}`, option);
      return;
    }
    if (option.disabled) {
      console.warn("Attempted to select disabled option", option);
      return;
    }
    this.change((manager) => manager.select(option));
  }

  /** Takes the value from the value attribute, or else from selected options. */
  initialize(): void {
    const valueAttr = this.host.getAttribute("value");
    if (valueAttr) {
      const match = this.options.find((option) => option.value === valueAttr);
      if (match && !match.selected) {
        this.select(match);
      }
      return;
    }
    const selected = this.selectedValues;
    if (selected.length > 0) {
      this.host.value = this.isMultiple() ? selected : selected[0];
    }
  }

  /** Deselects every option without sending events. */
  clear(): void {
    this.change(() => {
      for (const option of this.options) {
        option.selected = false;
      }
    });
    this.manager.focusedElement = null;
  }

  private isMultiple(): boolean {
    return this.config.mode() === "multiple";
  }

  private valueFrom(selected: string[]): string | string[] | null {
    return this.isMultiple() ? selected : (selected[0] ?? null);
  }

  private createManager(): OptionListManager {
    return new OptionListManager(
      this.host,
      this.config.selector(),
      {
        selectCallback: (result) => this.handleSelect(result),
        focusCallback: (option) => this.handleFocus(option),
      },
      this.config.mode(),
    );
  }

  private handleSelect(result: SelectionResult): void {
    const option = result.itemToSelect as MOption;
    const deselected = [
      ...(result.itemsToDeselect as MOption[]),
      ...this.deselectOthers(option),
    ];
    this.announce(option, deselected);
    const selected = this.selectedValues;
    this.host.value = this.valueFrom(selected);
    this.dispatchChange(option, selected);
  }

  private handleFocus(option: OptionLike | null): void {
    const { events } = this.config;
    if (!option) {
      this.host.removeAttribute("aria-activedescendant");
      this.host.dispatchEvent(events.focus(null));
      return;
    }
    if (!option.id) {
      console.error("MOption missing required id attribute", option);
      return;
    }
    this.host.setAttribute("aria-activedescendant", option.id);
    this.host.dispatchEvent(events.focus(option as MOption));
    this.config.afterFocus?.(option as MOption);
  }

  /** Handles option.selected set by code outside the host. */
  private handleOptionChange = (event: Event): void => {
    const option = event.target as MOption;
    if (this.changing || option.localName !== "m-option" || option.disabled) {
      return;
    }
    this.announce(option, this.deselectOthers(option));
    const selected = this.selectedValues;
    const next = this.valueFrom(selected);
    if (!sameValue(this.host.value, next)) {
      this.host.value = next;
      this.dispatchChange(option, selected);
    } else {
      this.config.afterSelect?.();
    }
  };

  /** In single modes, deselects every other option, including skipped ones. */
  private deselectOthers(option: MOption): MOption[] {
    if (this.isMultiple() || !option.selected) {
      return [];
    }
    const others = this.selectedOptions.filter((other) => other !== option);
    this.change(() => {
      for (const other of others) {
        other.selected = false;
      }
    });
    return others;
  }

  private announce(option: MOption, deselected: MOption[]): void {
    const { events } = this.config;
    for (const other of deselected) {
      this.host.dispatchEvent(events.unselect(other));
    }
    this.host.dispatchEvent(option.selected ? events.select(option) : events.unselect(option));
  }

  private dispatchChange(option: MOption, selected: string[]): void {
    this.host.dispatchEvent(this.config.events.change(option, selected));
    this.host.dispatchEvent(new Event("change", { bubbles: true }));
    this.config.afterSelect?.();
  }

  private handleClick = (event: MouseEvent): void => {
    const option = findOption(event);
    if (!option || option.disabled) {
      return;
    }
    if (this.isMultiple()) {
      this.manager.focus(option);
    }
    this.select(option);
  };

  private handleMouseOver = (event: MouseEvent): void => {
    const option = findOption(event);
    if (option && !option.disabled && this.manager.focusedElement !== option) {
      this.manager.focus(option);
    }
  };

  private handleMouseOut = (event: MouseEvent): void => {
    const option = findOption(event);
    if (option && !option.disabled && this.manager.focusedElement === option) {
      this.manager.focusBlur();
    }
  };
}

function sameValue(a: string | string[] | null, b: string | string[] | null): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  return a === b;
}
