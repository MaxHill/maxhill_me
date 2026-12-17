// Styles for the sign-in pages, on top of @maxhill/css. Phones stack the
// drawing above the form; wider screens put the form beside the drawing.
export const pageCss = `
body {
  display: grid;
  grid-template-rows: auto 1fr;
  min-height: 100dvh;
  margin: 0;
}

.bar {
  display: flex;
  align-items: center;
  gap: var(--size-1);
  min-height: var(--menu-height);
  padding-inline: var(--body-margin);
  border-block-end: var(--border);
  font-size: var(--font-size-3);

  a {
    color: var(--color-text-softer);
    text-decoration: none;
  }
}

.auth {
  display: grid;
  grid-template-rows: minmax(11rem, 30dvh) auto;
}

.art {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-block-end: var(--border);
}

.dither {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: var(--color-text);
  z-index: -1;
}

.pane {
  display: grid;
  align-content: start;
  gap: var(--size-3);
  padding: var(--size-fluid-4) var(--body-margin);
}

.label,
.field-label {
  margin: 0;
  font: var(--p2);
  font-family: var(--ff-display);
  color: var(--color-text-softer);
  letter-spacing: 0.05em;
}

h1 {
  margin: 0;
  font-family: var(--ff-display);
  font-weight: normal;
  font-size: clamp(3rem, 8vw, 5.5rem);
  line-height: 0.9;
}

.text {
  margin: 0;
  color: var(--color-text-mid);
}

.form {
  display: grid;
  gap: var(--size-3);
  margin-block-start: var(--size-2);
}

.field {
  display: grid;
  gap: var(--size-1);
}

.field-label {
  text-transform: uppercase;
}

.number {
  color: var(--color-primary-text-colorful);
}

.field input {
  font: inherit;
  padding: var(--size-1);
  border-radius: var(--radius-input);
  background: var(--color-input-fill);
  border: var(--border-width) solid var(--color-input-stroke);
  color: var(--color-input-text);

  &:focus {
    border-color: var(--color-input-stroke-focus);
  }
}

.form .button {
  justify-self: start;
  padding-inline: var(--size-3);
}

/* Quiet actions in a row, split by vertical hairlines. */
.links {
  display: flex;
  flex-wrap: wrap;
  margin-block-start: var(--size-2);
  border-block-start: var(--border);
  padding-block-start: var(--size-2);

  > * {
    padding-inline: var(--size-2);
  }

  > :first-child {
    padding-inline-start: 0;
  }

  > * + * {
    border-inline-start: var(--border);
  }

  .link-button {
    padding: 0;
    font: inherit;
    color: var(--color-text-link);
    border: 0;
    background: none;
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, currentColor, transparent 50%);
    text-underline-offset: 2px;
    cursor: pointer;
  }
}

@media (width >= 48rem) {
  .auth {
    grid-template-columns: minmax(0, 36rem) 1fr;
    grid-template-rows: none;
  }

  .art {
    order: 2;
    border-block-end: 0;
    border-inline-start: var(--border);
  }

  .pane {
    align-content: center;
  }
}
`;
