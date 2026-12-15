import { newDatabase, type RawRow } from "@maxhill/syncdb";
import type { Club, ClubTypes } from "./features/bag/club-service";
import type { ShotType } from "./features/bag/shot-type-service";
import type { LagPuttingGame } from "./features/pratice-games/lag-putting/lag-putting-service";
import type { Round, RoundHole } from "./features/rounds/round-service";

export const DB_NAME = "golf";

/**
 * The golf tables, without sync. Rows merge field by field, so a row deleted
 * on one device and edited on another comes back with only the edited
 * fields. The decoders hide a row that lacks a field the app cannot work
 * without, and fill in the rest.
 */
export function golfSchema() {
  return newDatabase(DB_NAME)
    .addTable("shot_types", {}, { decode: decodeShotType })
    .addTable("clubs", {}, { decode: decodeClub })
    .addTable("shot_log", {})
    .addTable("lag_putting_games", { byCreatedAt: ["createdAt"] }, { decode: decodeGame })
    .addTable("user_settings", {})
    .addTable("golf_rounds", { byStartedAt: ["startedAt"] }, { decode: decodeRound })
    .addTable(
      "golf_round_holes",
      { byRoundId: ["roundId"], byRoundAndHole: ["roundId", "holeNumber"] },
      { decode: decodeHole },
    )
    .addRelation({
      child: "golf_round_holes",
      field: "roundId",
      as: "round",
      parent: "golf_rounds",
      inverse: "holes",
    });
}

function decodeShotType(row: RawRow): (ShotType & { _key: string }) | undefined {
  const { _key, name, description, archived } = row;
  if (typeof name !== "string") {
    return undefined;
  }
  return {
    _key,
    name,
    description: typeof description === "string" ? description : "",
    ...(typeof archived === "boolean" && { archived }),
  };
}

function decodeClub(row: RawRow): (Club & { _key: string }) | undefined {
  const { _key, name, clubType, shotTypes, brand, model, loft, lie } = row;
  if (typeof name !== "string" || typeof clubType !== "string") {
    return undefined;
  }
  return {
    _key,
    name,
    clubType: clubType as ClubTypes,
    shotTypes: Array.isArray(shotTypes) ? (shotTypes as ShotType[]) : [],
    ...(typeof brand === "string" && { brand }),
    ...(typeof model === "string" && { model }),
    ...(typeof loft === "string" && { loft }),
    ...(typeof lie === "string" && { lie }),
  };
}

function decodeGame(row: RawRow): LagPuttingGame | undefined {
  const { _key, courseName, practiceAreaName, putts, createdAt } = row;
  if (typeof courseName !== "string" || !Array.isArray(putts)) {
    return undefined;
  }
  return {
    _key,
    courseName,
    practiceAreaName: typeof practiceAreaName === "string" ? practiceAreaName : "",
    putts: putts as LagPuttingGame["putts"],
    ...(typeof createdAt === "string" && { createdAt }),
  };
}

function decodeRound(row: RawRow): Round | undefined {
  const { _key, courseName, startedAt } = row;
  if (typeof courseName !== "string" || typeof startedAt !== "string") {
    return undefined;
  }
  return { _key, courseName, startedAt };
}

function decodeHole(row: RawRow): RoundHole | undefined {
  const { _key, roundId, holeNumber, par, score, threePutt, bogeyInside150, twoChips } = row;
  if (typeof roundId !== "string" || typeof holeNumber !== "number" || typeof par !== "number") {
    return undefined;
  }
  return {
    _key,
    roundId,
    holeNumber,
    par,
    ...((typeof score === "number" || score === null) && { score }),
    ...(typeof threePutt === "boolean" && { threePutt }),
    ...(typeof bogeyInside150 === "boolean" && { bogeyInside150 }),
    ...(typeof twoChips === "boolean" && { twoChips }),
  };
}
