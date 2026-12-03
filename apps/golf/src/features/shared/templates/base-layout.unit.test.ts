import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { html, render } from "lit-html";

class FakeCSSStyleSheet {
  replaceSync() {}
}

beforeAll(() => {
  Object.assign(globalThis, { CSSStyleSheet: FakeCSSStyleSheet });
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("baseLayout", () => {
  it("renders content without a secondary navigation row", async () => {
    const { baseLayout } = await import("./base-layout");
    const container = document.createElement("div");

    render(baseLayout({ content: html`<p>Page content</p>` }), container);

    expect(container.querySelector(".base-layout-submenu")).toBeNull();
    expect(container.querySelector(".base-layout-content")?.textContent).toBe(
      "Page content",
    );
  });

  it("renders page-owned secondary navigation before the content", async () => {
    const { baseLayout } = await import("./base-layout");
    const container = document.createElement("div");

    render(
      baseLayout({
        submenu: html`<a href="/bag">Back to Bag</a>`,
        content: html`<p>Club editor</p>`,
      }),
      container,
    );

    const submenu = container.querySelector(".base-layout-submenu");
    expect(submenu?.getAttribute("aria-label")).toBe("Page navigation");
    expect(submenu?.querySelector("a")?.getAttribute("href")).toBe("/bag");
    expect(container.textContent).toContain("Back to Bag");
    expect(container.textContent).toContain("Club editor");
    expect(
      submenu!.compareDocumentPosition(
        container.querySelector(".base-layout-content")!,
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
