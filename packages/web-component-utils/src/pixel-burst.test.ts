import { expect } from "@open-wc/testing";
import { pixelBurst } from "./pixel-burst";

describe("pixelBurst", () => {
  it("anchors a reward to a saved rectangle and removes every spark", async () => {
    pixelBurst(new DOMRect(40, 80, 24, 32));
    const sparks = [...document.querySelectorAll<HTMLElement>("[data-pixel-burst]")];
    try {
      expect(sparks).to.have.length(12);
      for (const spark of sparks) {
        expect(spark.style.left).to.equal("52px");
        expect(spark.style.top).to.equal("96px");
        expect(spark.getAttribute("aria-hidden")).to.equal("true");
      }
      await Promise.all(sparks.flatMap((spark) => spark.getAnimations())
        .map((animation) => animation.finished));
      expect(document.querySelector("[data-pixel-burst]")).to.equal(null);
    } finally {
      for (const spark of sparks) {
        spark.getAnimations().forEach((animation) => animation.cancel());
        spark.remove();
      }
    }
  });
});
