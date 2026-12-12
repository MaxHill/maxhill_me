import { html, type TemplateResult } from "lit-html";

/** A short message at the bottom of the screen with a button to take back the last action. */
export function undoToast(options: {
  message: string;
  onUndo: () => void;
} | undefined): TemplateResult {
  if (!options) {
    return html``;
  }
  return html`
    <div class="toast" role="status">
      <span>${options.message}</span>
      <button type="button" class="toast-undo" @click=${options.onUndo}>Undo</button>
    </div>
  `;
}
