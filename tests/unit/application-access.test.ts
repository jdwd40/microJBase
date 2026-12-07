import { describe, expect, it } from "vitest"

import { createApplicationAccess } from "../../src/application-access.js"
import { generateSessionToken } from "../../src/auth/index.js"
import { AppError } from "../../src/core/index.js"
import type {
  TransactionContext,
  TransactionRunner,
} from "../../src/database/index.js"

const APP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

/** Fake runner answering the shared-mode run() queries up to table verification. */
function runnerWithMissingSchemaUsage(): TransactionRunner {
  const query = async (text: string) => {
    if (text.includes("authenticate_application"))
      return { rows: [{ user_id: USER }], rowCount: 1 }
    if (text.includes("resolve_application_table"))
      return {
        rows: [{ schema_name: "secret_schema", table_name: "secret_table" }],
        rowCount: 1,
      }
    if (text.startsWith("LOCK TABLE")) return { rows: [], rowCount: 0 }
    if (text.includes("microjbase_application_boundary"))
      return { rows: [{}], rowCount: 1 }
    if (text.includes("has_schema_privilege"))
      return { rows: [{ has: false }], rowCount: 1 }
    throw new Error(`unexpected query: ${text}`)
  }
  return {
    withTransaction: (block) =>
      block({ query } as unknown as TransactionContext),
  }
}

describe("shared-mode table errors", () => {
  it("returns a generic 503 without schema or table names, keeping the cause", async () => {
    const access = createApplicationAccess(runnerWithMissingSchemaUsage())
    const error = await access
      .run(APP, generateSessionToken().rawToken, "notes", () =>
        Promise.resolve(null),
      )
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(AppError)
    const appError = error as AppError
    expect(appError).toMatchObject({
      code: "DATABASE_UNAVAILABLE",
      status: 503,
      message: "Table is temporarily unavailable",
    })
    expect(appError.details).toBeUndefined()
    expect(JSON.stringify(appError)).not.toMatch(/secret_schema|secret_table/)
    expect(String((appError.cause as Error).message)).toContain("secret_schema")
  })
})
