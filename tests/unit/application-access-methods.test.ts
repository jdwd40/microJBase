// Unit coverage for createApplicationAccess (issue #41): credential and input
// checks that must refuse before any query, the ok !== true denials, the
// catalogue shape check, run()'s resolution/boundary failures and the
// DataError -> AppError translation. A scripted fake answers the SQL.

import { createHash } from "node:crypto"

import { describe, expect, it, vi } from "vitest"

import { createApplicationAccess } from "../../src/application-access.js"
import { generateSessionToken, hashRawToken } from "../../src/auth/index.js"
import { AppError } from "../../src/core/index.js"
import { DataError } from "../../src/data/index.js"
import type {
  TransactionContext,
  TransactionRunner,
} from "../../src/database/index.js"

const APP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const CALLBACK = "https://app.example.test/callback"
const VERIFIER = "v".repeat(43)

type Rows = Record<string, unknown>[]
type Responder = (text: string, values: unknown[]) => Rows | undefined

/** Default answers for run(): an authenticated user and a valid table. */
const VERIFIED_TABLE: Responder = (text) => {
  if (text.includes("authenticate_application")) return [{ user_id: USER }]
  if (text.includes("resolve_application_table"))
    return [{ schema_name: "app", table_name: "notes" }]
  if (text.startsWith("LOCK TABLE")) return []
  if (text.includes("microjbase_application_boundary")) return [{}]
  if (text.includes("AS fingerprint")) return [{ fingerprint: "fp" }]
  if (text.includes("has_schema_privilege")) return [{ has: true }]
  if (text.includes(") AS exists")) return [{ exists: true }]
  if (text.includes("relforcerowsecurity"))
    return [{ relrowsecurity: true, relforcerowsecurity: true }]
  if (text.includes("has_table_privilege")) return [{ has: true }]
  if (text.includes("applicable_to_current_user"))
    return [{ applicable_to_current_user: true }]
  if (text.includes("indisprimary"))
    return [{ column_name: "id", data_type: "uuid" }]
  if (text.includes("information_schema.columns"))
    return [
      {
        column_name: "id",
        data_type: "uuid",
        is_nullable: "NO",
        column_default: "gen_random_uuid()",
        is_generated: "NEVER",
        is_identity: "NO",
      },
      {
        column_name: "title",
        data_type: "text",
        is_nullable: "NO",
        column_default: null,
        is_generated: "NEVER",
        is_identity: "NO",
      },
    ]
  if (text.includes("has_column_privilege"))
    return ["id", "title"].map((column_name) => ({
      column_name,
      has_select: true,
      has_insert: true,
      has_update: true,
    }))
  return undefined
}

function fake(...responders: Responder[]) {
  const calls: { text: string; values: unknown[] }[] = []
  const query = vi.fn(async (text: string, values: unknown[] = []) => {
    calls.push({ text, values })
    for (const respond of [...responders, VERIFIED_TABLE]) {
      const rows = respond(text, values)
      if (rows !== undefined) return { rows, rowCount: rows.length }
    }
    throw new Error(`unexpected query: ${text}`)
  })
  const withTransaction = vi.fn((block: (ctx: TransactionContext) => unknown) =>
    Promise.resolve(block({ query } as unknown as TransactionContext)),
  )
  const runner = { withTransaction } as unknown as TransactionRunner
  return { access: createApplicationAccess(runner), calls, withTransaction }
}

const ok =
  (value: unknown): Responder =>
  (text) =>
    text.includes(" AS ok") ? [{ ok: value }] : undefined

const bearer = () => generateSessionToken().rawToken
const denied = { code: "AUTH_REQUIRED", status: 401 }

describe("credential checks", () => {
  it.each([
    ["a missing bearer", APP, null],
    ["a malformed bearer", APP, "not-a-token"],
    ["a non-UUID app id", "app-1", "token"],
  ])("refuses %s before opening a transaction", async (_label, app, token) => {
    const { access, withTransaction } = fake()
    const raw = token === "token" ? bearer() : token
    await expect(access.exchange(app, raw)).rejects.toMatchObject(denied)
    await expect(access.catalogue(app, raw)).rejects.toMatchObject(denied)
    await expect(
      access.run(app, raw, "notes", () => Promise.resolve(null)),
    ).rejects.toMatchObject(denied)
    expect(withTransaction).not.toHaveBeenCalled()
  })
})

describe("exchange", () => {
  it("returns a fresh token and sends only its digest", async () => {
    const { access, calls } = fake(ok(true))
    const raw = bearer()
    const token = await access.exchange(APP, raw)
    const [app, digest, nextHash] = calls[0]!.values
    expect(app).toBe(APP)
    expect(digest).toEqual(hashRawToken(raw))
    expect(nextHash).toEqual(hashRawToken(token))
    expect(JSON.stringify(calls)).not.toContain(raw)
  })

  it.each([false, null])("denies when the function returns %s", async (v) => {
    const { access } = fake(ok(v))
    await expect(access.exchange(APP, bearer())).rejects.toMatchObject(denied)
  })
})

describe("handoff", () => {
  const challenge = () => bearer()

  it.each([
    ["no body", null, false],
    ["no callback", { challenge: "x" }, false],
    ["a non-string callback", { callback: 5, challenge: "x" }, false],
    [
      "a callback over 2048 characters",
      { callback: "https://a/" + "x".repeat(2048), verifier: VERIFIER },
      true,
    ],
    ["an invalid challenge", { callback: CALLBACK, challenge: "short" }, false],
    [
      "a short verifier",
      { callback: CALLBACK, verifier: "v".repeat(42) },
      true,
    ],
    [
      "a verifier with invalid characters",
      { callback: CALLBACK, verifier: "v".repeat(42) + "!" },
      true,
    ],
  ])("refuses %s before any query", async (_label, input, redeem) => {
    const { access, withTransaction } = fake(ok(true))
    await expect(
      access.handoff(APP, bearer(), input, redeem),
    ).rejects.toMatchObject(denied)
    expect(withTransaction).not.toHaveBeenCalled()
  })

  it("issues a code bound to the callback and the decoded challenge", async () => {
    const { access, calls } = fake(ok(true))
    const raw = challenge()
    const code = await access.handoff(
      APP,
      bearer(),
      { callback: CALLBACK, challenge: raw },
      false,
    )
    expect(calls[0]!.text).toContain("issue_application_code")
    expect(calls[0]!.values[3]).toBe(CALLBACK)
    expect(calls[0]!.values[4]).toEqual(Buffer.from(raw, "base64url"))
    expect(calls[0]!.values[2]).toEqual(hashRawToken(code))
  })

  it("redeems with the SHA-256 of the verifier", async () => {
    const { access, calls } = fake(ok(true))
    await access.handoff(
      APP,
      bearer(),
      { callback: CALLBACK, verifier: VERIFIER },
      true,
    )
    expect(calls[0]!.text).toContain("redeem_application_code")
    expect(calls[0]!.values[4]).toEqual(
      createHash("sha256").update(VERIFIER).digest(),
    )
  })

  it("denies when the function refuses", async () => {
    const { access } = fake(ok(false))
    await expect(
      access.handoff(
        APP,
        bearer(),
        { callback: CALLBACK, verifier: VERIFIER },
        true,
      ),
    ).rejects.toMatchObject(denied)
  })
})

describe("membership and visibility", () => {
  it("refuses a non-UUID member id before any query", async () => {
    const { access, withTransaction } = fake(ok(true))
    await expect(
      access.setMember(APP, bearer(), "bob", true),
    ).rejects.toMatchObject(denied)
    expect(withTransaction).not.toHaveBeenCalled()
  })

  it("forwards grant and revoke, and denies a refusal", async () => {
    const { access, calls } = fake(ok(true))
    await access.setMember(APP, bearer(), USER, true)
    await access.setMember(APP, bearer(), USER, false)
    expect(calls.map((call) => call.values.slice(2))).toEqual([
      [USER, true],
      [USER, false],
    ])
    await expect(
      fake(ok(null)).access.setMember(APP, bearer(), USER, true),
    ).rejects.toMatchObject(denied)
  })

  it("forwards visibility changes and denies a refusal", async () => {
    const { access, calls } = fake(ok(true))
    await access.visibility(APP, bearer(), "notes", false)
    expect(calls[0]!.values.slice(2)).toEqual(["notes", false])
    await expect(
      fake(ok(false)).access.visibility(APP, bearer(), "notes", true),
    ).rejects.toMatchObject(denied)
  })
})

describe("catalogue", () => {
  it("returns the array the function returns", async () => {
    const tables = [{ alias: "notes", visible: true }]
    const { access } = fake(() => [{ tables }])
    await expect(access.catalogue(APP, bearer())).resolves.toEqual(tables)
  })

  it.each([null, { alias: "notes" }, "[]"])(
    "denies a non-array result %j",
    async (tables) => {
      const { access } = fake(() => [{ tables }])
      await expect(access.catalogue(APP, bearer())).rejects.toMatchObject(
        denied,
      )
    },
  )
})

describe("run", () => {
  const noop = () => Promise.resolve("done")

  it("denies an unauthenticated app token", async () => {
    const { access } = fake((text) =>
      text.includes("authenticate_application") ? [] : undefined,
    )
    await expect(
      access.run(APP, bearer(), "notes", noop),
    ).rejects.toMatchObject(denied)
  })

  it("returns 404 for an alias the app cannot resolve", async () => {
    const { access } = fake((text) =>
      text.includes("resolve_application_table") ? [] : undefined,
    )
    await expect(access.run(APP, bearer(), "nope", noop)).rejects.toMatchObject(
      { code: "TABLE_NOT_FOUND", status: 404 },
    )
  })

  it("returns 404 when the table lacks the application boundary policy", async () => {
    const { access, calls } = fake((text) =>
      text.includes("microjbase_application_boundary") ? [] : undefined,
    )
    await expect(
      access.run(APP, bearer(), "notes", noop),
    ).rejects.toMatchObject({ code: "TABLE_NOT_FOUND", status: 404 })
    expect(calls.some((call) => call.text.startsWith("LOCK TABLE"))).toBe(true)
  })

  it("runs the operation as the authenticated user", async () => {
    const { access } = fake()
    const operation = vi.fn((_service: unknown, identity: unknown) =>
      Promise.resolve(identity),
    )
    await expect(
      access.run(APP, bearer(), "notes", operation),
    ).resolves.toEqual({ userId: USER })
  })

  it("translates a DataError into an AppError with the same public fields", async () => {
    const { access } = fake()
    const failure = new DataError("ROW_NOT_FOUND", "Row not found", 404, {
      id: "x",
    })
    const error = await access
      .run(APP, bearer(), "notes", () => Promise.reject(failure))
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).toJSON()).toEqual({
      code: "ROW_NOT_FOUND",
      message: "Row not found",
      status: 404,
      details: { id: "x" },
    })
  })

  it("passes other errors through unchanged", async () => {
    const { access } = fake()
    const failure = new Error("boom")
    await expect(
      access.run(APP, bearer(), "notes", () => Promise.reject(failure)),
    ).rejects.toBe(failure)
  })
})
