/**
 * A form-associated button styled by the shared @maxhill/css .button rules.
 * The host is the sole interactive element. Uses the same data-variant,
 * data-style, data-size, data-width, and data-icon-only attributes as .button.
 *
 * @customElement
 * @tagname m-button
 * @attr {"submit"|"reset"|"button"} type - Activation type; defaults to submit.
 * @attr {boolean} disabled - Prevents focus and activation.
 * @attr {string} name - Submitter name included with form data.
 * @attr {string} value - Submitter value included with form data.
 * @slot - Button label and content.
 */
export class MButton extends HTMLElement {
  static formAssociated = true;
  static observedAttributes = [
    "type", "disabled", "name", "value", "form", "formnovalidate",
    "popovertarget", "popovertargetaction", "aria-label",
  ];

  private readonly internals: ElementInternals;
  private fieldsetDisabled = false;
  private spaceKeyDown = false;
  private popoverTarget: HTMLElement | null = null;

  constructor() {
    super();
    this.internals = this.attachInternals();
    this.internals.role = "button";
    const shadow = this.attachShadow({ mode: "open" });
    shadow.innerHTML = "<slot></slot>";
    this.addEventListener("click", this.handleClick);
    this.addEventListener("keydown", this.handleKeyDown);
    this.addEventListener("keyup", this.handleKeyUp);
  }

  connectedCallback() {
    this.classList.add("button");
    this.syncAttributes();
    this.syncPopoverTarget();
  }

  disconnectedCallback() {
    this.popoverTarget?.removeEventListener("toggle", this.handlePopoverToggle);
    this.popoverTarget = null;
  }

  attributeChangedCallback() {
    this.syncAttributes();
    this.syncPopoverTarget();
  }

  get type(): "submit" | "reset" | "button" {
    const type = this.getAttribute("type")?.toLowerCase();
    return type === "reset" || type === "button" ? type : "submit";
  }

  set type(value: "submit" | "reset" | "button") {
    this.setAttribute("type", value);
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(value: boolean) {
    this.toggleAttribute("disabled", Boolean(value));
  }

  get name() {
    return this.getAttribute("name") ?? "";
  }

  set name(value: string) {
    this.setAttribute("name", value);
  }

  get value() {
    return this.getAttribute("value") ?? "";
  }

  set value(value: string) {
    this.setAttribute("value", value);
  }

  get form() {
    return this.internals.form;
  }

  get formNoValidate() {
    return this.hasAttribute("formnovalidate");
  }

  set formNoValidate(value: boolean) {
    this.toggleAttribute("formnovalidate", Boolean(value));
  }

  click() {
    if (!this.isDisabled) {
      HTMLElement.prototype.click.call(this);
    }
  }

  focus(options?: FocusOptions) {
    HTMLElement.prototype.focus.call(this, options);
  }

  blur() {
    this.spaceKeyDown = false;
    this.removeAttribute("data-pressed");
    HTMLElement.prototype.blur.call(this);
  }

  formDisabledCallback(disabled: boolean) {
    this.fieldsetDisabled = disabled;
    this.syncAttributes();
  }

  private get isDisabled() {
    return this.disabled || this.fieldsetDisabled;
  }

  private syncAttributes() {
    if (this.getAttribute("role") !== "button") {
      this.setAttribute("role", "button");
    }
    const disabled = this.isDisabled;
    this.tabIndex = disabled ? -1 : 0;
    this.internals.ariaDisabled = disabled ? "true" : "false";
    this.setAttribute("aria-disabled", String(disabled));
    this.internals.ariaLabel = this.getAttribute("aria-label");
    const targetId = this.getAttribute("popovertarget");
    if (targetId) {
      this.setAttribute("aria-controls", targetId);
      this.setAttribute("aria-haspopup", "true");
      this.setAttribute("aria-expanded", String(this.isPopoverOpen()));
    } else {
      this.removeAttribute("aria-controls");
      this.removeAttribute("aria-haspopup");
      this.removeAttribute("aria-expanded");
    }
  }

  private handleClick = (event: MouseEvent) => {
    if (this.isDisabled) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (this.hasAttribute("popovertarget")) {
      queueMicrotask(() => {
        if (!event.defaultPrevented && this.isConnected) {
          this.togglePopoverTarget();
        }
      });
      return;
    }
    const form = this.form;
    if (!form || this.type === "button") {
      return;
    }

    // Run after composed click listeners so consumers can cancel default activation.
    queueMicrotask(() => {
      if (event.defaultPrevented || !this.isConnected || this.isDisabled) {
        return;
      }
      if (this.type === "reset") {
        form.reset();
        return;
      }
      this.internals.setFormValue(this.name ? this.value : null);
      const previousNoValidate = form.noValidate;
      if (this.formNoValidate) {
        form.noValidate = true;
      }
      try {
        form.requestSubmit();
      } finally {
        form.noValidate = previousNoValidate;
        this.internals.setFormValue(null);
      }
    });
  };

  private handleKeyDown = (event: KeyboardEvent) => {
    if (this.isDisabled) {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
      }
      return;
    }
    if (event.key === " ") {
      this.spaceKeyDown = true;
      this.setAttribute("data-pressed", "");
      event.preventDefault();
    } else if (event.key === "Enter") {
      event.preventDefault();
      this.setAttribute("data-pressed", "");
      this.click();
      requestAnimationFrame(() => this.removeAttribute("data-pressed"));
    }
  };

  private handleKeyUp = (event: KeyboardEvent) => {
    if (event.key === " " && this.spaceKeyDown) {
      this.spaceKeyDown = false;
      this.removeAttribute("data-pressed");
      event.preventDefault();
      this.click();
    }
  };

  private syncPopoverTarget() {
    const targetId = this.getAttribute("popovertarget");
    const target = targetId ? document.getElementById(targetId) : null;
    if (target === this.popoverTarget) {
      return;
    }
    this.popoverTarget?.removeEventListener("toggle", this.handlePopoverToggle);
    this.popoverTarget = target;
    this.popoverTarget?.addEventListener("toggle", this.handlePopoverToggle);
    this.syncAttributes();
  }

  private isPopoverOpen() {
    try {
      return this.popoverTarget?.matches(":popover-open") ?? false;
    } catch {
      return false;
    }
  }

  private togglePopoverTarget() {
    const target = this.popoverTarget as (HTMLElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    }) | null;
    if (!target || typeof target.showPopover !== "function") {
      return false;
    }
    const action = this.getAttribute("popovertargetaction") ?? "toggle";
    const open = this.isPopoverOpen();
    try {
      if (action === "show" && !open) {
        target.showPopover();
      } else if (action === "hide" && open) {
        target.hidePopover?.();
      } else if (action === "toggle") {
        if (open) {
          target.hidePopover?.();
        } else {
          target.showPopover();
        }
      }
      this.setAttribute("aria-expanded", String(this.isPopoverOpen()));
      return true;
    } catch {
      return false;
    }
  }

  private handlePopoverToggle = () => {
    this.setAttribute("aria-expanded", String(this.isPopoverOpen()));
  };

  static define(tag = "m-button", registry = customElements) {
    if (!registry.get(tag)) {
      registry.define(tag, this);
    }
    return this;
  }
}

MButton.define();
export default MButton;
