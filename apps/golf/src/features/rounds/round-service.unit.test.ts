import { golfSchema } from "../../schema";
import {
  newHole,
  type RoundHole,
  RoundService,
  summarizeRound,
  tigerFiveMistakes,
} from "./round-service";

function hole(par: number, score: number | null, flags: Partial<RoundHole> = {}): RoundHole {
  return { _key: "k", roundId: "r", holeNumber: 1, par, score, ...flags };
}

describe("tigerFiveMistakes", () => {
  it("counts a double on a par 5 as both a double and a par 5 bogey", () => {
    expect(tigerFiveMistakes(hole(5, 7))).toEqual(["double", "par5Bogey"]);
    expect(tigerFiveMistakes(hole(5, 6))).toEqual(["par5Bogey"]);
    expect(tigerFiveMistakes(hole(4, 5))).toEqual([]);
    expect(tigerFiveMistakes(hole(4, 6))).toEqual(["double"]);
  });

  it("drops a bogey inside 150 once the score is par or better", () => {
    expect(tigerFiveMistakes(hole(4, 5, { bogeyInside150: true }))).toEqual(["bogeyInside150"]);
    expect(tigerFiveMistakes(hole(4, 4, { bogeyInside150: true }))).toEqual([]);
    expect(tigerFiveMistakes(hole(4, null, { bogeyInside150: true }))).toEqual(["bogeyInside150"]);
  });
});

describe("summarizeRound", () => {
  it("scores only holes with a score and totals every mistake", () => {
    const summary = summarizeRound([
      hole(4, 3),
      hole(5, 7, { threePutt: true }),
      hole(3, null, { twoChips: true }),
    ]);
    expect(summary).toMatchObject({ holesPlayed: 2, strokes: 10, toPar: 1, tigerFive: 4 });
    expect(summary.byCategory).toEqual({
      double: 1,
      par5Bogey: 1,
      threePutt: 1,
      bogeyInside150: 0,
      twoChips: 1,
    });
  });
});

describe("RoundService", () => {
  async function openService() {
    const db = await golfSchema()
      .withLocalDatabaseName(`rounds-${crypto.randomUUID()}`)
      .build()
      .open();
    return new RoundService(db);
  }

  it("keeps holes of each round separate and ordered by hole number", async () => {
    const service = await openService();
    const round = await service.createRound("Home");
    const other = await service.createRound("Away");
    for (const n of [3, 10, 2]) {
      await service.addHole(newHole(round._key, n, 3));
    }

    const holes = await service.listHoles(round._key);
    expect(holes.map((h) => h.holeNumber)).toEqual([1, 2, 3, 10]);
    expect((await service.listHoles(other._key)).map((h) => h.holeNumber)).toEqual([1]);
    expect((await service.getRound(round._key))?.holes.map((h) => h.holeNumber)).toEqual([
      1, 2, 3, 10,
    ]);
    const listed = await service.listRoundsNewestFirst();
    const holesByCourse = Object.fromEntries(
      listed.map((r) => [r.courseName, r.holes.map((h) => h.holeNumber)]),
    );
    expect(holesByCourse).toEqual({ Away: [1], Home: [1, 2, 3, 10] });
  });

  it("edits one input without touching the others", async () => {
    const service = await openService();
    const round = await service.createRound("");
    const [first] = await service.listHoles(round._key);

    await service.setHoleInput(first, "score", 6);
    await service.setHoleInput(first, "threePutt", true);
    await service.setHoleInput(first, "par", 5);

    const [updated] = await service.listHoles(round._key);
    expect(updated).toMatchObject({ par: 5, score: 6, threePutt: true });
  });

  it("deletes a round with its holes", async () => {
    const service = await openService();
    const round = await service.createRound("");
    await service.addHole(newHole(round._key, 2));

    await service.deleteRound(round._key);

    expect(await service.getRound(round._key)).toBeNull();
    expect(await service.listHoles(round._key)).toEqual([]);
  });
});
