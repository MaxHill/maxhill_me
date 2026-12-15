import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { above, below, between, exact, queryToIDBRange } from "./indexes.ts";

//  ------------------------------------------------------------------------
//  Fast-Check Generators
//  ------------------------------------------------------------------------

const generateTableName = (): fc.Arbitrary<string> =>
  fc.constantFrom("users", "posts", "comments", "orders");

const generateNumberKey = (): fc.Arbitrary<number> => fc.integer({ min: -1000000, max: 1000000 });

const generateStringKey = (): fc.Arbitrary<string> => fc.string({ minLength: 0, maxLength: 100 });

const generateDateKey = (): fc.Arbitrary<Date> =>
  fc.date({ min: new Date(0), max: new Date(2100, 0, 1), noInvalidDate: true });

const generateIDBValidKey = (): fc.Arbitrary<IDBValidKey> =>
  fc.oneof(generateNumberKey(), generateStringKey(), generateDateKey());

const orderedPair = <T>(key: fc.Arbitrary<T>): fc.Arbitrary<[T, T]> =>
  fc.tuple(key, key).map(([a, b]) => (a <= b ? [a, b] : [b, a]));

//  ------------------------------------------------------------------------
//  Property Tests
//  ------------------------------------------------------------------------

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("queryToIDBRange", () => {
  it("exact query should create a range with only one value", () => {
    fc.assert(
      fc.property(generateTableName(), generateIDBValidKey(), (table, value) => {
        const range = queryToIDBRange(table, exact(value));

        expect(range.lower).toEqual([table, value]);
        expect(range.upper).toEqual([table, value]);
        expect(range.lowerOpen).toBe(false);
        expect(range.upperOpen).toBe(false);
      }),
    );
  });

  it("above query should have lower bound set to query value", () => {
    fc.assert(
      fc.property(
        generateTableName(),
        generateIDBValidKey(),
        fc.boolean(),
        (table, value, inclusive) => {
          const range = queryToIDBRange(table, above(value, { inclusive }));

          expect(range.lower).toEqual([table, value]);
          expect(range.lowerOpen).toBe(!inclusive);
          expect(range.upperOpen).toBe(false);
        },
      ),
    );
  });

  it("below query should have upper bound set to query value", () => {
    fc.assert(
      fc.property(
        generateTableName(),
        generateIDBValidKey(),
        fc.boolean(),
        (table, value, inclusive) => {
          // An exclusive range below the smallest key is empty, which IndexedDB rejects.
          fc.pre(inclusive || (value !== "" && value !== Number.MIN_SAFE_INTEGER));
          const range = queryToIDBRange(table, below(value, { inclusive }));

          expect(range.upper).toEqual([table, value]);
          expect(range.upperOpen).toBe(!inclusive);
          expect(range.lowerOpen).toBe(false);
        },
      ),
    );
  });

  it("between query should have both bounds set correctly", () => {
    fc.assert(
      fc.property(
        generateTableName(),
        fc.oneof(
          orderedPair<IDBValidKey>(generateNumberKey()),
          orderedPair<IDBValidKey>(generateStringKey()),
          orderedPair<IDBValidKey>(generateDateKey()),
        ),
        fc.boolean(),
        fc.boolean(),
        (table, [lower, upper], inclusiveLower, inclusiveUpper) => {
          const equal = lower instanceof Date && upper instanceof Date
            ? lower.getTime() === upper.getTime()
            : lower === upper;
          // An equal pair with an open end is an empty range, which IndexedDB rejects.
          fc.pre(!equal || (inclusiveLower && inclusiveUpper));
          const query = between(lower, upper, { inclusiveLower, inclusiveUpper });
          const range = queryToIDBRange(table, query);

          expect(range.lower).toEqual([table, lower]);
          expect(range.upper).toEqual([table, upper]);
          expect(range.lowerOpen).toBe(!inclusiveLower);
          expect(range.upperOpen).toBe(!inclusiveUpper);
        },
      ),
    );
  });

  it("should handle between with same lower and upper values", () => {
    const range = queryToIDBRange("users", between(100, 100));
    expect(range.lower).toEqual(["users", 100]);
    expect(range.upper).toEqual(["users", 100]);
    expect(range.lowerOpen).toBe(false);
    expect(range.upperOpen).toBe(false);
  });

  it("rejects empty ranges and unsupported range values with a clear error", () => {
    expect(() => queryToIDBRange("users", below("", { inclusive: false }))).toThrow(
      "lower and upper bounds are equal",
    );
    expect(() =>
      queryToIDBRange("users", between(5, 5, { inclusiveLower: true, inclusiveUpper: false })),
    ).toThrow("lower and upper bounds are equal");
    expect(() => queryToIDBRange("users", below(Infinity))).toThrow("finite numbers");
    expect(() => queryToIDBRange("users", above(new Date(Number.NaN)))).toThrow("NaN timestamp");
    expect(() => queryToIDBRange("users", between([1], [2]))).toThrow("Array values");
  });
});
