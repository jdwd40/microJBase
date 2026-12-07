// Direct error-translation unit coverage for the PostgreSQL data repository.
//
// These tests exercise translateDataError only — no database required. The
// security-critical property: RLS/policy rejections (SQLSTATE 42501) and
// constraint conflicts surface as the generic safe 409 CONFLICT envelope,
// never as 500s and never with PostgreSQL internals.

import { describe, expect, it } from "vitest"

import type { ExposedTable } from "../../../src/contracts/index.js"
import { AppError } from "../../../src/core/index.js"
import {
  createPostgresDataRepository,
  translateDataError,
} from "../../../src/database/data-repository.js"
import { attachPrivateMetadata } from "../../../src/database/table-types.js"
import type {
  TransactionContext,
  TransactionRunner,
} from "../../../src/database/transaction.js"

function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

describe("translateDataError", () => {
  it("maps RLS 42501 rejections to the generic safe 409 CONFLICT", () => {
    const translated = translateDataError(
      pgError(
        "42501",
        'new row for relation "todos" violates row-level security policy',
      ),
    )
    expect(translated.code).toBe("CONFLICT")
    expect(translated.status).toBe(409)
    expect(translated.message).toBe("A conflict occurred")
    expect(translated.details).toBeUndefined()
  })

  it("does not leak policy names, SQLSTATE, or PostgreSQL message text", () => {
    const translated = translateDataError(
      pgError("42501", 'row-level security policy "todos_owner_all" violated'),
    )
    expect(JSON.stringify(translated)).not.toMatch(
      /42501|todos_owner_all|policy|row-level|violat/i,
    )
  })

  it("keeps mapping unique violations to the same generic 409", () => {
    const translated = translateDataError(
      pgError("23505", "duplicate key value violates unique constraint"),
    )
    expect(translated).toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "A conflict occurred",
    })
  })

  it.each([
    ["22P02", 'invalid input syntax for type uuid: "x"'],
    ["22003", "integer out of range"],
    ["22007", 'invalid input syntax for type date: "soon"'],
    ["22001", "value too long for type character varying(5)"],
    ["22008", "date/time field value out of range"],
  ])("maps data exception %s to a generic 400", (code, message) => {
    const translated = translateDataError(pgError(code, message))
    expect(translated).toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "A value is not valid for its column",
    })
    expect(translated.details).toBeUndefined()
  })

  it("keeps check and not-null violations at 409", () => {
    for (const code of ["23514", "23502", "23503"]) {
      expect(translateDataError(pgError(code, "violates")).status).toBe(409)
    }
  })

  it("passes AppError instances through unchanged", () => {
    const original = new AppError("ROW_NOT_FOUND", "Row not found", 404)
    expect(translateDataError(original)).toBe(original)
  })

  it("maps unknown SQLSTATEs to INTERNAL_ERROR, not CONFLICT", () => {
    const translated = translateDataError(
      pgError("XX000", "some internal postgres failure"),
    )
    expect(translated.code).toBe("INTERNAL_ERROR")
    expect(translated.status).toBe(500)
  })

  it("maps non-PostgreSQL errors through the pool translation", () => {
    const translated = translateDataError(new Error("boom"))
    expect(translated.code).toBe("INTERNAL_ERROR")
    expect(translated.status).toBe(500)
  })
})

describe("write parameters for json columns", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111"
  const ROW_ID = "22222222-2222-4222-8222-222222222222"

  function setup() {
    const columns = ["id", "title", "metadata"]
    const table: ExposedTable = Object.freeze({
      alias: "notes",
      schema: "public",
      table: "notes",
      primaryKey: "id",
      readableColumns: columns,
      insertableColumns: columns,
      updatableColumns: ["title", "metadata"],
    })
    attachPrivateMetadata(table, {
      columnTypes: { id: "uuid", title: "text", metadata: "jsonb" },
    })
    const calls: { text: string; values: unknown[] | undefined }[] = []
    const query = async (text: string, values?: unknown[]) => {
      calls.push({ text, values })
      return { rows: [{ id: ROW_ID, title: "t", metadata: null }], rowCount: 1 }
    }
    const runner: TransactionRunner = {
      withTransaction: (block) =>
        block({ query } as unknown as TransactionContext),
    }
    return {
      table,
      calls,
      repository: createPostgresDataRepository({ runner }),
      identity: { userId: USER_ID },
    }
  }

  it("sends arrays, strings and objects to a jsonb column as JSON text", async () => {
    const { repository, table, identity, calls } = setup()
    for (const metadata of [["a", "b"], "hello", { tags: [1, 2] }, 5, true]) {
      await repository.create({
        identity,
        table,
        values: { title: "t", metadata },
      })
      expect(calls.at(-1)?.values).toEqual(["t", JSON.stringify(metadata)])
    }
  })

  it("applies the same conversion on update", async () => {
    const { repository, table, identity, calls } = setup()
    await repository.updateById({
      identity,
      table,
      id: ROW_ID,
      values: { metadata: ["a", "b"] },
    })
    expect(calls.at(-1)?.values).toEqual(['["a","b"]', ROW_ID])
  })

  it("keeps null as SQL NULL and leaves non-json columns untouched", async () => {
    const { repository, table, identity, calls } = setup()
    await repository.create({
      identity,
      table,
      values: { title: "plain", metadata: null },
    })
    expect(calls.at(-1)?.values).toEqual(["plain", null])
  })
})

describe("write value types for non-json columns", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111"
  const ROW_ID = "22222222-2222-4222-8222-222222222222"

  function setup() {
    const columns = ["id", "title", "done", "rank", "due"]
    const table: ExposedTable = Object.freeze({
      alias: "tasks",
      schema: "public",
      table: "tasks",
      primaryKey: "id",
      readableColumns: columns,
      insertableColumns: columns,
      updatableColumns: ["title", "done", "rank", "due"],
    })
    attachPrivateMetadata(table, {
      columnTypes: {
        id: "uuid",
        title: "text",
        done: "boolean",
        rank: "integer",
        due: "date",
      },
    })
    const calls: unknown[][] = []
    const query = async (_text: string, values?: unknown[]) => {
      calls.push(values ?? [])
      return { rows: [{ id: ROW_ID }], rowCount: 1 }
    }
    const runner: TransactionRunner = {
      withTransaction: (block) =>
        block({ query } as unknown as TransactionContext),
    }
    return {
      table,
      calls,
      repository: createPostgresDataRepository({ runner }),
      identity: { userId: USER_ID },
    }
  }

  it.each([
    ["title", ["a", "b"], 'Column "title" must be a string'],
    ["title", { a: 1 }, 'Column "title" must be a string'],
    ["title", 5, 'Column "title" must be a string'],
    ["done", "true", 'Column "done" must be a boolean'],
    ["done", [true], 'Column "done" must be a boolean'],
    ["rank", true, 'Column "rank" must be a number or a string'],
    ["rank", { n: 1 }, 'Column "rank" must be a number or a string'],
    ["due", 20260701, 'Column "due" must be a string'],
  ])(
    "rejects %s = %j with 400 before querying",
    async (column, value, message) => {
      const { repository, table, identity, calls } = setup()
      const attempt = repository.create({
        identity,
        table,
        values: { [column]: value },
      })
      await expect(attempt).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        status: 400,
        message,
      })
      expect(calls).toHaveLength(0)
    },
  )

  it("applies the same check on update", async () => {
    const { repository, table, identity, calls } = setup()
    await expect(
      repository.updateById({
        identity,
        table,
        id: ROW_ID,
        values: { title: ["x"] },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 })
    expect(calls).toHaveLength(0)
  })

  it("accepts matching values and null", async () => {
    const { repository, table, identity, calls } = setup()
    await repository.create({
      identity,
      table,
      values: { title: "t", done: false, rank: 3, due: "2026-07-01" },
    })
    await repository.create({
      identity,
      table,
      values: { title: null, done: null, rank: "12345678901234567890" },
    })
    expect(calls).toEqual([
      ["t", false, 3, "2026-07-01"],
      [null, null, "12345678901234567890"],
    ])
  })
})
