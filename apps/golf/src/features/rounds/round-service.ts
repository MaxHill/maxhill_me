import { desc, exact, type SubscriptionCallbackHandler } from "@maxhill/syncdb";
import type { DBInterface } from "../../db";

export interface Round {
  _key: string;
  courseName: string;
  startedAt: string;
}

/**
 * One played hole. SyncDB resolves conflicts per top-level field, so every
 * value the player edits is its own field. Two devices that edit different
 * parts of the same hole keep both edits.
 */
export interface RoundHole {
  _key: string;
  roundId: string;
  holeNumber: number;
  par: number;
  score?: number | null;
  threePutt?: boolean;
  bogeyInside150?: boolean;
  twoChips?: boolean;
}

export type HoleInput = "par" | "score" | "threePutt" | "bogeyInside150" | "twoChips";

export type TigerFiveCategory =
  | "double"
  | "par5Bogey"
  | "threePutt"
  | "bogeyInside150"
  | "twoChips";

/** Scott Fawcett's Tiger Five, in the order DECADE lists them. */
export const TIGER_FIVE: ReadonlyArray<{ category: TigerFiveCategory; label: string }> = [
  { category: "double", label: "Double bogey" },
  { category: "par5Bogey", label: "Bogey on par 5" },
  { category: "threePutt", label: "Three-putt" },
  { category: "bogeyInside150", label: "Bogey inside 150" },
  { category: "twoChips", label: "Two chips" },
];

const DEFAULT_PAR = 4;

function hasScore(hole: RoundHole): hole is RoundHole & { score: number } {
  return typeof hole.score === "number";
}

/**
 * The Tiger Five mistakes on one hole. Doubles and par 5 bogeys follow from
 * par and score. A bogey inside 150 counts only while the score is over par,
 * so lowering the score later clears it.
 */
export function tigerFiveMistakes(hole: RoundHole): TigerFiveCategory[] {
  const mistakes: TigerFiveCategory[] = [];
  const overPar = hasScore(hole) ? hole.score - hole.par : null;
  if (overPar !== null && overPar >= 2) {
    mistakes.push("double");
  }
  if (overPar !== null && overPar >= 1 && hole.par === 5) {
    mistakes.push("par5Bogey");
  }
  if (hole.threePutt) {
    mistakes.push("threePutt");
  }
  if (hole.bogeyInside150 && (overPar === null || overPar >= 1)) {
    mistakes.push("bogeyInside150");
  }
  if (hole.twoChips) {
    mistakes.push("twoChips");
  }
  return mistakes;
}

export interface RoundSummary {
  holesPlayed: number;
  strokes: number;
  /** Strokes minus par over the holes that have a score. */
  toPar: number;
  tigerFive: number;
  byCategory: Record<TigerFiveCategory, number>;
}

export function summarizeRound(holes: RoundHole[]): RoundSummary {
  const byCategory: Record<TigerFiveCategory, number> = {
    double: 0,
    par5Bogey: 0,
    threePutt: 0,
    bogeyInside150: 0,
    twoChips: 0,
  };
  let strokes = 0;
  let toPar = 0;
  let holesPlayed = 0;
  let tigerFive = 0;
  for (const hole of holes) {
    if (hasScore(hole)) {
      holesPlayed += 1;
      strokes += hole.score;
      toPar += hole.score - hole.par;
    }
    for (const category of tigerFiveMistakes(hole)) {
      byCategory[category] += 1;
      tigerFive += 1;
    }
  }
  return { holesPlayed, strokes, toPar, tigerFive, byCategory };
}

/**
 * Hole rows use a key derived from the round and hole number. Two devices that
 * add the same hole write to the same row and merge, instead of creating
 * duplicate holes.
 */
export function newHole(roundId: string, holeNumber: number, par = DEFAULT_PAR): RoundHole {
  return { _key: `${roundId}:${holeNumber}`, roundId, holeNumber, par };
}

export class RoundService {
  private rounds;
  private holes;

  constructor(db: DBInterface) {
    this.rounds = db.table("golf_rounds");
    this.holes = db.table("golf_round_holes");
  }

  subscribe(handler: SubscriptionCallbackHandler): () => void {
    const stopRounds = this.rounds.subscribe(handler);
    const stopHoles = this.holes.subscribe(handler);
    return () => {
      stopRounds();
      stopHoles();
    };
  }

  /** Start a round with hole 1 ready to score. */
  async createRound(courseName: string): Promise<Round> {
    const round: Round = {
      _key: crypto.randomUUID(),
      courseName,
      startedAt: new Date().toISOString(),
    };
    await this.rounds.setRow(round._key, round);
    await this.addHole(newHole(round._key, 1));
    return round;
  }

  async getRound(roundId: string): Promise<Round | null> {
    return ((await this.rounds.get(roundId)) as Round | undefined) ?? null;
  }

  async listRoundsNewestFirst(): Promise<Round[]> {
    const rounds: Round[] = [];
    for await (const row of this.rounds.index("byStartedAt").query(desc)) {
      rounds.push(row as Round);
    }
    return rounds;
  }

  async setCourseName(roundId: string, courseName: string): Promise<void> {
    await this.rounds.setField(roundId, "courseName", courseName);
  }

  async deleteRound(roundId: string): Promise<void> {
    for (const hole of await this.listHoles(roundId)) {
      await this.holes.deleteRow(hole._key);
    }
    await this.rounds.deleteRow(roundId);
  }

  async listHoles(roundId: string): Promise<RoundHole[]> {
    const holes: RoundHole[] = [];
    for await (const row of this.holes.index("byRoundId").query(exact(roundId))) {
      holes.push(row as RoundHole);
    }
    return holes.sort((a, b) => a.holeNumber - b.holeNumber);
  }

  async addHole(hole: RoundHole): Promise<void> {
    await this.holes.setRow(hole._key, hole);
  }

  /** Write one field so a concurrent edit to another field of the hole survives. */
  async setHoleInput(
    hole: RoundHole,
    input: HoleInput,
    value: number | boolean | null,
  ): Promise<void> {
    await this.holes.setField(hole._key, input, value);
  }

  async removeHole(hole: RoundHole): Promise<void> {
    await this.holes.deleteRow(hole._key);
  }
}
