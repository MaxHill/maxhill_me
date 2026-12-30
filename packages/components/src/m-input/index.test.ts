import { expect, html, fixture } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import { MInput } from "./index";
import { MTextarea } from "../m-textarea";

MInput.define();
MTextarea.define();

it("preserves literal text and accessible names when fields connect and reconnect", async () => {
  const value = '"quoted" &amp; </textarea><strong>literal</strong>\nnext line';
  const label = 'Notes <strong>& "quotes"';
  const form = await fixture<HTMLFormElement>(html`<form>
    <m-input name="title" aria-label="Course name" .value=${value}></m-input>
    <m-textarea name="notes" label=${label} placeholder=${label} .value=${value}></m-textarea>
  </form>`);
  const input = form.querySelector<MInput>("m-input")!;
  expect(input.shadowRoot!.querySelector("input")!.value).to.equal(value.replace("\n", ""));
  expect(input.shadowRoot!.querySelector("input")!.getAttribute("aria-label"))
    .to.equal("Course name");
  input.setAttribute("aria-label", "New course name");
  expect(input.shadowRoot!.querySelector("input")!.getAttribute("aria-label"))
    .to.equal("New course name");
  const notes = form.querySelector<MTextarea>("m-textarea")!;
  notes.remove();
  form.append(notes);
  expect(notes.shadowRoot!.querySelector("textarea")!.value).to.equal(value);
  expect(notes.shadowRoot!.querySelector("textarea")!.placeholder).to.equal(label);
  expect(notes.shadowRoot!.querySelector("label")!.textContent).to.equal(label);
  expect(notes.shadowRoot!.querySelector("strong")).to.equal(null);
  expect(new FormData(form).get("notes")).to.equal(value);
});

it("keeps custom errors until cleared without losing built-in text constraints", async () => {
  const form = await fixture<HTMLFormElement>(html`<form>
    <m-input name="title" label="Title" required minlength="3"></m-input>
    <m-textarea name="notes" label="Notes" required minlength="3"></m-textarea>
  </form>`);
  for (const field of form.querySelectorAll<MInput | MTextarea>("m-input, m-textarea")) {
    field.value = "valid";
    field.setCustomValidity("Choose a different value.");
    expect(field.validity.customError).to.equal(true);
    expect(field.validationMessage).to.equal("Choose a different value.");
    expect(form.reportValidity()).to.equal(false);
    field.value = "another";
    expect(field.validity.customError).to.equal(true);
    field.value = "ab";
    field.setCustomValidity("");
    expect(field.validity.customError).to.equal(false);
    expect(field.validity.tooShort).to.equal(true);
    field.value = "saved";
    expect(field.checkValidity()).to.equal(true);
    expect(field.validationMessage).to.equal("");
    expect(new FormData(form).get(field.name!)).to.equal("saved");
  }
  expect(form.reportValidity()).to.equal(true);
  form.reset();
  for (const field of form.querySelectorAll<MInput | MTextarea>("m-input, m-textarea")) {
    expect(field.validity.valueMissing).to.equal(true);
    expect(field.matches(":state(user-invalid)")).to.equal(false);
  }
  expect(form.checkValidity()).to.equal(false);
});

it("delivers one committed change per text edit to the form with the host value", async () => {
  const changes: [EventTarget | null, FormDataEntryValue | null][] = [];
  const form = await fixture<HTMLFormElement>(html`<form>
    <m-input name="title" label="Title"></m-input>
    <m-textarea name="notes" label="Notes"></m-textarea>
    <button type="button">Leave field</button>
  </form>`);
  form.addEventListener("change", (event) => {
    const field = event.target as MInput | MTextarea;
    changes.push([field, new FormData(form).get(field.name!)]);
  });
  const fields = [...form.querySelectorAll<MInput | MTextarea>("m-input, m-textarea")];
  for (const [index, field] of fields.entries()) {
    field.focus();
    await sendKeys({ type: `Edit ${index}` });
    form.querySelector("button")!.focus();
  }
  expect(changes).to.deep.equal([[fields[0], "Edit 0"], [fields[1], "Edit 1"]]);
});

it("submits on Enter once and respects an already handled shortcut", async () => {
  const form = await fixture<HTMLFormElement>(html`<form>
    <m-input name="title" label="Title" value="Ready"></m-input>
    <button>Save</button>
  </form>`);
  let submissions = 0;
  form.addEventListener("submit", (event) => { event.preventDefault(); submissions++; });
  form.querySelector<MInput>("m-input")!.focus();
  await sendKeys({ press: "Enter" });
  expect(submissions).to.equal(1);
  form.addEventListener("keydown", (event) => event.preventDefault(), { capture: true });
  await sendKeys({ press: "Enter" });
  expect(submissions).to.equal(1);
});

// Suite registration groups independent tests, not runtime logic.
// oxlint-disable-next-line max-lines-per-function
describe("m-input", () => {
  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("accessibility", () => {
    it("should be accessible", async () => {
      const el = await fixture(html`
        <m-input label="Test input">Test content</m-input>
      `);

      await expect(el).to.be.accessible();
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("basic rendering", () => {
    it("should render with default values", async () => {
      const el = await fixture<MInput>(html` <m-input></m-input> `);

      expect(el).to.be.instanceOf(MInput);
      expect(el.value).to.equal("");
      expect(el.type).to.equal("text");
      expect(el.required).to.equal(false);
      expect(el.disabled).to.equal(false);
    });

    it("should render with label", async () => {
      const el = await fixture<MInput>(html`
        <m-input label="Email"></m-input>
      `);

      const label = el.shadowRoot!.querySelector("label");
      expect(label?.textContent).to.equal("Email");
    });

    it("should render with value", async () => {
      const el = await fixture<MInput>(html`
        <m-input value="test@example.com"></m-input>
      `);

      expect(el.value).to.equal("test@example.com");
      const input = el.shadowRoot!.querySelector("input");
      expect(input?.value).to.equal("test@example.com");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("validation behavior", () => {
    it("should NOT show error on initial render for required empty input", async () => {
      const el = await fixture<MInput>(html`
        <m-input required label="Name"></m-input>
      `);

      const errorEl = el.shadowRoot!.querySelector(".error");
      expect(errorEl?.textContent).to.equal("");
      expect(errorEl?.style.display).not.to.equal("block");
    });

    it("should NOT validate on change", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      const input = el.shadowRoot!.querySelector("input")!;
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      const errorEl = el.shadowRoot!.querySelector(".error");
      expect(errorEl?.textContent).to.equal("");
    });

    it("should validate when reportValidity() is called", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      const isValid = el.reportValidity();

      expect(isValid).to.equal(false);
      const errorEl = el.shadowRoot!.querySelector(".error");
      expect(errorEl?.textContent).not.to.equal("");
    });

    it("should validate when checkValidity() is called", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      const isValid = el.checkValidity();

      expect(isValid).to.equal(false);
    });

    it("should dispatch m-invalid event on failed validation", async () => {
      const el = await fixture<MInput>(html`
        <m-input minlength="5"></m-input>
      `);

      let invalidEventFired = false;
      let validationMessage = "";

      el.addEventListener("m-invalid", (e: Event) => {
        invalidEventFired = true;
        validationMessage = (e as CustomEvent).detail.validationMessage;
      });

      // Set a value that's too short and trigger validation by blurring
      const input = el.shadowRoot!.querySelector("input")!;
      input.value = "abc";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(invalidEventFired).to.equal(true);
      expect(Boolean(validationMessage)).to.equal(true);
      expect(validationMessage).to.include("5 characters");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("error display", () => {
    it("should show error message after validation fails", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      // Trigger validation by blurring empty required field
      const input = el.shadowRoot!.querySelector("input")!;
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      const errorEl = el.shadowRoot!.querySelector(".error") as HTMLElement;
      const displayStyle = window.getComputedStyle(errorEl).display;
      // Should be visible (inline-block in CSS, but may compute to block)
      expect(displayStyle).to.not.equal("none");
      expect(Boolean(errorEl?.textContent)).to.equal(true);
    });

    it("should hide error message after validation passes", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      // Trigger validation by blurring empty required field
      const input = el.shadowRoot!.querySelector("input")!;
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      const errorEl = el.shadowRoot!.querySelector(".error") as HTMLElement;
      // Should be visible (inline-block in CSS, but may compute to block)
      expect(window.getComputedStyle(errorEl).display).to.not.equal("none");

      // Fix the validation error
      el.value = "valid";
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(window.getComputedStyle(errorEl).display).to.equal("none");
      expect(errorEl?.textContent).to.equal("");
    });

    it("should update aria-invalid based on validation state", async () => {
      const el = await fixture<MInput>(html` <m-input required></m-input> `);

      // Trigger validation by blurring empty required field
      const input = el.shadowRoot!.querySelector("input")!;
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Should be invalid
      expect(el.internals.ariaInvalid).to.equal("true");

      // Fix the validation error
      el.value = "valid";
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Should now be valid
      expect(el.internals.ariaInvalid).to.equal("false");
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("focus management", () => {
    it("should focus input when focus() is called", async () => {
      const el = await fixture<MInput>(html` <m-input></m-input> `);

      el.focus();

      expect(document.activeElement).to.equal(el);
    });

    it("should blur input when blur() is called", async () => {
      const el = await fixture<MInput>(html` <m-input></m-input> `);

      el.focus();
      el.blur();

      expect(document.activeElement).not.to.equal(el);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("form validation", () => {
    it("should be invalid when required field is empty", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" required></m-input>
      `);

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.valueMissing).to.equal(true);
    });

    it("should be valid when required field has value", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" required value="test"></m-input>
      `);

      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.valueMissing).to.equal(false);
    });

    it("should validate minlength constraint", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" minlength="3"></m-input>
      `);

      input.value = "ab";
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.tooShort).to.equal(true);

      input.value = "abc";
      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.tooShort).to.equal(false);
    });

    it("should validate maxlength constraint", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" maxlength="3"></m-input>
      `);

      input.value = "abcd";
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.tooLong).to.equal(true);

      input.value = "abc";
      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.tooLong).to.equal(false);
    });

    it("should validate pattern constraint", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" pattern="[0-9]+"></m-input>
      `);

      input.value = "abc";
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.patternMismatch).to.equal(true);

      input.value = "123";
      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.patternMismatch).to.equal(false);
    });

    it("should validate email type", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" type="email"></m-input>
      `);

      input.value = "not-an-email";
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.typeMismatch).to.equal(true);

      input.value = "test@example.com";
      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.typeMismatch).to.equal(false);
    });

    it("should validate url type", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" type="url"></m-input>
      `);

      input.value = "not-a-url";
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.typeMismatch).to.equal(true);

      input.value = "https://example.com";
      expect(input.internals.validity.valid).to.equal(true);
      expect(input.internals.validity.typeMismatch).to.equal(false);
    });

    it("should show validation error message for required field", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" required></m-input>
      `);

      expect(input.internals.validationMessage.length).to.be.greaterThan(0);
      expect(input.internals.validationMessage.toLowerCase()).to.include(
        "required",
      );
    });

    it("focuses the first invalid field when multiple fields are invalid", async () => {
      const form = (await fixture(html`
        <form>
          <m-input id="field1" name="field1" required></m-input>
          <m-input id="field2" name="field2" minlength="5"></m-input>
          <m-input id="field3" name="field3" required></m-input>
          <button type="submit">Submit</button>
        </form>
      `)) as HTMLFormElement;

      const field1 = form.querySelector("#field1") as MInput;
      const field2 = form.querySelector("#field2") as MInput;
      const field3 = form.querySelector("#field3") as MInput;
      const button = form.querySelector("button") as HTMLButtonElement;

      // Set values to make field2 and field3 invalid, field1 valid
      field1.value = "valid";
      field2.value = "abc"; // Too short
      field3.value = ""; // Required but empty

      // Wait for validation to update
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Focus the button first (simulating user clicking submit)
      button.focus();
      expect(document.activeElement).to.equal(button);

      // Trigger form validation (this will fire invalid events)
      form.reportValidity();

      // Wait for focus to be applied
      await new Promise((resolve) => setTimeout(resolve, 10));

      // The first invalid field (field2) should be focused
      expect(document.activeElement).to.equal(field2);
    });

    it("should focus first field when all fields are invalid", async () => {
      const form = (await fixture(html`
        <form>
          <m-input id="field1" name="field1" required></m-input>
          <m-input id="field2" name="field2" required></m-input>
          <m-input id="field3" name="field3" required></m-input>
          <button type="submit">Submit</button>
        </form>
      `)) as HTMLFormElement;

      const field1 = form.querySelector("#field1") as MInput;
      const button = form.querySelector("button") as HTMLButtonElement;

      // All fields are empty (invalid)
      button.focus();
      expect(document.activeElement).to.equal(button);

      // Trigger form validation (this will fire invalid events)
      form.reportValidity();

      // Wait for focus to be applied
      await new Promise((resolve) => setTimeout(resolve, 10));

      // The first field should be focused
      expect(document.activeElement).to.equal(field1);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("readonly attribute", () => {
    it("should set readonly attribute on inner input", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" readonly value="initial"></m-input>
      `);

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Readonly property should be set
      expect(input.readonly).to.equal(true);

      // Inner input should have readonly attribute
      const innerInput = input.shadowRoot!.querySelector("input");
      expect(innerInput?.hasAttribute("readonly")).to.equal(true);
    });

    it("should allow programmatic updates when readonly", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" readonly value="initial"></m-input>
      `);

      // Value should be accessible
      expect(input.value).to.equal("initial");

      // Programmatic updates should still work
      input.value = "updated";
      expect(input.value).to.equal("updated");
    });

    it("should submit readonly field value with form", async () => {
      const form = await fixture<HTMLFormElement>(html`
        <form>
          <m-input name="readonly-field" readonly value="test"></m-input>
        </form>
      `);

      const formData = new FormData(form);
      expect(formData.get("readonly-field")).to.equal("test");
    });

    it("should validate readonly fields", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" readonly required></m-input>
      `);

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Readonly fields should still be validated
      expect(input.internals.validity.valid).to.equal(false);
      expect(input.internals.validity.valueMissing).to.equal(true);
    });

    it("should pass validation when readonly field has value", async () => {
      const input = await fixture<MInput>(html`
        <m-input name="test-input" readonly required value="test"></m-input>
      `);

      await new Promise((resolve) => setTimeout(resolve, 0));

      // Should be valid
      expect(input.internals.validity.valid).to.equal(true);
    });
  });
});
