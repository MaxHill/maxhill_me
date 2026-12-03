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

describe("applicationPage", () => {
  it("renders one semantic page heading before its page content", async () => {
    const { applicationPage } = await import("./application-page");
    const container = document.createElement("div");

    render(
      applicationPage({
        title: "Bag",
        content: html`<p>Club and shot type lists</p>`,
      }),
      container,
    );

    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Bag");
    expect(container.querySelector(".application-page-content")?.textContent).toBe(
      "Club and shot type lists",
    );
    expect(
      container.querySelector("header")!.compareDocumentPosition(
        container.querySelector(".application-page-content")!,
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
