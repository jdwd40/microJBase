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
    if (text.includes("AS fingerprint"))
      return { rows: [{ fingerprint: "fp" }], rowCount: 1 }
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

describe("shared-mode registry cache", () => {
  /** Answers every run() query; verification queries are counted. */
  function scriptedRunner(fingerprints: (string | null)[]) {
    const counts = { fingerprint: 0, verify: 0 }
    const query = async (text: string) => {
      const ok = (rows: unknown[]) => ({ rows, rowCount: rows.length })
      if (text.includes("authenticate_application"))
        return ok([{ user_id: USER }])
      if (text.includes("resolve_application_table"))
        return ok([{ schema_name: "app", table_name: "notes" }])
      if (text.startsWith("LOCK TABLE")) return ok([])
      if (text.includes("microjbase_application_boundary")) return ok([{}])
      if (text.includes("AS fingerprint")) {
        counts.fingerprint += 1
        return ok([{ fingerprint: fingerprints.shift() ?? null }])
      }
      counts.verify += 1
      if (text.includes("has_schema_privilege")) return ok([{ has: true }])
      if (text.includes(") AS exists")) return ok([{ exists: true }])
      if (text.includes("relforcerowsecurity"))
        return ok([{ relrowsecurity: true, relforcerowsecurity: true }])
      if (text.includes("has_table_privilege")) return ok([{ has: true }])
      if (text.includes("applicable_to_current_user"))
        return ok([{ applicable_to_current_user: true }])
      if (text.includes("indisprimary"))
        return ok([{ column_name: "id", data_type: "uuid" }])
      if (text.includes("information_schema.columns"))
        return ok([
          {
            column_name: "id",
            data_type: "uuid",
            is_nullable: "NO",
            column_default: "gen_random_uuid()",
            is_generated: "NEVER",
            is_identity: "NO",
          },
          {
            column_name: "user_id",
            data_type: "uuid",
            is_nullable: "NO",
            column_default: null,
            is_generated: "NEVER",
            is_identity: "NO",
          },
        ])
      if (text.includes("has_column_privilege"))
        return ok(
          ["id", "user_id"].map((column_name) => ({
            column_name,
            has_select: true,
            has_insert: true,
            has_update: true,
          })),
        )
      throw new Error(`unexpected query: ${text}`)
    }
    const runner: TransactionRunner = {
      withTransaction: (block) =>
        block({ query } as unknown as TransactionContext),
    }
    return { runner, counts }
  }

  async function runTwice(fingerprints: (string | null)[]) {
    const { runner, counts } = scriptedRunner(fingerprints)
    const access = createApplicationAccess(runner)
    const token = generateSessionToken().rawToken
    const seen: unknown[] = []
    for (let i = 0; i < 2; i += 1) {
      await access.run(APP, token, "notes", (service) => {
        seen.push(service)
        return Promise.resolve(null)
      })
    }
    return counts
  }

  it("verifies once and reuses the registry while the fingerprint is unchanged", async () => {
    const counts = await runTwice(["fp-1", "fp-1"])
    expect(counts.fingerprint).toBe(2)
    const perVerification = counts.verify
    expect(perVerification).toBeGreaterThanOrEqual(6)
    const fresh = await runTwice(["fp-1", "fp-2"])
    expect(fresh.verify).toBe(perVerification * 2)
  })

  it("never caches when the fingerprint cannot be read", async () => {
    const once = await runTwice(["fp-1", "fp-1"])
    const uncached = await runTwice([null, null])
    expect(uncached.verify).toBe(once.verify * 2)
  })
})
