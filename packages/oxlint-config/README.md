# Shared Oxlint configuration

The `maxhill` plugin is aggregated by `max-len-plugin.js`. The shared config
registers `prefer-web-controls` but leaves it off. Only admin, golf, projects,
streaks, and `apps/shared` opt in. Auth, site documentation, and the web control
implementations remain outside this rule's scope. Root `test:root` explicitly
lints `apps/shared` with its own config.

## `maxhill/prefer-web-controls`

Native `textarea` and `select` suggest `m-textarea` and
`m-listbox` or `m-combobox` with `m-option`, respectively. Native inputs suggest
`m-input` only for text/search/tel/url/email/password, including omitted type
(text). Native radio inputs require replacing the whole group with a labeled
`m-listbox variant="simple" mode="single-select"` and `m-option` children.
Native buttons and unsupported native input types stay allowed. Unknown or dynamic
types receive a manual-review diagnostic, not a definite replacement.
There are no fixes or editor fix suggestions: bindings, events, and form behavior
need an explicit migration.

For radio groups, `variant="simple"` controls appearance; `mode="single-select"`
makes ArrowUp/ArrowDown change selection immediately. Do not use `single-focus`,
which moves focus without selecting until Enter or Space. The alternative keeps
listbox/option accessibility roles, rather than radiogroup/radio roles.
Preserve the group label and form name, each option's label and value, disabled
choices, and any initial selection (`selected` on the matching `m-option`). Put
`required` on the listbox when the group requires a choice. An empty required
listbox is invalid; selecting an option supplies one value under the group name:

```html
<m-listbox variant="simple" mode="single-select" name="delivery" label="Delivery" required>
  <m-option value="standard">Standard</m-option>
  <m-option value="express">Express</m-option>
</m-listbox>
```

The rule visits JavaScript/TypeScript syntax, then uses parse5 to parse markup
with source locations. Template interpolations become inert placeholders with
an offset map back to the original source. It handles:

- `html` and member `.html` tagged templates, including nested templates and Lit
  property/event/boolean bindings.
- Untagged templates whose trimmed text begins with `<` and ends with `>`, plus
  direct literal/template assignments to `innerHTML`/`outerHTML` and the second
  argument of `insertAdjacentHTML`.
- Literal `document.createElement(...)` calls and native JSX opening elements.

JavaScript/HTML comments, prose, ordinary nonrendered quoted strings, other tags
(such as `css`), quoted HTML attributes, and `script`/`style` contents
are not scanned as controls. Encoded examples such as `&lt;input&gt;` stay text;
actual native elements inside `pre`/`code` still count as rendered controls.
HTML-shaped untagged templates are treated as markup
even if stored for later use; render intent cannot be inferred without dataflow.

Limitations: this is not an Astro/HTML companion checker. It does not resolve
aliases for `html`/`document`, trace variables or concatenated strings into HTML
sinks, or understand fully dynamic/assembled tag names. Every constructed native
input gets a review diagnostic because later `.type` or `setAttribute` writes
are not analyzed; in particular, construction does not falsely promise that a
later radio input can be replaced by `m-input`. Dynamic HTML attributes and JSX
spreads also require review, since they may change an explicitly specified type.

Run `mise run test` here for the helper tests and real Oxlint CLI fixtures,
including the enabled/allowed config scopes and diagnostic source locations.
