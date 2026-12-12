import { describe, expect, it } from "vitest";
import { addDays, weekStart, weekStreak } from "./week";

describe("weekStart", () => {
  it("treats Sunday as the last day of the week", () => {
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-12-14")).toBe("2026-12-14");
  });

  it("crosses year and daylight saving boundaries", () => {
    expect(weekStart("2027-01-01")).toBe("2026-12-28");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
  });
});

describe("weekStreak", () => {
  // Wednesday 2026-12-16; its week starts Monday 2026-12-14.
  const current = "2026-12-16";

  it("keeps the streak while the current week is still under target", () => {
    const dates = ["2026-12-07", "2026-12-09", "2026-11-30", "2026-12-02", "2026-12-14"];
    expect(weekStreak(dates, 2, current)).toBe(2);
  });

  it("counts the current week once it reaches the target", () => {
    const dates = ["2026-12-07", "2026-12-14", "2026-12-15"];
    expect(weekStreak(dates, 1, current)).toBe(2);
  });

  it("stops at the first earlier week under target", () => {
    // Week of 11-30 has one check-in against a target of two, so 11-23 is not reached.
    const dates = ["2026-12-07", "2026-12-08", "2026-11-30", "2026-11-23", "2026-11-24"];
    expect(weekStreak(dates, 2, current)).toBe(1);
  });

  it("counts every registration on the same day toward the target", () => {
    // Three registrations on one Tuesday meet a target of three; two would not.
    expect(weekStreak(["2026-12-08", "2026-12-08", "2026-12-08"], 3, current)).toBe(1);
    expect(weekStreak(["2026-12-08", "2026-12-08"], 3, current)).toBe(0);
  });

  it("does not let extra check-ins in one week cover another", () => {
    const dates = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
    expect(weekStreak(dates, 2, "2026-12-23")).toBe(0);
  });
});
