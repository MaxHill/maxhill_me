import { expect, fixture, html } from "@open-wc/testing";
import MButton from "./index";
import sharedStyles from "@maxhill/css?inline";

MButton.define();

// Suite registration groups independent behavior tests.
// oxlint-disable-next-line max-lines-per-function
describe("m-button", () => {
  it("can be created imperatively before attributes are applied", () => {
    const button = document.createElement("m-button");
    button.setAttribute("type", "button");
    button.setAttribute("data-variant", "secondary");
    document.body.append(button);
    expect(button.dataset.variant).to.equal("secondary");
    button.remove();
  });

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(sharedStyles);
  before(() => { document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; });
  after(() => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
  });

  it("is accessible and preserves consumer classes", async () => {
    const el = await fixture(html`<m-button class="save-action">Save</m-button>`);
    expect(el.classList.contains("save-action")).to.equal(true);
    expect(el.classList.contains("button")).to.equal(true);
    await expect(el).to.be.accessible();
  });

  for (const theme of ["light", "dark"]) {
    for (const style of ["primary", "neutral", "constructive", "destructive"]) {
      for (const variant of ["primary", "secondary"]) {
        for (const size of ["default", "compact", "large"]) {
          it(`matches .button in ${theme}/${style}/${variant}/${size}`, async () => {
            const root = await fixture(html`
              <div data-theme=${theme}>
                <button class="button" data-style=${style} data-variant=${variant}
                  data-size=${size}>Save</button>
                <m-button data-style=${style} data-variant=${variant}
                  data-size=${size}>Save</m-button>
              </div>
            `);
            const native = getComputedStyle(root.querySelector("button")!);
            const custom = getComputedStyle(root.querySelector("m-button")!);
            for (const property of [
              "background-color", "color", "border", "border-radius", "corner-shape",
              "padding", "font", "min-width", "height", "width", "box-shadow",
              "--_button-fill-hover", "--_button-fill-active",
              "--_button-stroke-hover", "--_button-stroke-active",
              "--_button-text-hover", "--_button-text-active",
            ]) {
              expect(custom.getPropertyValue(property), property)
                .to.equal(native.getPropertyValue(property));
            }
          });
        }
      }
    }
  }

  it("activates with Enter and Space without nesting a native button", async () => {
    const button = await fixture(html`<m-button type="button">Continue</m-button>`);
    let clicks = 0;
    button.addEventListener("click", () => clicks++);
    expect(button.shadowRoot!.querySelector("button")).to.equal(null);

    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(clicks).to.equal(1);
    button.dispatchEvent(new KeyboardEvent("keydown", {
      key: " ", bubbles: true, cancelable: true,
    }));
    expect(button.hasAttribute("data-pressed")).to.equal(true);
    button.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    expect(clicks).to.equal(2);
    expect(button.hasAttribute("data-pressed")).to.equal(false);
  });

  it("uses the shared active colors for keyboard presses", async () => {
    const button = await fixture<MButton>(html`<m-button type="button">Save</m-button>`);
    const normal = getComputedStyle(button).backgroundColor;
    button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", cancelable: true }));
    expect(getComputedStyle(button).backgroundColor).not.to.equal(normal);
    button.dispatchEvent(new KeyboardEvent("keyup", { key: " " }));
    expect(getComputedStyle(button).backgroundColor).to.equal(normal);
  });

  it("submits its name and value when used as a submitter", async () => {
    const form = await fixture<HTMLFormElement>(html`
      <form><m-button name="intent" value="save">Save</m-button></form>
    `);
    const button = form.querySelector("m-button")!;
    let submitted = false;
    let value = "";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitted = true;
      value = new FormData(form).get("intent") as string;
    });
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(submitted).to.equal(true);
    expect(value).to.equal("save");
    expect(new FormData(form).has("intent")).to.equal(false);
  });

  it("does not submit when its type is button or activation is canceled", async () => {
    const form = await fixture<HTMLFormElement>(html`
      <form>
        <m-button type="button">No submit</m-button>
        <m-button id="cancel">Cancel</m-button>
      </form>
    `);
    let submits = 0;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submits++;
    });
    const buttons = form.querySelectorAll("m-button");
    buttons[0].click();
    buttons[1].addEventListener("click", (event) => event.preventDefault());
    buttons[1].click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(submits).to.equal(0);
  });

  it("toggles the popover named by popovertarget", async () => {
    const fixtureRoot = await fixture<HTMLDivElement>(html`
      <div>
        <m-button type="button" popovertarget="button-popover">Open</m-button>
        <div id="button-popover" popover>Popover content</div>
      </div>
    `);
    const button = fixtureRoot.querySelector("m-button")!;
    const popover = fixtureRoot.querySelector<HTMLElement>("#button-popover")!;
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(popover.matches(":popover-open")).to.equal(true);
    expect(button.getAttribute("aria-expanded")).to.equal("true");
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(popover.matches(":popover-open")).to.equal(false);
  });

  it("honors disabled fieldsets and its own disabled state", async () => {
    const fieldset = await fixture<HTMLFieldSetElement>(html`
      <fieldset disabled><m-button>Disabled</m-button></fieldset>
    `);
    const button = fieldset.querySelector("m-button")!;
    expect(button.tabIndex).to.equal(-1);
    expect(button.getAttribute("aria-disabled")).to.equal("true");
    fieldset.disabled = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(button.tabIndex).to.equal(0);
    expect(button.getAttribute("aria-disabled")).to.equal("false");
    button.disabled = true;
    expect(button.tabIndex).to.equal(-1);
    expect(button.getAttribute("aria-disabled")).to.equal("true");
  });
});
