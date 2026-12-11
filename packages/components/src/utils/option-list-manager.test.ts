import { expect, fixture, html } from "@open-wc/testing";
import {
  OptionListManager,
  type OptionLike,
  type SelectionMode,
  type SelectionResult,
} from "./option-list-manager";
import { MOption } from "../m-option";

MOption.define();

interface Setup {
  container: HTMLElement;
  manager: OptionListManager;
  options: MOption[];
  selections: SelectionResult[];
  focuses: (OptionLike | null)[];
}

async function setup(mode?: SelectionMode, count = 3): Promise<Setup> {
  const container = await fixture<HTMLElement>(html`
    <div>
      ${Array.from(
        { length: count },
        (_, i) => html`<m-option value=${String(i + 1)}>Option ${i + 1}</m-option>`,
      )}
    </div>
  `);
  const selections: SelectionResult[] = [];
  const focuses: (OptionLike | null)[] = [];
  const manager = new OptionListManager(
    container,
    "m-option",
    {
      selectCallback: (result) => selections.push(result),
      focusCallback: (option) => focuses.push(option),
    },
    mode,
  );
  const options = Array.from(container.querySelectorAll<MOption>("m-option"));
  return { container, manager, options, selections, focuses };
}

function press(
  manager: OptionListManager,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init });
  manager.handleKeydown(event);
  return event;
}

function selected(options: MOption[]): boolean[] {
  return options.map((option) => option.selected);
}

// Suite registration groups independent tests, not runtime logic.
// oxlint-disable-next-line max-lines-per-function
describe("OptionListManager", () => {
  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("option getters", () => {
    it("queries matching options from the target's light DOM", async () => {
      const container = await fixture<HTMLElement>(html`
        <div>
          <m-option value="1" class="active">Option 1</m-option>
          <div class="group">
            <m-option value="2">Option 2</m-option>
            <m-option value="3" class="active">Option 3</m-option>
          </div>
        </div>
      `);

      const all = new OptionListManager(container, "m-option");
      const active = new OptionListManager(container, "m-option.active");
      const none = new OptionListManager(container, "m-missing");

      expect(all.options.map((o) => o.value)).to.deep.equal(["1", "2", "3"]);
      expect(active.options.map((o) => o.value)).to.deep.equal(["1", "3"]);
      expect(all.options[0]).to.be.instanceOf(MOption);
      expect(none.options).to.deep.equal([]);
    });

    it("reflects options added after construction", async () => {
      const { container, manager } = await setup();
      const added = document.createElement("m-option") as MOption;
      added.value = "4";
      container.appendChild(added);

      expect(manager.options).to.have.lengthOf(4);
      expect(manager.lastOption).to.equal(added);
    });

    it("returns first and last options", async () => {
      const { manager, options } = await setup();
      expect(manager.firstOption).to.equal(options[0]);
      expect(manager.lastOption).to.equal(options[2]);

      const single = await setup(undefined, 1);
      expect(single.manager.firstOption).to.equal(single.options[0]);
      expect(single.manager.lastOption).to.equal(single.options[0]);
    });

    it("returns null or nothing when there are no options", async () => {
      const { manager } = await setup(undefined, 0);
      expect(manager.firstOption).to.equal(null);
      expect(manager.lastOption).to.equal(null);
      expect(manager.nextOption).to.equal(null);
      expect(manager.previousOption).to.equal(null);
      expect(manager.selectedOptions).to.deep.equal([]);
      expect(manager.selectedValues).to.deep.equal([]);
    });

    it("returns next/previous relative to focus, with wraparound", async () => {
      const { manager, options } = await setup();
      expect(manager.nextOption).to.equal(options[0]);
      expect(manager.previousOption).to.equal(options[2]);

      manager.focus(options[1]);
      expect(manager.nextOption).to.equal(options[2]);
      expect(manager.previousOption).to.equal(options[0]);

      manager.focus(options[2]);
      expect(manager.nextOption).to.equal(options[0]);

      manager.focus(options[0]);
      expect(manager.previousOption).to.equal(options[2]);
    });

    it("returns selected options and their non-empty values", async () => {
      const container = await fixture<HTMLElement>(html`
        <div>
          <m-option value="red" selected>Red</m-option>
          <m-option value="green">Green</m-option>
          <m-option selected>No value</m-option>
          <m-option value="blue" selected>Blue</m-option>
        </div>
      `);
      const manager = new OptionListManager(container, "m-option");
      const options = manager.options;

      expect(manager.selectedOptions).to.deep.equal([
        options[0],
        options[2],
        options[3],
      ]);
      expect(manager.selectedValues).to.deep.equal(["red", "blue"]);

      (options[1] as MOption).selected = true;
      expect(manager.selectedValues).to.deep.equal(["red", "green", "blue"]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("focus", () => {
    it("starts with no focused element", async () => {
      const { manager } = await setup();
      expect(manager.focusedElement).to.equal(null);
    });

    it("moves the focused state and notifies the callback", async () => {
      const { manager, options, focuses } = await setup();

      manager.focus(options[0]);
      expect(options[0].focused).to.equal(true);
      expect(manager.focusedElement).to.equal(options[0]);

      manager.focus(options[1]);
      expect(options[0].hasAttribute("focused")).to.equal(false);
      expect(options[1].focused).to.equal(true);
      expect(options.filter((o) => o.focused)).to.have.lengthOf(1);
      expect(focuses).to.deep.equal([options[0], options[1]]);
    });

    it("ignores null", async () => {
      const { manager, options, focuses } = await setup();
      manager.focus(options[0]);
      manager.focus(null);
      expect(manager.focusedElement).to.equal(options[0]);
      expect(focuses).to.have.lengthOf(1);
    });

    it("focusFirst/focusLast focus the ends", async () => {
      const { manager, options } = await setup();
      manager.focusLast();
      expect(manager.focusedElement).to.equal(options[2]);
      manager.focusFirst();
      expect(manager.focusedElement).to.equal(options[0]);
    });

    it("focusNext/focusPrev step and wrap around", async () => {
      const { manager, options } = await setup();
      manager.focusNext();
      expect(manager.focusedElement).to.equal(options[0]);
      manager.focusNext();
      manager.focusNext();
      expect(manager.focusedElement).to.equal(options[2]);
      manager.focusNext();
      expect(manager.focusedElement).to.equal(options[0]);
      manager.focusPrev();
      expect(manager.focusedElement).to.equal(options[2]);
      manager.focusPrev();
      expect(manager.focusedElement).to.equal(options[1]);
    });

    it("focusPrev focuses the last option when nothing is focused", async () => {
      const { manager, options } = await setup();
      manager.focusPrev();
      expect(manager.focusedElement).to.equal(options[2]);
    });

    it("focus methods do nothing without options", async () => {
      const { manager, focuses } = await setup(undefined, 0);
      manager.focusFirst();
      manager.focusLast();
      manager.focusNext();
      manager.focusPrev();
      expect(manager.focusedElement).to.equal(null);
      expect(focuses).to.deep.equal([]);
    });

    it("focusBlur clears focus and notifies with null", async () => {
      const { manager, options, focuses } = await setup();
      manager.focusBlur();
      expect(focuses).to.deep.equal([]);

      manager.focus(options[1]);
      manager.focusBlur();
      expect(options[1].hasAttribute("focused")).to.equal(false);
      expect(manager.focusedElement).to.equal(null);
      expect(focuses).to.deep.equal([options[1], null]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("select - single modes", () => {
    for (const mode of [undefined, "single-select", "single-focus"] as const) {
      it(`selects one option and deselects others (${mode ?? "default"})`, async () => {
        const { manager, options } = await setup(mode);
        manager.select(options[0]);
        manager.select(options[1]);
        expect(selected(options)).to.deep.equal([false, true, false]);
        manager.select(options[1]);
        expect(selected(options)).to.deep.equal([false, true, false]);
      });
    }

    it("moves focus to the selected option", async () => {
      const { manager, options } = await setup("single-select");
      manager.focus(options[0]);
      manager.select(options[2]);
      expect(manager.focusedElement).to.equal(options[2]);
      expect(options[2].focused).to.equal(true);
      expect(options[0].hasAttribute("focused")).to.equal(false);
    });

    it("reports a non-toggle SelectionResult to the callback", async () => {
      const { manager, options, selections } = await setup("single-select");
      options[0].selected = true;
      options[2].selected = true;
      manager.select(options[1]);

      expect(selections).to.have.lengthOf(1);
      expect(selections[0]).to.deep.equal({
        itemToSelect: options[1],
        itemsToDeselect: [options[0], options[2]],
        shouldToggle: false,
        newFocusTarget: options[1],
      });
    });

    it("does not list the target among items to deselect", async () => {
      const { manager, options, selections } = await setup("single-select");
      options[1].selected = true;
      manager.select(options[1]);
      expect(selections[0].itemsToDeselect).to.deep.equal([]);
      expect(options[1].selected).to.equal(true);
    });

    it("ignores a missing option", async () => {
      const { manager, selections } = await setup("single-select");
      manager.select(null as unknown as OptionLike);
      expect(selections).to.deep.equal([]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("select - multiple mode", () => {
    it("toggles options without deselecting others", async () => {
      const { manager, options } = await setup("multiple");
      manager.select(options[0]);
      manager.select(options[2]);
      expect(selected(options)).to.deep.equal([true, false, true]);
      manager.select(options[0]);
      expect(selected(options)).to.deep.equal([false, false, true]);
      expect(manager.selectedValues).to.deep.equal(["3"]);
    });

    it("keeps focus where it is", async () => {
      const { manager, options } = await setup("multiple");
      manager.focus(options[0]);
      manager.select(options[2]);
      expect(manager.focusedElement).to.equal(options[0]);
      expect(options[2].focused).to.equal(false);
    });

    it("reports a toggle SelectionResult to the callback", async () => {
      const { manager, options, selections } = await setup("multiple");
      options[0].selected = true;
      manager.focus(options[1]);
      manager.select(options[2]);

      expect(selections[0]).to.deep.equal({
        itemToSelect: options[2],
        itemsToDeselect: [],
        shouldToggle: true,
        newFocusTarget: options[1],
      });
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("select helpers", () => {
    it("selectFocused selects the focused option, or nothing", async () => {
      const { manager, options, selections } = await setup("single-select");
      manager.selectFocused();
      expect(selections).to.deep.equal([]);

      manager.focus(options[1]);
      manager.selectFocused();
      expect(selected(options)).to.deep.equal([false, true, false]);
    });

    it("selectFocused toggles in multiple mode", async () => {
      const { manager, options } = await setup("multiple");
      manager.focus(options[1]);
      manager.selectFocused();
      expect(options[1].selected).to.equal(true);
      manager.selectFocused();
      expect(options[1].selected).to.equal(false);
    });

    it("selectFirst/selectLast select the ends", async () => {
      const { manager, options } = await setup("single-select");
      manager.selectLast();
      expect(selected(options)).to.deep.equal([false, false, true]);
      manager.selectFirst();
      expect(selected(options)).to.deep.equal([true, false, false]);
    });

    it("selectNext/selectPrev move relative to focus", async () => {
      const { manager, options } = await setup("single-select");
      manager.focus(options[1]);
      manager.selectNext();
      expect(selected(options)).to.deep.equal([false, false, true]);
      manager.selectPrev();
      expect(selected(options)).to.deep.equal([false, true, false]);
      expect(manager.focusedElement).to.equal(options[1]);
    });

    it("select helpers do nothing without options", async () => {
      const { manager, selections } = await setup("single-select", 0);
      manager.selectFirst();
      manager.selectLast();
      manager.selectNext();
      manager.selectPrev();
      expect(selections).to.deep.equal([]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("handleKeydown - single-select mode", () => {
    it("ArrowDown/ArrowUp move the selection with wraparound", async () => {
      const { manager, options } = await setup("single-select");
      press(manager, "ArrowDown");
      expect(selected(options)).to.deep.equal([true, false, false]);
      press(manager, "ArrowDown");
      expect(selected(options)).to.deep.equal([false, true, false]);
      expect(manager.focusedElement).to.equal(options[1]);
      press(manager, "ArrowUp");
      press(manager, "ArrowUp");
      expect(selected(options)).to.deep.equal([false, false, true]);
      press(manager, "ArrowDown");
      expect(selected(options)).to.deep.equal([true, false, false]);
    });

    it("Home/End select the ends", async () => {
      const { manager, options } = await setup("single-select");
      press(manager, "End");
      expect(selected(options)).to.deep.equal([false, false, true]);
      press(manager, "Home");
      expect(selected(options)).to.deep.equal([true, false, false]);
      expect(manager.focusedElement).to.equal(options[0]);
    });

    it("Ctrl+N/Ctrl+P move the selection", async () => {
      const { manager, options } = await setup("single-select");
      press(manager, "n", { ctrlKey: true });
      press(manager, "n", { ctrlKey: true });
      expect(selected(options)).to.deep.equal([false, true, false]);
      press(manager, "p", { ctrlKey: true });
      expect(selected(options)).to.deep.equal([true, false, false]);
    });

    it("Space and Enter select the focused option", async () => {
      const { manager, options } = await setup("single-select");
      manager.focus(options[1]);
      press(manager, " ");
      expect(selected(options)).to.deep.equal([false, true, false]);
      manager.focus(options[2]);
      press(manager, "Enter");
      expect(selected(options)).to.deep.equal([false, false, true]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("handleKeydown - single-focus mode", () => {
    it("Arrow, Home, End, and Ctrl+N/P move focus only", async () => {
      const { manager, options, selections } = await setup("single-focus");
      press(manager, "ArrowDown");
      expect(manager.focusedElement).to.equal(options[0]);
      press(manager, "ArrowUp");
      expect(manager.focusedElement).to.equal(options[2]);
      press(manager, "Home");
      expect(manager.focusedElement).to.equal(options[0]);
      press(manager, "End");
      expect(manager.focusedElement).to.equal(options[2]);
      press(manager, "n", { ctrlKey: true });
      expect(manager.focusedElement).to.equal(options[0]);
      press(manager, "p", { ctrlKey: true });
      expect(manager.focusedElement).to.equal(options[2]);
      expect(selections).to.deep.equal([]);
      expect(selected(options)).to.deep.equal([false, false, false]);
    });

    it("Space and Enter select the focused option exclusively", async () => {
      const { manager, options } = await setup("single-focus");
      press(manager, "ArrowDown");
      press(manager, " ");
      expect(selected(options)).to.deep.equal([true, false, false]);
      press(manager, "ArrowDown");
      press(manager, "Enter");
      expect(selected(options)).to.deep.equal([false, true, false]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("handleKeydown - multiple mode", () => {
    it("Arrow, Home, End, and Ctrl+N/P move focus only", async () => {
      const { manager, options, selections } = await setup("multiple");
      press(manager, "ArrowDown");
      press(manager, "ArrowDown");
      expect(manager.focusedElement).to.equal(options[1]);
      press(manager, "ArrowUp");
      expect(manager.focusedElement).to.equal(options[0]);
      press(manager, "End");
      expect(manager.focusedElement).to.equal(options[2]);
      press(manager, "Home");
      expect(manager.focusedElement).to.equal(options[0]);
      press(manager, "p", { ctrlKey: true });
      expect(manager.focusedElement).to.equal(options[2]);
      press(manager, "n", { ctrlKey: true });
      expect(manager.focusedElement).to.equal(options[0]);
      expect(selections).to.deep.equal([]);
    });

    it("Shift+ArrowDown/ArrowUp move focus and extend selection", async () => {
      const { manager, options } = await setup("multiple");
      manager.focus(options[0]);
      press(manager, "ArrowDown", { shiftKey: true });
      expect(manager.focusedElement).to.equal(options[1]);
      expect(selected(options)).to.deep.equal([false, true, false]);
      press(manager, "ArrowDown", { shiftKey: true });
      expect(selected(options)).to.deep.equal([false, true, true]);
      press(manager, "ArrowUp");
      press(manager, "ArrowUp", { shiftKey: true });
      expect(manager.focusedElement).to.equal(options[0]);
      expect(selected(options)).to.deep.equal([true, true, true]);
    });

    it("Shift+Home/End focus the ends and select them", async () => {
      const { manager, options } = await setup("multiple");
      press(manager, "End", { shiftKey: true });
      expect(manager.focusedElement).to.equal(options[2]);
      expect(selected(options)).to.deep.equal([false, false, true]);
      press(manager, "Home", { shiftKey: true });
      expect(manager.focusedElement).to.equal(options[0]);
      expect(selected(options)).to.deep.equal([true, false, true]);
    });

    it("Space and Enter toggle the focused option", async () => {
      const { manager, options } = await setup("multiple");
      manager.focus(options[1]);
      press(manager, " ");
      expect(selected(options)).to.deep.equal([false, true, false]);
      press(manager, "Enter");
      expect(selected(options)).to.deep.equal([false, false, false]);
      expect(manager.focusedElement).to.equal(options[1]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("handleKeydown - event handling", () => {
    it("stops propagation of every keydown", async () => {
      const { container, manager } = await setup("single-select");
      const child = container.querySelector("m-option")!;
      let bubbled = false;
      container.addEventListener("keydown", () => (bubbled = true));
      child.addEventListener("keydown", manager.handleKeydown);

      child.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      expect(bubbled).to.equal(false);
    });

    for (const mode of ["single-select", "single-focus", "multiple"] as const) {
      it(`prevents default for handled keys only (${mode})`, async () => {
        const { manager } = await setup(mode);
        const handled: [string, KeyboardEventInit?][] = [
          ["ArrowDown"],
          ["ArrowUp"],
          ["Home"],
          ["End"],
          [" "],
          ["Enter"],
          ["n", { ctrlKey: true }],
          ["p", { ctrlKey: true }],
        ];
        for (const [key, init] of handled) {
          expect(press(manager, key, init).defaultPrevented, key).to.equal(true);
        }
        expect(press(manager, "a").defaultPrevented).to.equal(false);
        expect(press(manager, "n").defaultPrevented).to.equal(false);
      });
    }
  });
});
