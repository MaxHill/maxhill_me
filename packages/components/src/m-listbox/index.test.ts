import { expect, html, fixture, waitUntil } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import { MListbox } from "./index";
import { MOption } from "../m-option";

MListbox.define();
MOption.define();

// Suite registration groups independent tests, not runtime logic.
// oxlint-disable-next-line max-lines-per-function
describe("m-listbox", () => {
  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("accessibility", () => {
    it("passes automated a11y tests", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox label="Fruits">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await expect(el).to.be.accessible();
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("ARIA roles and attributes", () => {
    it('should set aria-disabled="true" when disabled', async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox disabled>
          <m-option value="apple">Apple</m-option>
        </m-listbox>
      `);

      expect(el.getAttribute("aria-disabled")).to.equal("true");
      expect(el.getAttribute("tabindex")).to.equal("-1");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("list box options ARIA", () => {
    it('should set aria-selected="true" on selected option', async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox value="apple">
          <m-option value="apple">Apple</m-option>
          <m-option value="pear">Pear</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const pearOption = options[1] as MOption;

      expect(appleOption.getAttribute("aria-selected")).to.equal("true");
      expect(pearOption.getAttribute("aria-selected")).to.equal("false");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("keyboard navigation - single select", () => {
    it("should move focus to next option with ArrowDown", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );

      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );
      expect(el.getAttribute("aria-activedescendant")).to.equal(
        secondOption.id,
      );
    });

    it("should move focus to previous option with ArrowUp", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;
      const thirdOption = options[2] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );

      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === thirdOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      expect(el.getAttribute("aria-activedescendant")).to.equal(firstOption.id);
    });

    it("should move focus to last option with End", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const lastOption = options[2] as MOption;

      el.focus();
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );

      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === lastOption.id,
      );
      expect(el.getAttribute("aria-activedescendant")).to.equal(lastOption.id);
    });

    it("should select focused option with Space", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );

      expect(el.value).to.equal("apple");
      expect(firstOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should select focused option with Enter", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const _firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;

      el.focus();
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );

      expect(el.value).to.equal("banana");
      expect(secondOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should wrap to first option when ArrowDown is pressed on last option", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const lastOption = options[1] as MOption;

      el.focus();
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === lastOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      expect(el.getAttribute("aria-activedescendant")).to.equal(firstOption.id);
    });

    it("should wrap to last option when ArrowUp is pressed on first option", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const lastOption = options[1] as MOption;

      el.focus();
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === lastOption.id,
      );

      expect(el.getAttribute("aria-activedescendant")).to.equal(lastOption.id);
    });

    it("should set :state(focus) on virtually focused item", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      expect((firstOption as any)._internals.states.has("focus")).to.equal(
        true,
      );
      expect((secondOption as any)._internals.states.has("focus")).to.equal(
        false,
      );

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );

      expect((firstOption as any)._internals.states.has("focus")).to.equal(
        false,
      );
      expect((secondOption as any)._internals.states.has("focus")).to.equal(
        true,
      );
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("single selection behavior", () => {
    it("should select option on click", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;

      appleOption.click();

      expect(el.value).to.equal("apple");
      expect(appleOption.selected).to.equal(true);
      expect(appleOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should set virtual focus on click", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const bananaOption = options[1] as MOption;

      bananaOption.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
      bananaOption.click();

      expect(el.getAttribute("aria-activedescendant")).to.equal(
        bananaOption.id,
      );
      expect((bananaOption as any)._internals.states.has("focus")).to.equal(
        true,
      );
      expect((appleOption as any)._internals.states.has("focus")).to.equal(
        false,
      );
    });

    it("should only allow one selection at a time", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const bananaOption = options[1] as MOption;

      appleOption.click();
      expect(el.value).to.equal("apple");

      bananaOption.click();
      expect(el.value).to.equal("banana");
      expect(appleOption.getAttribute("aria-selected")).to.equal("false");
      expect(bananaOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should dispatch change event when value changes", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 1);
      const option = el.querySelector("m-option") as MOption;

      let changeEventFired = false;
      el.addEventListener("change", () => {
        changeEventFired = true;
      });

      option.click();

      expect(changeEventFired).to.equal(true);
    });

    it("should have correct element.value when change event fires", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const bananaOption = options[1] as MOption;

      let capturedValue: string | string[] | null = undefined;
      el.addEventListener("change", () => {
        capturedValue = el.value;
      });

      // Click first option
      appleOption.click();
      expect(capturedValue).to.equal("apple");

      // Click second option
      bananaOption.click();
      expect(capturedValue).to.equal("banana");
    });

    it("should have correct element.value in multiple mode when change event fires", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="multiple" name="fruit">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const bananaOption = options[1] as MOption;

      let capturedValue: string | string[] | null = undefined;
      el.addEventListener("change", () => {
        capturedValue = el.value;
      });

      // Click first option
      appleOption.click();
      expect(capturedValue).to.deep.equal(["apple"]);

      // Click second option
      bananaOption.click();
      expect(capturedValue).to.deep.equal(["apple", "banana"]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("keyboard navigation - single-focus mode", () => {
    it("should move focus with ArrowDown without changing selection", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="single-focus">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      // Arrow down should only move focus, not selection
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );

      expect(el.getAttribute("aria-activedescendant")).to.equal(
        secondOption.id,
      );
      expect(el.value).to.equal(null); // No selection yet
      expect(firstOption.getAttribute("aria-selected")).to.equal("false");
      expect(secondOption.getAttribute("aria-selected")).to.equal("false");
    });

    it("should select focused option with Space key", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="single-focus">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const secondOption = options[1] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      // Move focus to second option
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === secondOption.id,
      );

      // Space should select the focused option
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );

      expect(el.value).to.equal("banana");
      expect(secondOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should select focused option with Enter key", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="single-focus">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const thirdOption = options[2] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      // Move focus to third option
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === thirdOption.id,
      );

      // Enter should select the focused option
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );

      expect(el.value).to.equal("orange");
      expect(thirdOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should return string value in single-focus mode, not array", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="single-focus">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;

      firstOption.click();

      expect(el.value).to.equal("apple");
      expect(typeof el.value).to.equal("string");
      expect(Array.isArray(el.value)).to.equal(false);
    });

    it("should move focus with Home/End keys without selecting", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="single-focus">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const firstOption = options[0] as MOption;
      const lastOption = options[2] as MOption;

      el.focus();
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );

      // End should move focus to last option without selecting
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === lastOption.id,
      );
      expect(el.value).to.equal(null);

      // Home should move focus to first option without selecting
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
      await waitUntil(
        () => el.getAttribute("aria-activedescendant") === firstOption.id,
      );
      expect(el.value).to.equal(null);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("multiple selection behavior", () => {
    it("should allow multiple selections", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruits" mode="multiple">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
          <m-option value="orange">Orange</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 3);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;
      const bananaOption = options[1] as MOption;

      appleOption.click();
      expect(el.value).to.deep.equal(["apple"]);

      bananaOption.click();
      expect(el.value).to.deep.equal(["apple", "banana"]);
      expect(appleOption.getAttribute("aria-selected")).to.equal("true");
      expect(bananaOption.getAttribute("aria-selected")).to.equal("true");
    });

    it("should toggle selection on click in multiple mode", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruits" mode="multiple">
          <m-option value="apple">Apple</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 1);
      const option = el.querySelector("m-option") as MOption;

      option.click();
      expect(el.value).to.deep.equal(["apple"]);
      expect(option.getAttribute("aria-selected")).to.equal("true");

      option.click();
      expect(el.value).to.deep.equal([]);
      expect(option.getAttribute("aria-selected")).to.equal("false");
    });

    it("should toggle selection with Space in multiple mode", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruits" mode="multiple">
          <m-option value="apple">Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;

      el.setFocus(appleOption);
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
      expect(el.value).to.deep.equal(["apple"]);

      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
      expect(el.value).to.deep.equal([]);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("form integration", () => {
    it("supports labeled, required radio alternatives with immediate arrow selection", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox variant="simple" mode="single-select" name="delivery"
            label="Delivery" required>
            <m-option value="standard">Standard</m-option>
            <m-option value="unavailable" disabled>Unavailable</m-option>
            <m-option value="express">Express</m-option>
          </m-listbox>
        </form>
      `);
      const list = form.querySelector<MListbox>("m-listbox")!;
      let submissions = 0;
      form.addEventListener("submit", (event) => { event.preventDefault(); submissions++; });
      expect(list.getAttribute("aria-label")).to.equal("Delivery");
      expect(list.getAttribute("role")).to.equal("listbox");
      await expect(list).to.be.accessible();
      expect(list.validity.valueMissing).to.equal(true);
      expect(new FormData(form).has("delivery")).to.equal(false);
      form.requestSubmit();
      expect(submissions).to.equal(0);

      list.shadowRoot!.querySelector("label")!.click();
      expect(document.activeElement).to.equal(list);
      expect(list.selectedValues).to.deep.equal([]);
      await sendKeys({ press: "ArrowDown" });
      expect(list.selectedValues).to.deep.equal(["express"]);
      expect(list.querySelector('[value="express"]')!.getAttribute("aria-selected"))
        .to.equal("true");
      expect(new FormData(form).getAll("delivery")).to.deep.equal(["express"]);
      expect(form.checkValidity()).to.equal(true);
      expect(submissions).to.equal(0);
      await sendKeys({ press: "ArrowUp" });
      expect(list.selectedValues).to.deep.equal(["standard"]);
      expect(new FormData(form).getAll("delivery")).to.deep.equal(["standard"]);
      form.requestSubmit();
      expect(submissions).to.equal(1);

      form.reset();
      expect(list.selectedValues).to.deep.equal([]);
      expect(new FormData(form).has("delivery")).to.equal(false);
      expect(list.validity.valueMissing).to.equal(true);
      expect(form.checkValidity()).to.equal(false);
    });

    it("should participate in form submission", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruit" value="apple">
            <m-option value="apple">Apple</m-option>
            <m-option value="banana">Banana</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 2);
      const formData = new FormData(form);

      expect(formData.get("fruit")).to.equal("apple");
    });

    it("should update form value when selection changes", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruit">
            <m-option value="apple">Apple</m-option>
            <m-option value="banana">Banana</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 2);
      const _listBox = form.querySelector("m-listbox") as MListbox;
      const options = form.querySelectorAll("m-option");
      const bananaOption = options[1] as MOption;

      bananaOption.click();

      const formData = new FormData(form);
      expect(formData.get("fruit")).to.equal("banana");
    });

    it("should initialize value from pre-selected option", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruit">
            <m-option value="apple">Apple</m-option>
            <m-option value="banana" selected>Banana</m-option>
            <m-option value="cherry">Cherry</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 3);
      const listBox = form.querySelector("m-listbox") as MListbox;

      expect(listBox.value).to.equal("banana");

      const formData = new FormData(form);
      expect(formData.get("fruit")).to.equal("banana");
    });

    it("should initialize value from multiple pre-selected options", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruits" mode="multiple">
            <m-option value="apple" selected>Apple</m-option>
            <m-option value="banana">Banana</m-option>
            <m-option value="cherry" selected>Cherry</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 3);
      const listBox = form.querySelector("m-listbox") as MListbox;

      expect(listBox.value).to.deep.equal(["apple", "cherry"]);
      expect(listBox.selectedValues).to.deep.equal(["apple", "cherry"]);

      const formData = new FormData(form);
      expect(formData.getAll("fruits")).to.deep.equal(["apple", "cherry"]);
    });

    it("syncs multiple selection when option.selected changes", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruits" mode="multiple">
            <m-option value="apple">Apple</m-option>
            <m-option value="banana">Banana</m-option>
            <m-option value="cherry">Cherry</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 3);
      const listBox = form.querySelector("m-listbox") as MListbox;
      const options = form.querySelectorAll("m-option");
      const apple = options[0] as MOption;
      const cherry = options[2] as MOption;

      apple.selected = true;
      cherry.selected = true;

      await waitUntil(() => listBox.selectedValues.length === 2);

      expect(listBox.selectedValues).to.deep.equal(["apple", "cherry"]);
      const formData = new FormData(form);
      expect(formData.getAll("fruits")).to.deep.equal(["apple", "cherry"]);
    });

    it("enforces single selection when option.selected changes", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruit">
            <m-option value="apple">Apple</m-option>
            <m-option value="banana">Banana</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 2);
      const listBox = form.querySelector("m-listbox") as MListbox;
      const options = form.querySelectorAll("m-option");
      const apple = options[0] as MOption;
      const banana = options[1] as MOption;

      apple.selected = true;
      await waitUntil(() => listBox.value === "apple");

      banana.selected = true;
      await waitUntil(() => listBox.value === "banana");

      expect(apple.selected).to.equal(false);
      expect(banana.selected).to.equal(true);

      const formData = new FormData(form);
      expect(formData.get("fruit")).to.equal("banana");
    });

    it("should handle its own disabled state in a form", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-listbox name="fruit">
            <m-option value="apple">Apple</m-option>
          </m-listbox>
        </form>
      `);

      await waitUntil(() => form.querySelectorAll("m-option").length === 1);
      const listBox = form.querySelector("m-listbox") as MListbox;
      listBox.select(form.querySelector("m-option") as MOption);
      expect(new FormData(form).get("fruit")).to.equal("apple");

      listBox.disabled = true;
      expect(listBox.getAttribute("aria-disabled")).to.equal("true");
      expect(listBox.getAttribute("tabindex")).to.equal("-1");
      expect(new FormData(form).has("fruit")).to.equal(false);

      listBox.disabled = false;
      expect(listBox.hasAttribute("aria-disabled")).to.equal(false);
      expect(listBox.getAttribute("tabindex")).to.equal("0");
      expect(new FormData(form).has("fruit")).to.equal(true);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("disabled options", () => {
    it("should not select disabled options", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox name="fruit">
          <m-option value="apple" disabled>Apple</m-option>
          <m-option value="banana">Banana</m-option>
        </m-listbox>
      `);

      await waitUntil(() => el.querySelectorAll("m-option").length === 2);
      const options = el.querySelectorAll("m-option");
      const appleOption = options[0] as MOption;

      appleOption.click();

      expect(el.value).to.equal(null);
      expect(appleOption.getAttribute("aria-selected")).to.equal("false");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("selection events", () => {
    const EVENT_TYPES = [
      "change", "m-listbox-change", "m-listbox-select", "m-listbox-unselected",
    ];
    const countEvents = (el: MListbox) => {
      const counts: Record<string, number> = {};
      for (const type of EVENT_TYPES) {
        el.addEventListener(type, () => {
          counts[type] = (counts[type] ?? 0) + 1;
        });
      }
      return counts;
    };
    const option = (el: MListbox, value: string) =>
      el.querySelector<MOption>(`m-option[value="${value}"]`)!;

    it("sends each event once per click, after the value changes", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="a" selected>A</m-option>
          <m-option value="b">B</m-option>
        </m-listbox>
      `);
      const counts = countEvents(el);
      let valueAtChange: unknown;
      el.addEventListener("change", () => (valueAtChange = el.value));

      option(el, "b").click();

      expect(counts).to.deep.equal({
        change: 1, "m-listbox-change": 1, "m-listbox-select": 1, "m-listbox-unselected": 1,
      });
      expect(valueAtChange).to.equal("b");
    });

    it("sends one change per keyboard selection", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="a" selected>A</m-option>
          <m-option value="b">B</m-option>
        </m-listbox>
      `);
      el.focus();
      const counts = countEvents(el);

      el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));

      expect(el.value).to.equal("b");
      expect(counts.change).to.equal(1);
    });

    it("sends one change per toggle in multiple mode", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox mode="multiple">
          <m-option value="a">A</m-option>
          <m-option value="b">B</m-option>
        </m-listbox>
      `);
      const counts = countEvents(el);

      option(el, "a").click();
      option(el, "b").click();

      expect(el.value).to.deep.equal(["a", "b"]);
      expect(counts.change).to.equal(2);
    });

    it("updates the value once when code selects an option", async () => {
      const el = await fixture<MListbox>(html`
        <m-listbox>
          <m-option value="a" selected>A</m-option>
          <m-option value="b">B</m-option>
        </m-listbox>
      `);
      const counts = countEvents(el);

      option(el, "b").selected = true;

      expect(el.value).to.equal("b");
      expect(option(el, "a").selected).to.equal(false);
      expect(counts.change).to.equal(1);
    });
  });
});
