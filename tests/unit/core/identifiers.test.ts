import { describe, expect, it } from "vitest"

import {
  ALIAS_PATTERN,
  IMPORT_IDENTIFIER_PATTERN,
  isReservedSchema,
} from "../../../src/core/index.js"

describe("shared naming rules", () => {
  it("match the SQL import function's lowercase-only patterns", () => {
    // Literal copies of migrations/0006 import_exposure_registry checks.
    const sqlAlias = /^[a-z][a-z0-9_]{0,62}$/
    const sqlIdentifier = /^[a-z_][a-z0-9_]*$/
    for (const name of ["todos", "_x", "Todos", "a-b", "9x", "x".repeat(63)]) {
      expect(ALIAS_PATTERN.test(name)).toBe(sqlAlias.test(name))
      expect(IMPORT_IDENTIFIER_PATTERN.test(name)).toBe(
        sqlIdentifier.test(name),
      )
    }
  })

  it("reserves internal and pg_* schemas case-insensitively", () => {
    for (const name of [
      "microjbase",
      "PG_CATALOG",
      "information_schema",
      "pg_toast",
    ]) {
      expect(isReservedSchema(name)).toBe(true)
    }
    for (const name of ["public", "app", "pgx"]) {
      expect(isReservedSchema(name)).toBe(false)
    }
  })
})
