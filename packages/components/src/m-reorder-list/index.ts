import { MElement } from "@maxhill/web-component-utils";
import { startDrag } from "./drag";
import { transition } from "./motion";
import styles from "./index.css?inline";

/**
 * Adds reordering to a nested ul or ol. Mark each li's button with
 * drag-handle and give it an accessible label. The button emits reorder with
 * detail.offset, counted among visible items; the consumer updates and saves
 * the order. When composing with m-search-list, target the ul or ol and hide
 * rows with data-match="false". A changed visible order cancels an active drag.
 *
 * @customElement
 * @tagname m-reorder-list
 * @fires reorder - A handle requests a move by detail.offset visible places
 */
export class MReorderList extends MElement {
  static tagName = "m-reorder-list";

  /**
   * Render saved membership changes with motion="crt" or motion="blink".
   * Give rows stable data-key values, unique within root, and pass only keys
   * changed by this action. Initial loads, filters and sync renders should call
   * their renderer directly. Removed rows become inert visuals, never delayed data.
   */
  static transition = transition;

  connectedCallback() {
    if (!document.head.querySelector("style[data-m-reorder-list]")) {
      const style = document.createElement("style");
      style.dataset["mReorderList"] = "";
      style.textContent = styles;
      document.head.append(style);
    }
    this.addEventListener("pointerdown", this.pointerDown);
    this.addEventListener("keydown", this.keyDown);
    this.addEventListener("click", this.handleClick);
  }

  disconnectedCallback() {
    this.removeEventListener("pointerdown", this.pointerDown);
    this.removeEventListener("keydown", this.keyDown);
    this.removeEventListener("click", this.handleClick);
  }

  private handle(target: EventTarget | null): HTMLButtonElement | null {
    const button = target instanceof Element
      ? target.closest<HTMLButtonElement>("button.drag-handle") : null;
    return button?.closest("m-reorder-list") === this ? button : null;
  }

  private emit(button: HTMLButtonElement, offset: number) {
    button.dispatchEvent(new CustomEvent("reorder", { bubbles: true, detail: { offset } }));
  }

  private pointerDown = (event: PointerEvent) => {
    const button = this.handle(event.target);
    if (button) { startDrag(event, button, (offset) => this.emit(button, offset)); }
  };

  private keyDown = (event: KeyboardEvent) => {
    const button = this.handle(event.target);
    if (!button || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) { return; }
    event.preventDefault();
    this.emit(button, event.key === "ArrowUp" ? -1 : 1);
  };

  private handleClick = (event: MouseEvent) => {
    const button = this.handle(event.target);
    if (button && event.detail && button.dataset["dragged"] !== undefined) {
      event.preventDefault();
    }
  };
}

MReorderList.define();
export default MReorderList;
