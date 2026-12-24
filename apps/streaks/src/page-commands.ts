import { scopedPath } from "../../shared/tenant-data";

export type PageCommand = {
  /** Stable within the page, such as "next-hole". */
  id: string;
  label: string;
  group: string;
  keywords?: string;
  /** Keyboard shortcut in vim notation, active while the page is shown. */
  keys?: string;
  run: () => void;
};

type CommandElement = HTMLElement & { customCommand: () => void };

/**
 * The command palette entries a page offers while it is on screen. Call
 * `set` whenever the available actions change (after each render is fine),
 * and `clear` when the page disconnects. Commands go in #page-commands, which
 * index.html places before the commands every page has, so the palette lists
 * the page's actions first.
 */
export class PageCommands {
  private elements: HTMLElement[] = [];

  set(commands: PageCommand[]): void {
    this.clear();
    const container = document.getElementById("page-commands") ?? document.body;
    this.elements = commands.map((command) => {
      const element = document.createElement("m-command") as CommandElement;
      element.id = `command_page-${command.id}`;
      element.dataset["label"] = command.label;
      element.dataset["group"] = command.group;
      if (command.keywords) {
        element.dataset["keywords"] = command.keywords;
      }
      if (command.keys) {
        // Before keys: setting keys registers the shortcut with this flag.
        element.setAttribute("preventdefault", "");
        element.setAttribute("keys", command.keys);
      }
      element.customCommand = () => command.run();
      container.append(element);
      return element;
    });
  }

  clear(): void {
    this.elements.forEach((element) => element.remove());
    this.elements = [];
  }
}

/** Show another page, the way the app's own links do. */
export function goTo(path: string): void {
  window.history.pushState({}, "", scopedPath(path));
  window.dispatchEvent(new PopStateEvent("popstate"));
}
