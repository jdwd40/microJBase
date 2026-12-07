// Shared naming rules for exposed tables. One copy, used by the
// MICROJBASE_TABLES parser, the import pre-validation, the exposure commands
// and the DDL compiler, so the TypeScript checks cannot drift from each other
// or from the SQL in migration 0006 (import_exposure_registry).

/** Public table alias: lowercase, starts with a letter, at most 63 chars. */
export const ALIAS_PATTERN = /^[a-z][a-z0-9_]{0,62}$/

/**
 * Schema/table names accepted by the one-time MICROJBASE_TABLES import.
 * Lowercase only, exactly like import_exposure_registry's
 * `'^[a-z_][a-z0-9_]*$'`; a mixed-case name would pass a case-insensitive
 * TypeScript check and then fail inside the database at first startup.
 */
export const IMPORT_IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/

/** Schemas that are never exposed or managed (plus any `pg_*` schema). */
export const RESERVED_SCHEMA_NAMES: ReadonlySet<string> = new Set([
  "microjbase",
  "pg_catalog",
  "information_schema",
])

/** Case-insensitive, like the SQL import's `lower(schema)` check. */
export function isReservedSchema(name: string): boolean {
  const normalized = name.toLowerCase()
  return RESERVED_SCHEMA_NAMES.has(normalized) || normalized.startsWith("pg_")
}
