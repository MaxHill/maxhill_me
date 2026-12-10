import { expect, fixture, html } from "@open-wc/testing";
import { installCrt } from "./crt";

const overlay = () => document.querySelector("[data-crt-overlay]");

describe("installCrt", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => localStorage.removeItem("crt-strength"));
  afterEach(() => {
    stop?.();
    stop = undefined;
    localStorage.removeItem("crt-strength");
  });

  it("renders nothing at the default strength of 0", async () => {
    const slider = await fixture<HTMLInputElement>(
      html`<input class="crt-slider" type="range" min="0" max="1" step="0.1" value="0.5" />`,
    );
    stop = installCrt();

    expect(overlay()).to.equal(null);
    expect(slider.value).to.equal("0");
  });

  it("applies, persists, and mirrors a slider change", async () => {
    const container = await fixture(html`<div>
      <input class="crt-slider" type="range" min="0" max="1" step="0.1" />
      <input class="crt-slider" type="range" min="0" max="1" step="0.1" />
    </div>`);
    stop = installCrt();
    const [first, second] = container.querySelectorAll("input");

    first.value = "0.6";
    first.dispatchEvent(new Event("input", { bubbles: true }));

    expect(overlay()?.parentElement).to.equal(document.documentElement);
    expect(localStorage.getItem("crt-strength")).to.equal("0.6");
    expect(second.value).to.equal("0.6");

    first.value = "0";
    first.dispatchEvent(new Event("input", { bubbles: true }));
    expect(overlay()).to.equal(null);
  });

  it("restores the stored strength and syncs sliders added later", async () => {
    localStorage.setItem("crt-strength", "0.3");
    stop = installCrt();
    expect(overlay()).to.not.equal(null);

    const slider = await fixture<HTMLInputElement>(
      html`<input class="crt-slider" type="range" min="0" max="1" step="0.1" />`,
    );
    document.dispatchEvent(new Event("astro:page-load"));
    expect(slider.value).to.equal("0.3");
  });
});
