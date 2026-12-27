import { MFormAssociatedElement } from "../utils/m-form-associated-element";
import { BindAttribute } from "@maxhill/web-component-utils";
import { query } from "@maxhill/web-component-utils";
import { OutsideClickController } from "@maxhill/web-component-utils";
import { OptionListController } from "../utils/option-list-controller";
import styles from "./index.css?inline";
import MOption from "../m-option";
import {
  MComboboxSelectEvent,
  MComboboxUnselectedEvent,
  MComboboxChangeEvent,
  MComboboxFocusChangeEvent,
} from "./events";
import {
  autoUpdate,
  computePosition,
  flip,
  size,
} from "@floating-ui/dom";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * A form-associated combobox built on m-listbox and m-search-list
 *
 * @customElement
 * @tagname m-combobox
 *
 * @slot - Default slot for m-option elements
 * @slot after - Content after the input element (icons, buttons)
 *
 * @attr {string} name - The form control name
 * @attr {boolean} disabled - Whether the combobox is disabled
 * @attr {boolean} multiple - Whether multiple items can be selected
 * @attr {string} value - The value of the selected item (or comma-separated values in multiple
 * mode)
 * @attr {string} label - Accessible label for the combobox
 * @attr {string} placeholder - Placeholder text for the input
 * @attr {boolean} clearable - Shows a clear button when input has value (default: true)
 * @attr {string} autocomplete - Autocomplete hint (e.g., email, username)
 * @attr {number} size - Visual width in characters
 * @attr {string} density - "compact" reduces input padding for short choices.
 * @attr {boolean} autofocus - Automatically focuses the input on page load
 *
 * @prop {string | string[] | null} value - The value from the listbox
 * @prop {boolean} multiple - Whether multiple selection is enabled
 * @prop {HTMLFormElement | null} form - The associated form element
 * @prop {string} name - The form control name
 *
 * @fires m-combobox-change - Fired when the selection changes
 */
export class MCombobox extends MFormAssociatedElement {
  static tagName = "m-combobox";

  @BindAttribute()
  multiple: boolean = false;

  @BindAttribute()
  debounce: number = 150;

  @BindAttribute()
  placeholder?: string;

  @BindAttribute()
  clearable: boolean = true;

  @BindAttribute()
  autocomplete?: string;

  @BindAttribute()
  size?: number;

  @BindAttribute()
  autofocus: boolean = false;

  private popoverCleanup?: () => void;
  private outsideClickController?: OutsideClickController;
  private list: OptionListController;

  @query("#popover")
  private popoverElement!: HTMLDivElement;

  @query("#multi-select-list")
  private multiSelectListElement!: HTMLDivElement;

  @query("m-input")
  private inputElement!: HTMLInputElement;

  @query("m-search-list")
  private searchListElement!: HTMLElement & { filter: (query?: string) => void };

  /*** ----------------------------
   *  Property Getters
   * ----------------------------- */
  get options(): MOption[] {
    return this.list.options;
  }

  get selectedOptions(): MOption[] {
    return this.list.selectedOptions;
  }

  get selectedValues(): string[] {
    return this.list.selectedValues;
  }

  /*** ----------------------------
   *  Focus Management
   * ----------------------------- */
  setFocus(option: MOption | null): void {
    if (!option) {
      return;
    }
    this.list.manager.focus(option);
  }

  focusFirst(): void {
    this.list.manager.focusFirst();
  }

  focusLast(): void {
    this.list.manager.focusLast();
  }

  focusNext(): void {
    this.list.manager.focusNext();
  }

  focusPrev(): void {
    this.list.manager.focusPrev();
  }

  focusBlur(): void {
    this.list.manager.focusBlur();
  }

  get focusedElement(): MOption | null {
    return this.list.manager.focusedElement as MOption | null;
  }

  set focusedElement(el: MOption | null) {
    if (el) {
      this.list.manager.focus(el);
    } else {
      this.list.manager.focusBlur();
    }
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open", delegatesFocus: true });
    this.shadowRoot!.adoptedStyleSheets = [baseStyleSheet];
    this.list = new OptionListController(this, {
      selector: () =>
        "m-option:not([hidden]):not([disabled]):not([data-match='false'])",
      // Arrow keys move focus only; Enter or Space selects.
      mode: () => (this.multiple ? "multiple" : "single-focus"),
      events: {
        select: (option) => new MComboboxSelectEvent({ option, selected: true }),
        unselect: (option) => new MComboboxUnselectedEvent({ option, selected: false }),
        change: (_option, selected) => new MComboboxChangeEvent({ selected }),
        focus: (option) => new MComboboxFocusChangeEvent({ option }),
      },
      afterSelect: () => {
        this.syncInputFromSelection();
        if (!this.multiple) {
          this._hidePopover();
        }
      },
      afterFocus: () => this._showPopover(),
    });
  }

  connectedCallback() {
    super.connectedCallback(); // Initialize form association

    this.render();

    this.setAttribute("role", "combobox");
    this.setAttribute("aria-haspopup", "listbox");
    this.setAttribute("aria-expanded", "false");
    this.setAttribute("aria-autocomplete", "list");

    if (this.popoverElement) {
      this.setAttribute("aria-controls", "popover");
    }

    if (!this.hasAttribute("tabindex")) {
      this.setAttribute("tabindex", "0");
    }

    if (this.label) {
      this.setAttribute("aria-label", this.label);
    }

    this.addEventListener("keydown", this.handleKeydown);
    this.addEventListener("input", this.handleInput);
    this.addEventListener("click", this.handleInputClick);
    this.list.connect();

    this.addEventListener("focus", this.handleFocus, true);
    this.addEventListener("blur", this.handleBlur, true);

    this.outsideClickController = new OutsideClickController(this, () => {
      if (this.popoverElement?.matches(":popover-open")) {
        this.blur();
      }
    });
    this.outsideClickController.connect();

    this.initializeSelection();
  }

  private initializeSelection() {
    this.list.initialize();
    if (this.multiple && this.selectedValues.length === 0) {
      this.value = [];
    }
    this.syncInputFromSelection();
    this.updateValidity();
  }

  disconnectedCallback() {
    super.disconnectedCallback(); // Clean up form association

    this.removeEventListener("keydown", this.handleKeydown);
    this.removeEventListener("input", this.handleInput);
    this.removeEventListener("click", this.handleInputClick);
    this.list.disconnect();

    this.removeEventListener("focus", this.handleFocus, true);
    this.removeEventListener("blur", this.handleBlur, true);

    this.outsideClickController?.disconnect();
    this.popoverCleanup?.();
  }

  attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    super.attributeChangedCallback(name, oldValue, newValue);

    if (name === "label") {
      if (newValue) {
        this.setAttribute("aria-label", newValue);
        // TODO: maybe this is not needed?
        if (this.inputElement) {
          this.inputElement.setAttribute("label", newValue);
        }
      } else {
        this.removeAttribute("aria-label");
        // TODO: maybe this is not needed?
        if (this.inputElement) {
          this.inputElement.removeAttribute("label");
        }
      }
    }

    // Forward input-related attributes to m-input element
    const inputForwardAttributes = [
      "placeholder",
      "autocomplete",
      "size",
      "autofocus",
      "clearable",
      "disabled",
      "readonly",
    ];
    if (inputForwardAttributes.includes(name)) {
      if (this.inputElement) {
        if (newValue !== null) {
          this.inputElement.setAttribute(name, newValue);
        } else {
          this.inputElement.removeAttribute(name);
        }
      }
    }

    // Handle multiple attribute changes
    if (name === "multiple") {
      this.list.rebuild();
      // Before the first render, connectedCallback sets up selection instead.
      if (this.inputElement) {
        this.list.clear();
        this.value = this.multiple ? [] : null;
        this.syncInputFromSelection();
      }
    }
  }

  /*** ----------------------------
   *  Popover Management
   * ----------------------------- */
  private updatePosition = () => {
    const field = this.inputElement.shadowRoot!.querySelector<HTMLElement>(".input-wrapper")!;
    void computePosition(field, this.popoverElement, {
      placement: "bottom",
      middleware: [
        flip(),
        size({
          apply({ rects, availableHeight, elements }) {
            // Change styles, e.g.
            Object.assign(elements.floating.style, {
              width: `${rects.reference.width}px`,
              maxHeight: `min(${availableHeight}px, 300px)`,
            });
          },
        }),
      ],
    })
      .then(({ x, y, placement }) => {
        this.setAttribute("data-side", placement.startsWith("top") ? "top" : "bottom");
        Object.assign(this.popoverElement.style, {
          left: `${x}px`,
          top: `${y}px`,
        });
      })
      .catch((error: unknown) => {
        console.error("Unable to position combobox popover", error);
      });
  };
  private _showPopover(): void {
    if (!this.popoverElement) {
      return;
    }
    if (this.disabled) {
      return;
    } // Don't show popover when disabled
    this.popoverElement.showPopover();
    this.setAttribute("aria-expanded", "true");

    this.popoverCleanup = autoUpdate(
      this,
      this.popoverElement,
      this.updatePosition,
    );
  }

  private _hidePopover(): void {
    this.popoverElement?.hidePopover();
    this.popoverCleanup?.();
    this.focusBlur();
    this.setAttribute("aria-expanded", "false");
  }

  /*** ----------------------------
   *  Selection Management
   * ----------------------------- */
  private syncInputFromSelection(): void {
    if (this.multiple) {
      this.renderMultiselect();
    } else if (!this.multiple && this.selectedValues.length > 0) {
      this.inputElement.value =
        this.selectedOptions[0]?.textContent?.trim() || "";
    } else if (!this.multiple && this.selectedValues.length === 0) {
      this.inputElement.value = "";
    }
  }

  select(item: MOption): void {
    this.list.select(item);
  }

  selectFocused(): void {
    this.list.change((manager) => manager.selectFocused());
  }

  selectFirst(): void {
    this.list.change((manager) => manager.selectFirst());
  }

  selectLast(): void {
    this.list.change((manager) => manager.selectLast());
  }

  selectNext(): void {
    this.list.change((manager) => manager.selectNext());
  }

  selectPrev(): void {
    this.list.change((manager) => manager.selectPrev());
  }

  /*** ----------------------------
   *  Form Lifecycle
   * ----------------------------- */
  override formResetCallback(): void {
    super.formResetCallback(); // Reset value and hasInteracted
    this.list.clear();
    this.inputElement.value = "";
  }

  /**
   * Validates the combobox value.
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

  //  ------------------------------------------------------------------------
  //  Event Handlers
  //  ------------------------------------------------------------------------
  private handleFocus = (_e: Event) => {
    this.searchListElement.filter("");
    this._showPopover();
  };
  private handleInputClick = (event: MouseEvent) => {
    if (!this.popoverElement.matches(":popover-open") &&
      event.composedPath().includes(this.inputElement)) {
      this.handleFocus(event);
    }
  };
  private handleBlur = (_e: Event) => {
    this.resetInputValue();
    this._hidePopover();
  };
  private handleInput = (_e: Event) => {
    this._showPopover();
  };

  private handleKeydown = (e: Event) => {
    if (this.disabled) {
      return;
    }
    const event = e as KeyboardEvent;

    // Combobox-specific: Escape key closes popover
    if (event.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (this.popoverElement.matches(":popover-open")) {
        this.resetInputValue();
        this._hidePopover();
      }
      return;
    }

    if ((event.key === "ArrowDown" || event.key === "ArrowUp") &&
      !this.popoverElement.matches(":popover-open")) {
      this.searchListElement.filter("");
    }
    // Delegate to OptionListManager for standard keyboard handling
    // This handles: ArrowUp, ArrowDown, Home, End, Space, Enter, Ctrl+N, Ctrl+P
    // The popover will open automatically via the focus callback when an option is focused
    this.list.change((manager) => manager.handleKeydown(event));
  };

  private resetInputValue() {
    const newValue = this.multiple
      ? ""
      : this.selectedOptions[0]?.textContent || "";

    this.inputElement.value = newValue;

    // Update m-search-list filtering to match the new input value
    if (this.searchListElement) {
      this.searchListElement.filter();
    }
  }

  private renderMultiselect() {
    this.multiSelectListElement.replaceChildren(...this.selectedOptions.map((option) => {
      const tag = document.createElement("button");
      tag.type = "button";
      tag.textContent = option.textContent?.trim() ?? "";
      return tag;
    }));
  }

  private render() {
    this.shadowRoot!.innerHTML = `
            <m-search-list debounce="${this.debounce}" target="#popover slot" skip-initial-filter>
                <m-input 
                    type="text" 
                    ${this.label ? `label="${this.label}"` : ""}
                    ${this.placeholder ? `placeholder="${this.placeholder}"` : ""}
                    ${this.clearable ? "clearable" : ""}
                    ${this.autocomplete ? `autocomplete="${this.autocomplete}"` : ""}
                    ${this.size != null ? `size="${this.size}"` : ""}
                    ${this.autofocus ? "autofocus" : ""}
                    ${this.disabled ? "disabled" : ""}
                    ${this.readonly ? "readonly" : ""}
                    exportparts="input-wrapper, input, label"
                >
                    <ul slot="before" id="multi-select-list"></ul>
                    <slot name="after" slot="after"></slot>
                </m-input>

                <div 
                    id="popover"
                    class="box"
                    role="listbox"
                    tabindex="-1"
                    popover="manual"
                    ${this.multiple ? 'aria-multiselectable="true"' : ""}
                >
                    <slot></slot>
                    <div class="empty" role="option" aria-disabled="true"
                        aria-selected="false" aria-live="polite">No matching options.</div>
                </div>
            
            </m-search-list>
        `;
  }
}

// Auto-define when using default import
MCombobox.define();

export default MCombobox;
