/**
 * Type utilities for database schema definitions.
 * 
 * These types enable type-safe table and index name validation
 * throughout the database API.
 */

/**
 * Represents a database schema structure.
 * Maps table names to their index definitions.
 * 
 * @example
 * ```typescript
 * type MySchema = {
 *   users: {
 *     byAge: string[];
 *     byName: string[];
 *   };
 *   posts: {
 *     byAuthor: string[];
 *   };
 * }
 * ```
 */
export type DatabaseSchema = Record<string, Record<string, string[]>>;

/**
 * Default empty schema for untyped databases.
 * Used as a fallback when no schema is specified.
 */
export type EmptySchema = {};

/**
 * Extracts the index definitions for a specific table from a schema.
 * 
 * @example
 * ```typescript
 * type MySchema = { users: { byAge: string[]; byName: string[] } };
 * type UserIndexes = ExtractTableIndexes<MySchema, 'users'>;
 * // Result: { byAge: string[]; byName: string[] }
 * ```
 */
export type ExtractTableIndexes<
    TSchema extends DatabaseSchema,
    TTable extends keyof TSchema,
> = TSchema[TTable];

/**
 * Helper type for merging schema definitions.
 * Used by the builder to accumulate table definitions.
 */
export type MergeSchema<
    TExisting extends DatabaseSchema,
    TTable extends string,
    TIndexes extends Record<string, string[]>,
> = TExisting & Record<TTable, TIndexes>;

/** A row as stored, before a table's decoder sees it. */
export type RawRow = { _key: string } & Record<string, unknown>;

/** An untyped row: what a table without a decoder returns. */
export type AnyRow = { _key: string } & Record<string, any>;

/**
 * Turns a stored row into the app's type. Return `undefined` to hide a row
 * that has no usable shape, such as one that only holds fields another
 * replica set after this one deleted it.
 */
export type Decoder<TRow extends AnyRow> = (row: RawRow) => TRow | undefined;

/** A relation as the reading table sees it: the related row type, and whether it is a list. */
export type RelationSchema = { row: AnyRow; many: boolean };

/** Row type and relations for each table, collected by the builder. */
export type ModelSchema = Record<
  string,
  { row: AnyRow; relations: Record<string, RelationSchema> }
>;

export type RowOf<TModels extends ModelSchema, TTable> = TTable extends keyof TModels
  ? TModels[TTable]["row"]
  : AnyRow;

export type RelationsOf<TModels extends ModelSchema, TTable> = TTable extends keyof TModels
  ? TModels[TTable]["relations"]
  : {};

/** A row with the relations named in `TInclude` embedded as fields. */
export type WithRelations<
  TRow extends AnyRow,
  TRelations extends Record<string, RelationSchema>,
  TInclude extends keyof TRelations,
> = TRow & {
  [K in TInclude]: TRelations[K]["many"] extends true
    ? TRelations[K]["row"][]
    : TRelations[K]["row"] | undefined;
};

/** Adds relation `TName` to table `TTable`'s models. */
export type AddRelation<
  TModels extends ModelSchema,
  TTable extends string,
  TName extends string,
  TRelation extends RelationSchema,
> = Omit<TModels, TTable> & {
  [K in TTable]: {
    row: RowOf<TModels, K>;
    relations: RelationsOf<TModels, K> & { [N in TName]: TRelation };
  };
};
