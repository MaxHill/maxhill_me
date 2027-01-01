import { expect, fixture, html } from "@open-wc/testing";
import { resetMouse, sendKeys, sendMouse } from "@web/test-runner-commands";
import { MReorderList } from "./index";
import { MSearchList } from "../m-search-list";

MSearchList.define();

describe("m-reorder-list motion", () => {
  for (const style of ["crt", "blink"]) {
    it(`animates explicit ${style} changes, including Undo during exit`, async () => {
      const root = await fixture<HTMLElement>(html`<div>
        <m-reorder-list motion=${style}><ul><li data-key="kept">Keep</li></ul></m-reorder-list>
      </div>`);
      const list = root.querySelector("ul")!;
      const row = document.createElement("li");
      row.dataset["key"] = "new";
      row.innerHTML = '<button id="original">New item</button>';
      MReorderList.transition(root, () => list.append(row), ["new"]);
      expect(root.getAnimations({ subtree: true }).length).to.be.greaterThan(0);
      // A new action cancels old visuals before it measures the list again.
      MReorderList.transition(root, () => row.remove(), ["new"]);
      const departure = document.querySelector<HTMLElement>("[data-list-exit]")!;
      expect(departure.inert).to.equal(true);
      expect(departure.getAttribute("aria-hidden")).to.equal("true");
      expect(departure.querySelector("#original")).to.equal(null);
      expect(list.querySelector('[data-key="new"]')).to.equal(null);
      MReorderList.transition(root, () => list.append(row), ["new"]);
      expect(document.querySelector("[data-list-exit]")).to.equal(null);
      await Promise.all(root.getAnimations({ subtree: true })
        .map((animation) => animation.finished));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(row.textContent).to.equal("New item");
      expect(getComputedStyle(row).opacity).to.equal("1");
      expect(root.getAnimations({ subtree: true })).to.have.length(0);
      MReorderList.transition(root, () => row.remove(), []);
      expect(document.querySelector("[data-list-exit]")).to.equal(null);
    });
  }
});

describe("m-reorder-list", () => {
  it("counts visible rows and cancels a drag if search changes", async () => {
    const search = await fixture<MSearchList>(html`
      <m-search-list target="ul">
        <input slot="controller" type="search">
        <m-reorder-list><ul>
          <li data-keywords="keep">Apple <button class="drag-handle">Move Apple</button></li>
          <li>Banana <button class="drag-handle">Move Banana</button></li>
          <li data-keywords="keep">Cherry <button class="drag-handle">Move Cherry</button></li>
        </ul></m-reorder-list>
        <style>li[data-match="false"] { display: none; }</style>
      </m-search-list>
    `);
    const buttons = search.querySelectorAll<HTMLButtonElement>("button");
    const moves: number[] = [];
    buttons[0]!.addEventListener("reorder", (event) => {
      moves.push((event as CustomEvent).detail.offset);
    });
    search.filter("keep");
    buttons[0]!.focus();
    await sendKeys({ press: "ArrowDown" });
    expect(moves).to.deep.equal([1]);

    const from = buttons[0]!.getBoundingClientRect();
    const to = buttons[2]!.getBoundingClientRect();
    try {
      await sendMouse({ type: "move", position: [from.x + 5, from.y + 5] });
      await sendMouse({ type: "down" });
      await sendMouse({ type: "move", position: [to.x + 5, to.y + 10] });
      await sendMouse({ type: "up" });
      expect(moves).to.deep.equal([1, 1]);

      await sendMouse({ type: "move", position: [from.x + 5, from.y + 5] });
      await sendMouse({ type: "down" });
      await sendMouse({ type: "move", position: [to.x + 5, to.y + 10] });
      search.filter("");
      await sendMouse({ type: "up" });
      expect(moves).to.deep.equal([1, 1]);
    } finally {
      await resetMouse();
    }
  });
});
