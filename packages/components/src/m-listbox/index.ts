import { MFormAssociatedElement } from "../utils/m-form-associated-element";
import { BindAttribute } from "@maxhill/web-component-utils";
import { OutsideClickController } from "@maxhill/web-component-utils";
import { query } from "@maxhill/web-component-utils";
import type { MOption } from "../m-option";
import {
  MListboxChangeEvent,
  MListboxFocusChangeEvent,
  MListboxSelectEvent,
  MListboxUnselectedEvent,
} from "./events";
import styles from "./index.css?inline";
import { OptionListController } from "../utils/option-list-controller";

// Re-export events for consumers
export {
  MListboxChangeEvent,
  MListboxFocusChangeEvent,
  MListboxSelectEvent,
  MListboxUnselectedEvent,
} from "./events";
export type {
  MListboxChangeEventDetail,
  MListboxFocusChangeEventDetail,
  MListboxSelectEventDetail,
  MListboxUnselectedEventDetail,
} from "./events";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * A form-associated listbox component for single or multiple selection.
 * Supports keyboard navigation, form integration, and accessible selection patterns.
 *
 * @customElement
 * @tagname m-listbox
 *
 * @slot - The default slot accepts m-option elements
 *
 * @attr {string} name - The form control name for form submission
 * @attr {string} label - Accessible label (also sets aria-label)
 * @attr {string} mode - Selection mode: "single-select" | "single-focus" | "multiple" (default:
 * "single-select")
 * @attr {string} variant - Layout: "inset" (default), "keys", "tags", or "simple".
 * Styling only; mode continues to determine selection and keyboard behavior.
 * @attr {boolean} disabled - Whether the listbox is disabled (inherited from base)
 * @attr {boolean} required - Whether selection is required for form validation (inherited from
 * base)
 * @attr {boolean} readonly - Whether the listbox is readonly (inherited from base)
 * @attr {string} skip - CSS selector for options to skip in keyboard navigation
 * @attr {string} value - Initial value to select
 *
 * @prop {string | string[] | null} value - Current value (string in single-select, array in
 * multiple-select, null when empty)
 * @prop {string[]} selectedValues - Array of all selected option values
 * @prop {MOption[]} selectedOptions - Array of all selected option elements
 * @prop {MOption[]} options - Array of all available option elements
 * @prop {string} mode - Selection mode: "single-select" | "single-focus" | "multiple"
 * @prop {boolean} disabled - Whether the listbox is disabled
 * @prop {boolean} required - Whether selection is required
 * @prop {boolean} readonly - Whether the listbox is readonly
 * @prop {HTMLFormElement | null} form - The associated form element (readonly)
 * @prop {string} name - The form control name
 * @prop {string} label - The accessible label
 *
 * @fires {MListboxSelectEvent} m-listbox-select - Fired when an option is selected. Detail: {
 * option: MOption }
 * @fires {MListboxUnselectedEvent} m-listbox-unselected - Fired when an option is unselected.
 * Detail: { option: MOption }
 * @fires {MListboxChangeEvent} m-listbox-change - Fired when the selection changes. Detail: {
 * option: MOption | null, selected: string[] }
 * @fires {MListboxFocusChangeEvent} m-listbox-focus-change - Fired when focus moves to a
 * different option. Detail: { option: MOption | null }
 * @fires {Event} change - Standard change event (bubbles)
 * @fires {MInvalidEvent} m-invalid - Fired when validation fails (inherited). Detail: { validity,
 * validationMessage, value }
 *
 * @example
 * ```html
 * <!-- Single selection -->
 * <m-listbox name="fruit" label="Choose a fruit">
 *   <m-option value="apple">Apple</m-option>
 *   <m-option value="banana">Banana</m-option>
 *   <m-option value="orange">Orange</m-option>
 * </m-listbox>
 *
 * <!-- Multiple selection -->
 * <m-listbox name="colors" label="Choose colors" mode="multiple">
 *   <m-option value="red">Red</m-option>
 *   <m-option value="green">Green</m-option>
 *   <m-option value="blue">Blue</m-option>
 * </m-listbox>
 *
 * <!-- With validation -->
 * <m-listbox name="country" label="Country" required>
 *   <m-option value="us">United States</m-option>
 *   <m-option value="uk">United Kingdom</m-option>
 * </m-listbox>
 * ```
 */
export class MListbox extends MFormAssociatedElement {
  static tagName = "m-listbox";

  @BindAttribute()
  mode: "single-select" | "single-focus" | "multiple" = "single-select";

  @BindAttribute()
  variant: "inset" | "keys" | "tags" | "simple" = "inset";

  @BindAttribute()
  skip?: string;

  private tabIndexBeforeDisable: string | null = null;

  private outsideClickController?: OutsideClickController;
  private list: OptionListController;

  @query("label")
  private labelElement?: HTMLLabelElement;

  /*** ----------------------------
   *  Getters
   * ----------------------------- */
  /**
   * Returns all available option elements in the listbox.
   * Includes both selected and unselected options.
   * Excludes hidden and disabled options based on the skip attribute.
   */
  get options(): MOption[] {
    return this.list.options;
  }

  /**
   * Returns all currently selected option elements.
   * In single-select mode, returns array with 0 or 1 element.
   * In multiple-select mode, returns array with 0 or more elements.
   */
  get selectedOptions(): MOption[] {
    return this.list.selectedOptions;
  }

  /**
   * Returns the values of all currently selected options.
   * In single-select mode, returns array with 0 or 1 string.
   * In multiple-select mode, returns array with 0 or more strings.
   */
  get selectedValues(): string[] {
    return this.list.selectedValues;
  }

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    shadow.adoptedStyleSheets = [baseStyleSheet];

    this.list = new OptionListController(this, {
      selector: () => {
        const base = "m-option:not([hidden]):not([disabled])";
        return this.skip ? `${base}:not(${this.skip})` : base;
      },
      mode: () => this.mode,
      events: {
        select: (option) => new MListboxSelectEvent({ option }),
        unselect: (option) => new MListboxUnselectedEvent({ option }),
        change: (option, selected) => new MListboxChangeEvent({ option, selected }),
        focus: (option) => new MListboxFocusChangeEvent({ option }),
      },
    });
  }

  private render() {
    this.shadowRoot!.innerHTML = `
            ${this.label ? ` <label part="label">${this.label}</label>` : ""}
            <div part="input-wrapper" class="input-wrapper"><slot></slot></div>
        `;
  }

  /*** ----------------------------
   *  Focus Management
   * ----------------------------- */
  /**
   * Sets virtual focus to a specific option.
   * Updates aria-activedescendant and triggers focus state on the option.
   * Does nothing if option is null.
   *
   * @param option - The option to focus, or null to do nothing
   */
  setFocus(option: MOption | null): void {
    if (!option) {
      return;
    }
    this.list.manager.focus(option);
  }

  /**
   * Moves virtual focus to the first available option.
   * Wraps to first if already at the end.
   */
  focusFirst(): void {
    this.list.manager.focusFirst();
  }

  /**
   * Moves virtual focus to the last available option.
   * Wraps to last if already at the beginning.
   */
  focusLast(): void {
    this.list.manager.focusLast();
  }

  /**
   * Moves virtual focus to the next option in the list.
   * Wraps to the first option if currently on the last.
   */
  focusNext(): void {
    this.list.manager.focusNext();
  }

  /**
   * Moves virtual focus to the previous option in the list.
   * Wraps to the last option if currently on the first.
   */
  focusPrev(): void {
    this.list.manager.focusPrev();
  }

  /**
   * Removes virtual focus from all options.
   * Clears the aria-activedescendant attribute.
   */
  focusBlur(): void {
    this.list.manager.focusBlur();
  }

  /*** ----------------------------
   *  Selection Management
   * ----------------------------- */
  /**
   * Selects the currently focused option.
   * In single-select mode, deselects all other options.
   * In multiple-select mode, toggles the focused option's selection.
   */
  selectFocused(): void {
    this.list.change((manager) => manager.selectFocused());
  }

  /**
   * Selects the first available option.
   * In single-select mode, deselects all other options.
   */
  selectFirst(): void {
    this.list.change((manager) => manager.selectFirst());
  }

  /**
   * Selects the last available option.
   * In single-select mode, deselects all other options.
   */
  selectLast(): void {
    this.list.change((manager) => manager.selectLast());
  }

  /**
   * Selects the next option after the currently selected one.
   * In single-select mode, deselects all other options.
   * Wraps to first if currently on last.
   */
  selectNext(): void {
    this.list.change((manager) => manager.selectNext());
  }

  /**
   * Selects the previous option before the currently selected one.
   * In single-select mode, deselects all other options.
   * Wraps to last if currently on first.
   */
  selectPrev(): void {
    this.list.change((manager) => manager.selectPrev());
  }

  /*** ----------------------------
   *  Lifecycle
   * ----------------------------- */
  connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute("tabindex")) {
      this.tabIndex = 0;
    }
    this.setAttribute("role", "listbox");

    this.render();

    if (this.mode === "multiple") {
      this.setAttribute("aria-multiselectable", "true");
    }

    if (this.disabled) {
      this.setAttribute("aria-disabled", "true");
      this.tabIndexBeforeDisable = this.getAttribute("tabindex");
      this.setAttribute("tabindex", "-1");
    }

    this.addEventListener("keydown", this.handleKeydown);
    this.addEventListener("focus", this.handleFocus, true);
    this.addEventListener("blur", this.handleBlur, true);
    this.list.connect();

    // Setup label click to focus the component
    if (this.labelElement) {
      this.labelElement.addEventListener("click", this.handleLabelClick);
    }

    this.outsideClickController = new OutsideClickController(this, () => {
      this.blur();
    });
    this.outsideClickController.connect();

    this.list.initialize();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener("keydown", this.handleKeydown);
    this.removeEventListener("focus", this.handleFocus, true);
    this.removeEventListener("blur", this.handleBlur, true);
    this.list.disconnect();

    if (this.labelElement) {
      this.labelElement.removeEventListener("click", this.handleLabelClick);
    }

    this.outsideClickController?.disconnect();
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    // Capture before the base callback replaces tabindex with -1.
    if (name === "disabled" && this.disabled) {
      this.tabIndexBeforeDisable = this.getAttribute("tabindex");
    }
    super.attributeChangedCallback(name, oldValue, newValue);

    if (name === "label") {
      // Set aria-label for accessibility (base class sets internals.ariaLabel)
      this.setAttribute("aria-label", newValue || "");
    }
    if (name === "skip") {
      this.list.rebuild();
    }
    if (name === "mode") {
      this.list.rebuild();
      this.list.clear();
      this.value = null;
      if (this.mode === "multiple") {
        this.setAttribute("aria-multiselectable", "true");
      } else {
        this.removeAttribute("aria-multiselectable");
      }
    }
    if (name === "disabled") {
      if (this.disabled) {
        this.setAttribute("aria-disabled", "true");
        this.setAttribute("tabindex", "-1");
      } else {
        this.removeAttribute("aria-disabled");
        if (this.tabIndexBeforeDisable !== null) {
          this.setAttribute("tabindex", this.tabIndexBeforeDisable);
          this.tabIndexBeforeDisable = null;
        } else if (!this.hasAttribute("tabindex")) {
          this.setAttribute("tabindex", "0");
        }
      }
    }
    if (name === "value" && newValue) {
      requestAnimationFrame(() => {
        const matchingOption = this.options.find(
          (option) => option.value === newValue,
        );
        if (matchingOption && !matchingOption.selected) {
          this.select(matchingOption);
        }
      });
    }
  }

  /*** ----------------------------
   *  Form association
   * ----------------------------- */

  formResetCallback(): void {
    this.list.clear();
    super.formResetCallback(); // Revalidate after clearing selection.
    if (this.value === null) {
      this.internals.setFormValue(null);
    }
  }

  /**
   * Validates the listbox value.
   * Checks if required attribute is set and no value is selected.
   */
  protected updateValidity(): void {
    if (this.required && this.selectedValues.length === 0) {
      this.updateValidationState(
        { valueMissing: true },
        "Please select an option.",
      );
    } else {
      this.updateValidationState({}, "");
    }
  }

  /*** ----------------------------
   *  Selection Management
   * ----------------------------- */
  /**
   * Selects or toggles selection of a list box option.
   * In single-select mode, deselects all other options and selects the target option.
   * In multiple-select mode, toggles the selection state of the target option.
   * Dispatches m-listbox-select, m-listbox-unselected, and m-listbox-change events.
   *
   * @param option - The option to select or toggle
   */
  select(option: MOption | null): void {
    this.list.select(option);
  }

  /*** ----------------------------
   *  Event Handlers
   * ----------------------------- */
  private handleLabelClick = () => {
    this.focus();
  };

  private handleKeydown = (event: KeyboardEvent) => {
    this.list.change((manager) => manager.handleKeydown(event));
  };

  private handleFocus = () => {
    if (!this.list.manager.focusedElement) {
      this.focusFirst();
    }
  };

  private handleBlur = () => {
    this.focusBlur();
  };
}

// Auto-define when using default import
MListbox.define();

export default MListbox;
