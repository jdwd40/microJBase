// Read-side conversion of zone-less date/time columns.
//
// The runtime pool returns `date` and `timestamp without time zone` as
// PostgreSQL text. They must be rendered as zone-less ISO 8601 and must never
// depend on the process time zone.

import { afterEach, describe, expect, it } from "vitest"
import pg from "pg"

import { RUNTIME_TYPE_PARSERS } from "../../../src/database/pool.js"
import {
  isJsonType,
  SUPPORTED_TYPES,
} from "../../../src/database/table-types.js"

function convert(type: string, value: unknown): unknown {
  const converter = SUPPORTED_TYPES.get(type)
  if (converter === undefined) {
    throw new Error(`no converter for ${type}`)
  }
  return converter(value)
}

describe("zone-less date and timestamp conversion", () => {
  const originalTz = process.env.TZ

  afterEach(() => {
    if (originalTz === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = originalTz
    }
  })

  it("keeps a date as the calendar date PostgreSQL returned", () => {
    expect(convert("date", "2026-07-01")).toBe("2026-07-01")
  })

  it("renders a timestamp as zone-less ISO 8601", () => {
    expect(convert("timestamp", "2026-07-01 12:00:00")).toBe(
      "2026-07-01T12:00:00",
    )
    expect(convert("timestamp", "2026-07-01 12:00:00.123456")).toBe(
      "2026-07-01T12:00:00.123456",
    )
  })

  it("passes special values such as infinity through unchanged", () => {
    expect(convert("timestamp", "infinity")).toBe("infinity")
    expect(convert("date", "-infinity")).toBe("-infinity")
  })

  it("does not shift values with the process time zone", () => {
    for (const zone of ["Europe/London", "America/New_York", "Asia/Tokyo"]) {
      process.env.TZ = zone
      const dateParser = RUNTIME_TYPE_PARSERS.getTypeParser(1082, "text")
      const timestampParser = RUNTIME_TYPE_PARSERS.getTypeParser(1114, "text")
      expect(convert("date", dateParser("2026-07-01"))).toBe("2026-07-01")
      expect(convert("timestamp", timestampParser("2026-07-01 12:00:00"))).toBe(
        "2026-07-01T12:00:00",
      )
    }
  })

  it("leaves timestamptz and other types on the driver defaults", () => {
    expect(RUNTIME_TYPE_PARSERS.getTypeParser(1184, "text")).toBe(
      pg.types.getTypeParser(1184, "text"),
    )
    expect(RUNTIME_TYPE_PARSERS.getTypeParser(20, "text")).toBe(
      pg.types.getTypeParser(20, "text"),
    )
    const parsed = RUNTIME_TYPE_PARSERS.getTypeParser(
      1184,
      "text",
    )("2026-07-01 12:00:00+00")
    expect(convert("timestamptz", parsed)).toBe("2026-07-01T12:00:00.000Z")
  })
})

describe("isJsonType", () => {
  it("is true only for json and jsonb", () => {
    expect(isJsonType("jsonb")).toBe(true)
    expect(isJsonType("JSON")).toBe(true)
    expect(isJsonType("text")).toBe(false)
    expect(isJsonType("uuid")).toBe(false)
  })
})
