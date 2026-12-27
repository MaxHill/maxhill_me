import { expect, fixture, html } from "@open-wc/testing";
import { resetMouse, sendKeys, sendMouse } from "@web/test-runner-commands";
import "./index";
import { MSearchList } from "../m-search-list";

MSearchList.define();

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
