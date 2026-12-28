import { html } from "lit-html";

export const signal = html`<svg width="20" height="20" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true">
  <path d="M2 12h4l3-8 5 16 3-8h5"/></svg>`;

export function fragmentHelp(context: "list" | "capture") {
  const id = `fragment-help-${context}`;
  return html`<button type="button" id=${`${id}-trigger`} class="icon-button fragment-info"
      aria-label="What’s a fragment?" aria-haspopup="dialog" popovertarget=${id}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><path d="M12 7.5v.25M10.5 11H12v5m-1.5 0h3"/>
      </svg>
    </button>
    <m-popover-menu id=${id} popover="auto" anchor=${`${id}-trigger`} class="fragment-help"
      role="dialog" aria-labelledby=${`${id}-heading`}>
      <div><strong id=${`${id}-heading`}>What’s a fragment?</strong>
        <button type="button" class="icon-button" aria-label="Close explanation"
          popovertarget=${id} popovertargetaction="hide">×</button></div>
      <p>A fragment is a signal that could shape what you do next. Capture feedback, a request
        or a problem you’ve noticed, even if you haven’t decided how to act on it.</p>
      <p><strong>Fragment</strong><br>“Guests keep asking where the spare key is.”</p>
      <p><strong>Possible task</strong><br>Label the key box.</p>
    </m-popover-menu>`;
}
