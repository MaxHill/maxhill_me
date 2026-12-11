import { MElement, BindAttribute } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

/**
 * Reusable empty state with title, message and optional action slot.
 *
 * @customElement
 * @tagname m-empty-state
 *
 * @slot action - Optional action content, typically a link or button
 *
 * @attr {string} title - Empty state title
 * @attr {string} message - Empty state message
 */
export class MEmptyState extends MElement {
  static tagName = "m-empty-state";

  @BindAttribute()
  title: string = "";

  @BindAttribute()
  message: string = "";

  private hasWarnedMissingContent = false;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [baseStyleSheet];
    this.shadowRoot!.innerHTML = `
      <div class="empty-state">
        <p class="title"></p>
        <p class="message"></p>
        <div class="action" hidden>
          <slot name="action"></slot>
        </div>
      </div>
    `;
    const slot = this.shadowRoot!.querySelector("slot")!;
    slot.addEventListener("slotchange", () => {
      this.shadowRoot!.querySelector<HTMLElement>(".action")!.hidden =
        slot.assignedElements().length === 0;
    });
  }

  connectedCallback() {
    this.render();
    this.warnIfMissingContent();
  }

  attributeChangedCallback(
    name: string,
    oldValue: unknown,
    newValue: unknown,
  ): void {
    super.attributeChangedCallback(name, oldValue, newValue);
    this.render();
  }

  private warnIfMissingContent() {
    if (this.hasWarnedMissingContent) {
      return;
    }

    const missingTitle = this.title.trim().length === 0;
    const missingMessage = this.message.trim().length === 0;

    if (missingTitle || missingMessage) {
      console.warn(
        `[m-empty-state] Missing required content: ${missingTitle ? "title" : ""}${
          missingTitle && missingMessage ? ", " : ""
        }${missingMessage ? "message" : ""}`,
        this,
      );
      this.hasWarnedMissingContent = true;
    }
  }

  private render() {
    this.shadowRoot!.querySelector(".title")!.textContent = this.title;
    this.shadowRoot!.querySelector(".message")!.textContent = this.message;
  }
}

// Auto-define when using default import
MEmptyState.define();

export default MEmptyState;
