/**
 * Renders the "Sign in to sync" banner.
 * Pure synchronous template function — no state, no side effects.
 */

import { html, nothing } from "lit-html";

export interface SyncBannerCallbacks {
  visible: boolean;
  onSignIn: () => void;
  onDismiss: () => void;
}

export function renderSyncBanner({
  visible,
  onSignIn,
  onDismiss,
}: SyncBannerCallbacks) {
  if (!visible) {
    return nothing;
  }

  return html`
    <div class="sync-banner">
      <p>Sign in to sync your data across devices.</p>
      <div class="sync-banner-actions">
        <button class="button" data-size="compact" @click=${onSignIn}>
          Sign in
        </button>
        <button
          class="button"
          data-size="compact"
          data-variant="secondary"
          data-style="neutral"
          @click=${onDismiss}
        >
          Dismiss
        </button>
      </div>
    </div>
  `;
}
