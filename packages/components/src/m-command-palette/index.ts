import { MElement } from "@maxhill/web-component-utils";
import styles from "./index.css?inline";
import { MCommand } from "../m-command";
import { keyboardManager, type UnregisterCommandFn } from "../utils/keyboard-manager";
import { MCommandPaletteRunEvent } from "./events";
import { fuzzySearch } from "../utils/search";

const baseStyleSheet = new CSSStyleSheet();
baseStyleSheet.replaceSync(styles);

const RECENT_KEY = "m-command-palette-recent";
const MAX_RECENT = 5;
const DEFAULT_KEYS = "<C-k>";

const TEMPLATE = `
  <dialog part="dialog" aria-label="Command palette">
    <div class="panel">
      <label class="prompt">
        <span class="caret" aria-hidden="true">&gt;</span>
        <input part="input" autofocus role="combobox" aria-label="Search commands"
          aria-expanded="true" aria-controls="list" aria-autocomplete="list"
          autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
          enterkeyhint="go" />
      </label>
      <div id="list" class="list" role="listbox" aria-label="Commands"></div>
      <p class="empty" role="status" hidden></p>
      <footer class="hints">
        <span class="hint" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> select</span>
        <span class="hint" aria-hidden="true"><kbd>↵</kbd> run</span>
        <span class="hint" aria-hidden="true"><kbd>esc</kbd> close</span>
        <span class="count" aria-live="polite"></span>
      </footer>
    </div>
  </dialog>
`;

type Entry = {
  command: MCommand;
  /** Survives page loads, unlike generated command ids: what Recent remembers. */
  key: string;
  label: string;
  group: string;
  /** Label, keywords, and group: what a search can match. */
  searchText: string;
  keys: string | null;
};

type Row = { entry: Entry; heading: string; indices: number[] };

const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MODIFIERS: Record<string, string> = IS_APPLE
  ? { C: "⌘", M: "⌥", S: "⇧" }
  : { C: "Ctrl+", M: "Alt+", S: "Shift+" };
const KEY_NAMES: Record<string, string> = {
  CR: "↵", Esc: "Esc", Up: "↑", Down: "↓", Left: "←", Right: "→",
  BS: "⌫", Lt: "<", Gt: ">", Bar: "|", Bslash: "\\",
};

/** "<C-b>1" becomes ["⌘B", "1"] on Apple devices and ["Ctrl+B", "1"] elsewhere. */
function formatKeys(keys: string): string[] {
  return (keys.match(/<[^>]+>|./g) ?? []).map((token) => {
    if (!token.startsWith("<")) {
      return token.toUpperCase();
    }
    const parts = token.slice(1, -1).split("-");
    const key = parts.pop()!;
    const name = KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
    return parts.map((modifier) => MODIFIERS[modifier] ?? modifier).join("") + name;
  });
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/** The label with each matched character wrapped in <mark>. */
function highlight(label: string, indices: number[]): HTMLElement {
  const node = element("span", "label");
  const chars = Array.from(label);
  const matched = new Set(indices);
  let run = "";
  let runMatched = false;
  const flush = () => {
    if (run) {
      node.append(runMatched ? element("mark", "", run) : run);
    }
    run = "";
  };
  chars.forEach((char, index) => {
    if (matched.has(index) !== runMatched) {
      flush();
      runMatched = matched.has(index);
    }
    run += char;
  });
  flush();
  return node;
}

/**
 * A searchable list of every m-command on the page, in a modal dialog.
 * Open it with its keyboard shortcut (Cmd+K or Ctrl+K by default), with
 * `show()`, or with a button: `<button commandfor="palette" command="--show">`.
 * Type to filter, use the arrow keys to choose, and press Enter to run.
 *
 * A command's palette entry comes from its attributes: `data-label` (or its
 * text), `data-group` for the heading it sits under, `data-keywords` for extra
 * words to match, and `keys` for the shortcut shown beside it. Commands with
 * `hidden` are left out. The last few commands run appear first, under Recent.
 *
 * @customElement
 * @tagname m-command-palette
 *
 * @attr {string} keys - Shortcut that opens and closes the palette, in vim notation
 * (default "<C-k>"; "" for none)
 * @attr {string} placeholder - Placeholder text for the search field
 *
 * @csspart dialog - The dialog element
 * @csspart input - The search field
 *
 * @fires m-command-palette-run - Fired before a command runs (detail: { command: MCommand })
 */
export class MCommandPalette extends MElement {
  static tagName = "m-command-palette";

  static get observedAttributes(): string[] {
    return ["keys", "placeholder"];
  }

  private dialog: HTMLDialogElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private empty: HTMLElement;
  private count: HTMLElement;

  private entries: Entry[] = [];
  private rows: Row[] = [];
  private options: HTMLElement[] = [];
  private active = -1;
  private unregisterKeys?: UnregisterCommandFn;
  private controller?: AbortController;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot!.adoptedStyleSheets = [baseStyleSheet];
    this.shadowRoot!.innerHTML = TEMPLATE;
    const root = this.shadowRoot!;
    this.dialog = root.querySelector("dialog")!;
    this.input = root.querySelector("input")!;
    this.list = root.querySelector(".list")!;
    this.empty = root.querySelector(".empty")!;
    this.count = root.querySelector(".count")!;
  }

  /** Whether the palette is open. */
  get open(): boolean {
    return this.dialog.open;
  }

  connectedCallback() {
    this.controller = new AbortController();
    const options = { signal: this.controller.signal };

    this.input.placeholder = this.getAttribute("placeholder") ?? "Type a command…";
    this.registerKeys();

    this.input.addEventListener("input", () => this.filter(), options);
    this.input.addEventListener("keydown", (event) => this.keydown(event), options);
    this.dialog.addEventListener("cancel", (event) => this.cancel(event), options);
    // The dialog box itself is only hit outside the panel: on the backdrop.
    this.dialog.addEventListener("click", (event) => {
      if (event.target === this.dialog) {
        this.close();
      }
    }, options);
    this.list.addEventListener("pointermove", (event) => {
      const index = this.optionIndex(event);
      if (index !== -1 && index !== this.active) {
        this.setActive(index, false);
      }
    }, options);
    // Keep focus, and the on-screen keyboard, in the search field.
    this.list.addEventListener("pointerdown", (event) => event.preventDefault(), options);
    this.list.addEventListener("click", (event) => {
      const index = this.optionIndex(event);
      if (index !== -1) {
        this.run(index);
      }
    }, options);

    // Invoker buttons: <button commandfor="id" command="--show">.
    this.addEventListener("command", (event) => {
      this.invoke((event as Event & { command: string }).command);
    }, options);
    if (!("commandForElement" in HTMLButtonElement.prototype)) {
      document.addEventListener("click", (event) => this.invokerFallback(event), options);
    }
  }

  disconnectedCallback() {
    this.controller?.abort();
    this.unregisterKeys?.();
    this.unregisterKeys = undefined;
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  attributeChangedCallback(name: string, oldValue: unknown, newValue: unknown) {
    if (oldValue === newValue || !this.isConnected) {
      return;
    }
    if (name === "keys") {
      this.registerKeys();
    }
    if (name === "placeholder") {
      this.input.placeholder = (newValue as string | null) ?? "Type a command…";
    }
  }

  /** Open the palette with an empty search. */
  show(): void {
    if (this.dialog.open) {
      return;
    }
    this.entries = this.collect();
    this.input.value = "";
    this.filter();
    this.dialog.showModal();
    this.input.focus();
  }

  /** Same as show(), so `<m-command command="show-modal">` can open it. */
  showModal(): void {
    this.show();
  }

  close(): void {
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  toggle(): void {
    if (this.dialog.open) {
      this.close();
    } else {
      this.show();
    }
  }

  private registerKeys(): void {
    this.unregisterKeys?.();
    this.unregisterKeys = undefined;
    const keys = this.getAttribute("keys") ?? DEFAULT_KEYS;
    if (!keys) {
      return;
    }
    try {
      this.unregisterKeys = keyboardManager.register(keys, () => this.toggle(), true);
    } catch (error) {
      console.error(`m-command-palette could not register "${keys}":`, error);
    }
  }

  private invoke(command: string): void {
    if (command === "--show") {
      this.show();
    } else if (command === "--toggle") {
      this.toggle();
    } else if (command === "--close") {
      this.close();
    }
  }

  private invokerFallback(event: Event): void {
    const button = event
      .composedPath()
      .find((node): node is HTMLButtonElement => node instanceof HTMLButtonElement);
    if (button && this.id && button.getAttribute("commandfor") === this.id) {
      this.invoke(button.getAttribute("command") ?? "");
    }
  }

  private collect(): Entry[] {
    return Array.from(document.querySelectorAll<MCommand>("m-command"))
      .filter(
        (command) => !command.hidden && this.canRun(command) && !this.opensThisPalette(command),
      )
      .map((command) => {
        const label =
          command.dataset["label"]?.trim() ||
          command.textContent?.trim() ||
          command.id.replace(/^command_/, "").replace(/[-_]+/g, " ");
        const group = command.dataset["group"]?.trim() ?? "";
        const keywords = command.dataset["keywords"]?.trim() ?? "";
        return {
          command,
          key: `${group}/${label}`,
          label,
          group,
          searchText: `${label} ${keywords} ${group}`,
          keys: command.getAttribute("keys"),
        };
      });
  }

  /** A command that acts on an element runs only when that element is on the page. */
  private canRun(command: MCommand): boolean {
    if (command.command === "custom" || command.command === "navigate") {
      return true;
    }
    try {
      return !!command.commandfor && document.querySelector(command.commandfor) !== null;
    } catch {
      return false;
    }
  }

  private opensThisPalette(command: MCommand): boolean {
    const opens = ["show-modal", "show-popover", "toggle-popover"].includes(command.command);
    if (!command.commandfor || !opens) {
      return false;
    }
    try {
      return document.querySelector(command.commandfor) === this;
    } catch {
      return false;
    }
  }

  private filter(): void {
    const query = this.input.value;
    this.rows = query.trim() ? this.search(query) : this.browse();
    this.render(query);
    this.setActive(this.rows.length > 0 ? 0 : -1, true);
  }

  /** No search: recent commands, then every command under its group. */
  private browse(): Row[] {
    const recent = this.recentKeys()
      .map((key) => this.entries.find((entry) => entry.key === key))
      .filter((entry): entry is Entry => entry !== undefined);
    const groups = new Map<string, Entry[]>();
    for (const entry of this.entries) {
      if (!recent.includes(entry)) {
        groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
      }
    }
    return [
      ...recent.map((entry) => ({ entry, heading: "Recent", indices: [] })),
      ...[...groups].flatMap(([heading, entries]) =>
        entries.map((entry) => ({ entry, heading, indices: [] })),
      ),
    ];
  }

  /** A search: matching commands, best first. Label matches beat keyword matches. */
  private search(query: string): Row[] {
    return this.entries
      .flatMap((entry, order) => {
        const onLabel = fuzzySearch(query, entry.label);
        if (onLabel) {
          return [{ entry, order, score: onLabel.score, indices: onLabel.indices }];
        }
        const onAny = fuzzySearch(query, entry.searchText);
        if (!onAny) {
          return [];
        }
        const indices = onAny.indices.filter((index) => index < Array.from(entry.label).length);
        return [{ entry, order, score: onAny.score - 10_000, indices }];
      })
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map(({ entry, indices }) => ({ entry, heading: "", indices }));
  }

  private render(query: string): void {
    const searching = query.trim() !== "";
    this.options = [];
    const fragment = document.createDocumentFragment();
    let group: HTMLElement | null = null;
    let heading: string | null = null;

    this.rows.forEach((row, index) => {
      if (!searching && row.heading !== heading) {
        heading = row.heading;
        group = element("div", "group");
        group.setAttribute("role", "group");
        if (heading) {
          group.setAttribute("aria-label", heading);
          const title = element("div", "group-label", heading);
          title.setAttribute("aria-hidden", "true");
          group.append(title);
        }
        fragment.append(group);
      }

      const option = element("div", "option");
      option.id = `option-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.append(highlight(row.entry.label, row.indices));
      if (searching && row.entry.group) {
        option.append(element("span", "meta", row.entry.group));
      }
      if (row.entry.keys) {
        const keys = element("span", "keys");
        keys.setAttribute("aria-hidden", "true");
        formatKeys(row.entry.keys).forEach((chord) => keys.append(element("kbd", "", chord)));
        option.append(keys);
      }
      this.options.push(option);
      (group ?? fragment).append(option);
    });

    this.list.replaceChildren(fragment);
    this.list.hidden = this.rows.length === 0;
    this.empty.hidden = this.rows.length > 0;
    this.empty.textContent =
      this.entries.length === 0
        ? "No commands on this page."
        : `No commands match “${query.trim()}”.`;
    const total = this.rows.length;
    this.count.textContent = searching ? `${total} of ${this.entries.length}` : `${total} commands`;
  }

  private setActive(index: number, scroll: boolean): void {
    this.options[this.active]?.setAttribute("aria-selected", "false");
    this.active = index;
    const option = this.options[index];
    if (!option) {
      this.input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("aria-selected", "true");
    this.input.setAttribute("aria-activedescendant", option.id);
    if (scroll) {
      option.scrollIntoView({ block: "nearest" });
    }
  }

  private move(step: number): void {
    const total = this.options.length;
    if (total > 0) {
      this.setActive((this.active + step + total) % total, true);
    }
  }

  private keydown(event: KeyboardEvent): void {
    if (event.isComposing) {
      return;
    }
    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === "ArrowDown" || (ctrl && event.key === "n")) {
      this.move(1);
    } else if (event.key === "ArrowUp" || (ctrl && event.key === "p")) {
      this.move(-1);
    } else if (event.key === "PageDown") {
      this.move(Math.min(5, this.options.length - 1 - this.active) || 1);
    } else if (event.key === "PageUp") {
      this.move(-Math.min(5, this.active) || -1);
    } else if (event.key === "Enter") {
      this.run(this.active);
    } else if (event.key === "Tab") {
      // Nothing else in the palette takes focus.
    } else {
      return;
    }
    event.preventDefault();
  }

  /** Escape clears the search first, then closes. */
  private cancel(event: Event): void {
    if (this.input.value) {
      event.preventDefault();
      this.input.value = "";
      this.filter();
    }
  }

  private optionIndex(event: Event): number {
    const option = (event.target as Element).closest?.(".option");
    return option ? this.options.indexOf(option as HTMLElement) : -1;
  }

  private run(index: number): void {
    const row = this.rows[index];
    if (!row) {
      return;
    }
    const { command, key } = row.entry;
    this.remember(key);
    // Close first so focus is back on the page before the command moves it.
    this.close();
    this.dispatchEvent(new MCommandPaletteRunEvent({ command }));
    command.trigger();
  }

  private recentKeys(): string[] {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      return Array.isArray(value)
        ? value.filter((key): key is string => typeof key === "string")
        : [];
    } catch {
      return [];
    }
  }

  private remember(key: string): void {
    const keys = [key, ...this.recentKeys().filter((recent) => recent !== key)];
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(keys.slice(0, MAX_RECENT)));
    } catch {
      // Recent commands are a convenience; skip them when storage is unavailable.
    }
  }
}

// Auto-define when using default import
MCommandPalette.define();

export default MCommandPalette;
