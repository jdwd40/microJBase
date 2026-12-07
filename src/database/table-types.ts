// Shared PostgreSQL type/conversion metadata for the table registry and data repository.
//
// This is a private database-adapter implementation detail; it does not appear
// in the frozen public contracts.

import { AppError } from "../core/index.js"

export type JsonPrimitive = string | number | boolean | null
export type JsonObject = { [key: string]: JsonValue }
export type JsonArray = JsonValue[]
export type JsonValue = JsonPrimitive | JsonObject | JsonArray

export type TypeConverter = (value: unknown) => JsonValue

function asString(value: unknown): string {
  if (value === null) return ""
  if (typeof value === "string") return value
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function asBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value
  if (value === null) return false
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") return value.toLowerCase() === "true"
  return Boolean(value)
}

function asNumber(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new AppError(
        "CONFLICT",
        "Database value cannot be represented as a finite number",
        409,
      )
    }
    return value
  }
  if (value === null) return 0
  if (typeof value === "string") {
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) {
      throw new AppError(
        "CONFLICT",
        "Database value cannot be represented as a finite number",
        409,
      )
    }
    return parsed
  }
  throw new AppError(
    "CONFLICT",
    "Database value cannot be represented as a finite number",
    409,
  )
}

function asIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "string") return value
  if (value === null) return ""
  return String(value)
}

const PG_TIMESTAMP_TEXT = /^(\d{4,}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

/**
 * `date` and `timestamp without time zone` have no zone. The runtime pool
 * returns them as PostgreSQL text, so they are rendered as zone-less ISO 8601
 * (`2026-07-01`, `2026-07-01T12:00:00`) instead of being pushed through a
 * JavaScript Date, which would shift them by the server's UTC offset. A Date
 * can still arrive from a connection without those parsers; its UTC fields
 * are used so the result does not depend on the process zone either.
 */
function asDateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return asString(value)
}

function asLocalTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, -1)
  if (typeof value === "string") {
    const match = PG_TIMESTAMP_TEXT.exec(value)
    return match === null ? value : `${match[1]}T${match[2]}`
  }
  return asString(value)
}

function asJson(value: unknown): JsonValue {
  if (value === null) return null
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value as JsonValue
  }
  if (typeof value === "object") {
    if (Buffer.isBuffer(value) || value instanceof Date) {
      throw new AppError(
        "CONFLICT",
        "Database value cannot be represented as JSON",
        409,
      )
    }
    if (Array.isArray(value)) {
      return value.map((item) => asJson(item))
    }
    const result: JsonObject = {}
    for (const [key, val] of Object.entries(value)) {
      result[key] = asJson(val)
    }
    return result
  }
  throw new AppError(
    "CONFLICT",
    "Database value cannot be represented as JSON",
    409,
  )
}

export const SUPPORTED_TYPES = new Map<string, TypeConverter>([
  ["uuid", asString],
  ["text", asString],
  ["varchar", asString],
  ["character varying", asString],
  ["char", asString],
  ["character", asString],
  ["boolean", asBoolean],
  ["bool", asBoolean],
  ["smallint", asNumber],
  ["integer", asNumber],
  ["int", asNumber],
  ["int4", asNumber],
  ["real", asNumber],
  ["float4", asNumber],
  ["double precision", asNumber],
  ["float8", asNumber],
  ["bigint", asString],
  ["int8", asString],
  ["numeric", asString],
  ["decimal", asString],
  ["date", asDateOnly],
  ["timestamp without time zone", asLocalTimestamp],
  ["timestamp", asLocalTimestamp],
  ["timestamp with time zone", asIsoString],
  ["timestamptz", asIsoString],
  ["json", asJson],
  ["jsonb", asJson],
])

export interface ColumnMetadata {
  name: string
  dataType: string
  isNullable: boolean
  isGenerated: boolean
  isIdentity: boolean
  hasDefault: boolean
  hasSelect: boolean
  hasInsert: boolean
  hasUpdate: boolean
}

export interface VerifiedTableMetadata {
  columnTypes: { readonly [column: string]: string }
}

// Private adapter metadata registry. ExposedTable objects returned by
// buildTableRegistry are keyed here so CRUD methods can resolve PostgreSQL
// type information without re-querying the catalogue and without exposing
// adapter-specific fields in the frozen public contract.
const privateMetadata = new WeakMap<object, VerifiedTableMetadata>()

export function attachPrivateMetadata(
  table: object,
  metadata: VerifiedTableMetadata,
): void {
  privateMetadata.set(
    table,
    Object.freeze({ columnTypes: Object.freeze({ ...metadata.columnTypes }) }),
  )
}

export function getPrivateMetadata(
  table: object,
): VerifiedTableMetadata | undefined {
  return privateMetadata.get(table)
}

export function normalizeType(typeName: string): string {
  const lower = typeName.toLowerCase().trim()
  if (lower === "character varying") return "varchar"
  if (lower === "timestamp without time zone") return "timestamp"
  if (lower === "timestamp with time zone") return "timestamptz"
  return lower
}

export function isSupportedType(typeName: string): boolean {
  return SUPPORTED_TYPES.has(normalizeType(typeName))
}

/** True for column types whose write values must be sent as JSON text. */
export function isJsonType(typeName: string): boolean {
  const normalized = normalizeType(typeName)
  return normalized === "json" || normalized === "jsonb"
}

type WriteKind = "string" | "number" | "boolean" | "json"

const WRITE_KINDS = new Map<string, readonly WriteKind[]>([
  ["uuid", ["string"]],
  ["text", ["string"]],
  ["varchar", ["string"]],
  ["char", ["string"]],
  ["character", ["string"]],
  ["boolean", ["boolean"]],
  ["bool", ["boolean"]],
  ["smallint", ["number", "string"]],
  ["integer", ["number", "string"]],
  ["int", ["number", "string"]],
  ["int4", ["number", "string"]],
  ["real", ["number", "string"]],
  ["float4", ["number", "string"]],
  ["double precision", ["number", "string"]],
  ["float8", ["number", "string"]],
  ["bigint", ["number", "string"]],
  ["int8", ["number", "string"]],
  ["numeric", ["number", "string"]],
  ["decimal", ["number", "string"]],
  ["date", ["string"]],
  ["timestamp", ["string"]],
  ["timestamptz", ["string"]],
  ["json", ["json"]],
  ["jsonb", ["json"]],
])

const KIND_LABEL: Record<WriteKind, string> = {
  string: "a string",
  number: "a number",
  boolean: "a boolean",
  json: "JSON",
}

/**
 * True when a non-null JSON request value can be bound to a column of this
 * type without PostgreSQL coercing it into a different value. Without this
 * check `pg` would store an array sent to a text column as an array literal.
 * Unknown types are left to PostgreSQL.
 */
export function describeWriteTypeMismatch(
  typeName: string,
  value: unknown,
): string | null {
  const kinds = WRITE_KINDS.get(normalizeType(typeName))
  if (kinds === undefined || kinds.includes("json")) return null
  const actual = typeof value
  if (
    (actual === "string" || actual === "number" || actual === "boolean") &&
    kinds.includes(actual)
  ) {
    return null
  }
  return `must be ${kinds.map((kind) => KIND_LABEL[kind]).join(" or ")}`
}
