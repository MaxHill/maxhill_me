import { expect } from "@open-wc/testing";
import { fuzzySearch } from "./search";

describe("fuzzySearch", () => {
  it("returns false when the query does not match", () => {
    expect(fuzzySearch("xyz", "Go to rounds")).to.equal(false);
    expect(fuzzySearch("", "Go to rounds")).to.equal(false);
  });

  it("returns the matched positions for highlighting", () => {
    const match = fuzzySearch("round", "Go to rounds");
    expect(match && match.indices).to.deep.equal([6, 7, 8, 9, 10]);
  });

  it("prefers a whole word at a word start over the same letters inside a word", () => {
    // "the" appears inside "Other" before it starts "theme".
    const match = fuzzySearch("the", "Other theme");
    expect(match && match.indices).to.deep.equal([6, 7, 8]);
  });

  it("ranks a whole-word match above scattered letters", () => {
    const whole = fuzzySearch("bag", "Go to bag");
    const scattered = fuzzySearch("bag", "Big rag");
    expect(whole && scattered && whole.score > scattered.score).to.equal(true);
  });

  it("matches query words in any order", () => {
    const match = fuzzySearch("theme dark", "Dark theme");
    expect(match && match.indices).to.deep.equal([0, 1, 2, 3, 5, 6, 7, 8, 9]);
  });

  it("ignores case and accents without shifting positions", () => {
    const match = fuzzySearch("cafe", "Le Café");
    expect(match && match.indices).to.deep.equal([3, 4, 5, 6]);
  });

  it("still tolerates swapped letters", () => {
    expect(fuzzySearch("ruond", "round")).to.not.equal(false);
  });
});
