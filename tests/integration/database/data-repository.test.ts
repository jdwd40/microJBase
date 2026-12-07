import { describe, expect, it, beforeAll, afterAll, beforeEach } from "vitest"
import pg from "pg"

import {
  buildTableRegistry,
  createPool,
  createPostgresDataRepository,
  createTransactionRunner,
  type Pool,
} from "../../../src/database/index.js"
import type {
  DataRepository,
  ExposedTable,
} from "../../../src/contracts/index.js"
import {
  applyMigrationsAndGrants,
  cleanMigrations,
  withClient,
} from "./bootstrap.js"
import { quoteIdentifier } from "./helpers.js"

const databaseUrl = process.env.INTEGRATION_DATABASE_URL
if (!databaseUrl) {
  throw new Error(
    "INTEGRATION_DATABASE_URL environment variable is required for integration tests",
  )
}

const adminDatabaseUrl = process.env.INTEGRATION_ADMIN_DATABASE_URL
if (!adminDatabaseUrl) {
  throw new Error(
    "INTEGRATION_ADMIN_DATABASE_URL environment variable is required for integration tests",
  )
}

const runtimeRoleName: string = new URL(databaseUrl).username

const ALICE = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"
const BOB = "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380b22"

async function withAdminClient<T>(
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  return withClient(adminDatabaseUrl as string, fn)
}

let pool: Pool
let repository: DataRepository

describe("data repository", () => {
  beforeAll(async () => {
    await cleanMigrations(adminDatabaseUrl)
    await applyMigrationsAndGrants(adminDatabaseUrl, runtimeRoleName)
    await withAdminClient(async (admin) => {
      const role = quoteIdentifier(runtimeRoleName)
      await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`)
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON public.todos TO ${role}`,
      )
    })
    pool = createPool({ databaseUrl, maxConnections: 2 })
    const runner = createTransactionRunner(() => pool.connect())

    repository = createPostgresDataRepository({ runner })
  })

  afterAll(async () => {
    await pool.close()
    await cleanMigrations(adminDatabaseUrl)
  })

  async function table(): Promise<ExposedTable> {
    const client = await pool.connect()
    try {
      const registry = await buildTableRegistry(
        { mappings: [{ alias: "todos", schema: "public", table: "todos" }] },
        { query: (text, values) => client.query(text, values) },
      )
      const t = registry.get("todos")
      if (t === null) {
        throw new Error("todos table not found in registry")
      }
      return t
    } finally {
      client.release()
    }
  }

  async function clearTodos(): Promise<void> {
    await withAdminClient(async (admin) => {
      await admin.query("TRUNCATE TABLE public.todos RESTART IDENTITY CASCADE")
    })
  }

  async function insertTodo(
    userId: string,
    title: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const result = await withAdminClient(async (admin) => {
      const rs = await admin.query<{ id: string }>(
        `
          INSERT INTO public.todos (user_id, title, metadata)
          VALUES ($1, $2, $3)
          RETURNING id
        `,
        [userId, title, JSON.stringify(extra.metadata ?? {})],
      )
      return rs.rows[0]?.id
    })
    if (result === undefined) {
      throw new Error("failed to insert todo")
    }
    return result
  }

  describe("CRUD", () => {
    beforeEach(async () => {
      await clearTodos()
    })

    it("lists rows for a user", async () => {
      await insertTodo(ALICE, "alice 1")
      await insertTodo(ALICE, "alice 2")

      const t = await table()
      const page = await repository.list({
        identity: { userId: ALICE },
        table: t,
        limit: 10,
        offset: 0,
      })

      expect(page.items).toHaveLength(2)
      const titles = page.items
        .map((r: Record<string, unknown>) => r.title)
        .sort()
      expect(titles).toEqual(["alice 1", "alice 2"])
      expect(page.limit).toBe(10)
      expect(page.offset).toBe(0)
    })

    it("finds a row by id", async () => {
      const id = await insertTodo(ALICE, "find me")
      const t = await table()
      const row = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(row).not.toBeNull()
      expect(row?.title).toBe("find me")
    })

    it("creates a row", async () => {
      const t = await table()
      const row = await repository.create({
        identity: { userId: ALICE },
        table: t,
        values: { title: "new todo", priority: 3 },
      })

      expect(row.title).toBe("new todo")
      expect(row.priority).toBe(3)
      expect(typeof row.id).toBe("string")
      expect(row.user_id).toBe(ALICE)
    })

    it("updates a row", async () => {
      const id = await insertTodo(ALICE, "old title")
      const t = await table()
      const row = await repository.updateById({
        identity: { userId: ALICE },
        table: t,
        id,
        values: { title: "new title", completed: true },
      })
      expect(row).not.toBeNull()
      expect(row?.title).toBe("new title")
      expect(row?.completed).toBe(true)
    })

    it("deletes a row", async () => {
      const id = await insertTodo(ALICE, "delete me")
      const t = await table()
      const deleted = await repository.deleteById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(deleted).toBe(true)

      const row = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(row).toBeNull()
    })

    it("returns null for missing row", async () => {
      const t = await table()
      const row = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id: "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33",
      })
      expect(row).toBeNull()
    })

    it("returns false for deleting missing row", async () => {
      const t = await table()
      const deleted = await repository.deleteById({
        identity: { userId: ALICE },
        table: t,
        id: "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33",
      })
      expect(deleted).toBe(false)
    })

    it("returns null for updating missing row", async () => {
      const t = await table()
      const row = await repository.updateById({
        identity: { userId: ALICE },
        table: t,
        id: "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33",
        values: { title: "x" },
      })
      expect(row).toBeNull()
    })

    it("rejects disallowed columns on create", async () => {
      const t = await table()
      await expect(
        repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { title: "x", not_a_column: 1 },
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      })
    })

    it("rejects empty create body before SQL", async () => {
      const t = await table()

      let transactionEntered = 0
      let queriesExecuted = 0
      const guardedRunner = createTransactionRunner(() => pool.connect())
      const guardedRepository = createPostgresDataRepository({
        runner: {
          withTransaction: async (block, options) => {
            transactionEntered += 1
            return guardedRunner.withTransaction(async (ctx) => {
              const wrapped: typeof ctx = {
                ...ctx,
                query: async (text, values) => {
                  queriesExecuted += 1
                  return ctx.query(text, values)
                },
              }
              return block(wrapped)
            }, options)
          },
        },
      })

      await expect(
        guardedRepository.create({
          identity: { userId: ALICE },
          table: t,
          values: {},
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        status: 400,
        message: expect.stringContaining("No insertable values provided"),
      })

      expect(transactionEntered).toBe(0)
      expect(queriesExecuted).toBe(0)
    })

    it("rejects id in update values", async () => {
      const t = await table()
      await expect(
        repository.updateById({
          identity: { userId: ALICE },
          table: t,
          id: "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33",
          values: { id: "d0eebc99-9c0b-4ef8-bb6d-6bb9bd380d44", title: "x" },
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      })
    })

    it("translates unique violations to safe CONFLICT", async () => {
      const t = await table()
      await repository.create({
        identity: { userId: ALICE },
        table: t,
        values: { title: "unique todo" },
      })

      // There is no unique constraint on title alone; add one temporarily.
      await withAdminClient(async (admin) => {
        await admin.query(
          "CREATE UNIQUE INDEX tmp_todos_title ON public.todos(title)",
        )
      })

      await expect(
        repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { title: "unique todo" },
        }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: "A conflict occurred",
      })

      await withAdminClient(async (admin) => {
        await admin.query("DROP INDEX IF EXISTS tmp_todos_title")
      })
    })

    it("classifies errors by SQLSTATE, not message text", async () => {
      // Spoof an error whose message text looks like a unique violation but
      // whose SQLSTATE is a generic data exception. It must not be classified
      // as a CONFLICT based on the message wording.
      const fakeError = Object.assign(new Error("duplicate key value"), {
        code: "22023", // invalid_parameter_value — a Class 22 data exception
      })

      const { translateDataError } =
        await import("../../../src/database/data-repository.js")
      const translated = translateDataError(fakeError)
      expect(translated.code).not.toBe("CONFLICT")

      // And a real unique violation with an unusual message still maps to
      // CONFLICT because its SQLSTATE is 23505.
      const realUnique = Object.assign(new Error("any message at all"), {
        code: "23505",
      })
      const realTranslated = translateDataError(realUnique)
      expect(realTranslated.code).toBe("CONFLICT")

      // RLS rejections (42501) classify by SQLSTATE too, regardless of wording.
      const rlsLike = Object.assign(
        new Error("row-level security policy violated"),
        { code: "42501" },
      )
      expect(translateDataError(rlsLike).code).toBe("CONFLICT")
      expect(translateDataError(rlsLike).status).toBe(409)
    })
  })

  describe("JSON conversion", () => {
    it("converts supported PostgreSQL types to JSON values", async () => {
      const t = await table()
      const row = await repository.create({
        identity: { userId: ALICE },
        table: t,
        values: {
          title: "conversion test",
          completed: true,
          priority: 7,
          metadata: { tags: ["a", "b"], nested: { value: 1 } },
        },
      })

      expect(typeof row.id).toBe("string")
      expect(typeof row.title).toBe("string")
      expect(typeof row.user_id).toBe("string")
      expect(row.completed).toBe(true)
      expect(row.priority).toBe(7)
      expect(row.metadata).toEqual({ tags: ["a", "b"], nested: { value: 1 } })
      expect(typeof row.created_at).toBe("string")
      expect(typeof row.updated_at).toBe("string")
    })
  })

  describe("dates, timestamps and JSONB against PostgreSQL (#90)", () => {
    const TYPED = "typed_values"
    let typed: ExposedTable
    let previousTz: string | undefined

    beforeAll(async () => {
      // A non-UTC process zone with daylight saving on the test date: the
      // old Date-based parsing shifted `date` and `timestamp` by an hour.
      previousTz = process.env.TZ
      process.env.TZ = "Europe/London"
      await withAdminClient(async (admin) => {
        const role = quoteIdentifier(runtimeRoleName)
        await admin.query(`
          DROP TABLE IF EXISTS public.${TYPED};
          CREATE TABLE public.${TYPED} (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            d date,
            ts timestamp,
            tstz timestamptz,
            doc jsonb
          );
          ALTER TABLE public.${TYPED} ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.${TYPED} FORCE ROW LEVEL SECURITY;
          CREATE POLICY typed_all ON public.${TYPED} FOR ALL TO ${role}
            USING (true) WITH CHECK (true);
          GRANT SELECT, INSERT, UPDATE, DELETE ON public.${TYPED} TO ${role};
        `)
      })
      const client = await pool.connect()
      try {
        const registry = await buildTableRegistry(
          { mappings: [{ alias: TYPED, schema: "public", table: TYPED }] },
          { query: (text, values) => client.query(text, values) },
        )
        typed = registry.get(TYPED) as ExposedTable
      } finally {
        client.release()
      }
    })

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ
      else process.env.TZ = previousTz
      await withAdminClient((admin) =>
        admin.query(`DROP TABLE IF EXISTS public.${TYPED}`),
      )
    })

    it("returns date and timestamp values as stored, independent of the process zone", async () => {
      expect(new Date("2026-07-01T00:00:00").getTimezoneOffset()).toBe(-60)
      const created = await repository.create({
        identity: { userId: ALICE },
        table: typed,
        values: {
          d: "2026-07-01",
          ts: "2026-07-01T12:00:00",
          tstz: "2026-07-01T12:00:00Z",
        },
      })
      expect(created).toMatchObject({
        d: "2026-07-01",
        ts: "2026-07-01T12:00:00",
        tstz: "2026-07-01T12:00:00.000Z",
      })
      const read = await repository.findById({
        identity: { userId: ALICE },
        table: typed,
        id: created.id as string,
      })
      expect(read).toMatchObject({
        d: "2026-07-01",
        ts: "2026-07-01T12:00:00",
        tstz: "2026-07-01T12:00:00.000Z",
      })
      const stored = await withAdminClient((admin) =>
        admin.query<{ d: string; ts: string }>(
          `SELECT d::text AS d, ts::text AS ts FROM public.${TYPED} WHERE id = $1`,
          [created.id],
        ),
      )
      expect(stored.rows[0]).toEqual({
        d: "2026-07-01",
        ts: "2026-07-01 12:00:00",
      })
    })

    it.each([
      ["an array", ["a", "b"], "array"],
      ["a top-level string", "hello", "string"],
      ["a number", 42, "number"],
      ["an object", { nested: [1, { x: null }] }, "object"],
    ])("round-trips %s through jsonb", async (_label, doc, jsonType) => {
      const created = await repository.create({
        identity: { userId: ALICE },
        table: typed,
        values: { doc },
      })
      expect(created.doc).toEqual(doc)
      const stored = await withAdminClient((admin) =>
        admin.query<{ kind: string }>(
          `SELECT jsonb_typeof(doc) AS kind FROM public.${TYPED} WHERE id = $1`,
          [created.id],
        ),
      )
      expect(stored.rows[0]?.kind).toBe(jsonType)
      const updated = await repository.updateById({
        identity: { userId: ALICE },
        table: typed,
        id: created.id as string,
        values: { doc: ["updated", doc] },
      })
      expect(updated?.doc).toEqual(["updated", doc])
    })
  })

  describe("RLS isolation", () => {
    beforeEach(async () => {
      await clearTodos()
    })

    it("Alice can access her own row", async () => {
      const id = await insertTodo(ALICE, "alice secret")
      const t = await table()
      const row = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(row).not.toBeNull()
      expect(row?.title).toBe("alice secret")
    })

    it("Alice cannot read Bob's row", async () => {
      const id = await insertTodo(BOB, "bob secret")
      const t = await table()
      const row = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(row).toBeNull()
    })

    it("Alice cannot update Bob's row", async () => {
      const id = await insertTodo(BOB, "bob secret")
      const t = await table()
      const row = await repository.updateById({
        identity: { userId: ALICE },
        table: t,
        id,
        values: { title: "hacked" },
      })
      expect(row).toBeNull()
    })

    it("Alice cannot delete Bob's row", async () => {
      const id = await insertTodo(BOB, "bob secret")
      const t = await table()
      const deleted = await repository.deleteById({
        identity: { userId: ALICE },
        table: t,
        id,
      })
      expect(deleted).toBe(false)
    })

    it("Bob cannot read Alice's row", async () => {
      const id = await insertTodo(ALICE, "alice secret")
      const t = await table()
      const row = await repository.findById({
        identity: { userId: BOB },
        table: t,
        id,
      })
      expect(row).toBeNull()
    })

    it("hidden row behaves identically to missing row", async () => {
      const bobId = await insertTodo(BOB, "bob secret")
      const missingId = "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33"
      const t = await table()

      const hiddenFind = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id: bobId,
      })
      const missingFind = await repository.findById({
        identity: { userId: ALICE },
        table: t,
        id: missingId,
      })
      expect(hiddenFind).toEqual(missingFind)

      const hiddenUpdate = await repository.updateById({
        identity: { userId: ALICE },
        table: t,
        id: bobId,
        values: { title: "x" },
      })
      const missingUpdate = await repository.updateById({
        identity: { userId: ALICE },
        table: t,
        id: missingId,
        values: { title: "x" },
      })
      expect(hiddenUpdate).toEqual(missingUpdate)

      const hiddenDelete = await repository.deleteById({
        identity: { userId: ALICE },
        table: t,
        id: bobId,
      })
      const missingDelete = await repository.deleteById({
        identity: { userId: ALICE },
        table: t,
        id: missingId,
      })
      expect(hiddenDelete).toEqual(missingDelete)
    })

    it("maps an RLS 42501 rejection to the safe generic 409 CONFLICT", async () => {
      const t = await table()
      await expect(
        repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { title: "forged ownership", user_id: BOB },
        }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        message: "A conflict occurred",
      })

      // The rejected write must not have created any row, foreign or owned.
      const count = await withAdminClient(async (admin) => {
        const rs = await admin.query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM public.todos",
        )
        return rs.rows[0]?.count
      })
      expect(count).toBe("0")
    })

    it("exposes no RLS or policy internals in the public error", async () => {
      const t = await table()
      try {
        await repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { title: "forged ownership", user_id: BOB },
        })
        expect.unreachable("should throw")
      } catch (error: unknown) {
        const serialized = JSON.stringify(error)
        expect(serialized).not.toMatch(/42501/i)
        expect(serialized).not.toMatch(/policy|row-level|rls|with check/i)
        expect(serialized).not.toMatch(/todos/i)
      }
    })

    it("maps an RLS 42501 ownership transfer to 409 and keeps the owner", async () => {
      const id = await insertTodo(ALICE, "stay mine")
      const t = await table()
      await expect(
        repository.updateById({
          identity: { userId: ALICE },
          table: t,
          id,
          values: { user_id: BOB },
        }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        message: "A conflict occurred",
      })

      const owner = await withAdminClient(async (admin) => {
        const rs = await admin.query<{ user_id: string }>(
          "SELECT user_id FROM public.todos WHERE id = $1",
          [id],
        )
        return rs.rows[0]?.user_id
      })
      expect(owner).toBe(ALICE)
    })
  })

  describe("connection identity isolation", () => {
    beforeEach(async () => {
      await clearTodos()
    })

    it("identity disappears after commit", async () => {
      const runner = createTransactionRunner(() => pool.connect())
      await runner.withTransaction(
        async () => {
          // identity set
        },
        { userId: ALICE },
      )

      const leaked = await runner.withTransaction(async (ctx) => {
        const rs = await ctx.query<{ value: string | null }>(
          "SELECT nullif(current_setting('microjbase.user_id', true), '') AS value",
        )
        return rs.rows[0]?.value
      })
      expect(leaked).toBeNull()
    })

    it("identity disappears after rollback", async () => {
      const runner = createTransactionRunner(() => pool.connect())
      await expect(
        runner.withTransaction(
          async () => {
            throw new Error("deliberate")
          },
          { userId: ALICE },
        ),
      ).rejects.toThrow()

      const leaked = await runner.withTransaction(async (ctx) => {
        const rs = await ctx.query<{ value: string | null }>(
          "SELECT nullif(current_setting('microjbase.user_id', true), '') AS value",
        )
        return rs.rows[0]?.value
      })
      expect(leaked).toBeNull()
    })

    it("pooled connection reuse does not inherit prior identity", async () => {
      const singlePool = createPool({ databaseUrl, maxConnections: 1 })
      const runner = createTransactionRunner(() => singlePool.connect())

      await runner.withTransaction(
        async () => {
          // set identity
        },
        { userId: ALICE },
      )

      const leaked = await runner.withTransaction(async (ctx) => {
        const rs = await ctx.query<{ value: string | null }>(
          "SELECT nullif(current_setting('microjbase.user_id', true), '') AS value",
        )
        return rs.rows[0]?.value
      })
      expect(leaked).toBeNull()

      await singlePool.close()
    })

    it("parallel Alice/Bob requests do not cross-contaminate", async () => {
      const t = await table()

      const [aliceRows, bobRows] = await Promise.all([
        (async () => {
          await repository.create({
            identity: { userId: ALICE },
            table: t,
            values: { title: "alice parallel" },
          })
          const page = await repository.list({
            identity: { userId: ALICE },
            table: t,
            limit: 10,
            offset: 0,
          })
          return page.items
        })(),
        (async () => {
          await repository.create({
            identity: { userId: BOB },
            table: t,
            values: { title: "bob parallel" },
          })
          const page = await repository.list({
            identity: { userId: BOB },
            table: t,
            limit: 10,
            offset: 0,
          })
          return page.items
        })(),
      ])

      expect(
        aliceRows.some((r: Record<string, unknown>) => r.user_id === BOB),
      ).toBe(false)
      expect(
        bobRows.some((r: Record<string, unknown>) => r.user_id === ALICE),
      ).toBe(false)
      expect(
        aliceRows.some(
          (r: Record<string, unknown>) => r.title === "alice parallel",
        ),
      ).toBe(true)
      expect(
        bobRows.some(
          (r: Record<string, unknown>) => r.title === "bob parallel",
        ),
      ).toBe(true)
    })
  })

  describe("metadata privacy", () => {
    it("returns a frozen ExposedTable with no adapter metadata own properties", async () => {
      const t = await table()

      expect(Object.isFrozen(t)).toBe(true)
      expect(Object.isFrozen(t.readableColumns)).toBe(true)
      expect(Object.isFrozen(t.insertableColumns)).toBe(true)
      expect(Object.isFrozen(t.updatableColumns)).toBe(true)
      expect(Object.prototype.hasOwnProperty.call(t, "columnTypes")).toBe(false)
      expect("columnTypes" in t).toBe(false)
    })

    it("uses private WeakMap metadata for CRUD conversion", async () => {
      const t = await table()
      const row = await repository.create({
        identity: { userId: ALICE },
        table: t,
        values: { title: "private metadata conversion", priority: 5 },
      })
      expect(row.title).toBe("private metadata conversion")
      expect(row.priority).toBe(5)
      expect(typeof row.created_at).toBe("string")
    })

    it("does not query information_schema during a CRUD request", async () => {
      const t = await table()
      let catalogQueries = 0

      // Wrap the runner so we can count catalogue queries.
      const runner = createTransactionRunner(() => pool.connect())
      const countingRepository = createPostgresDataRepository({
        runner: {
          withTransaction: async (block, options) => {
            return runner.withTransaction(async (ctx) => {
              const wrapped: typeof ctx = {
                ...ctx,
                query: async (text, values) => {
                  if (
                    text.includes("information_schema") ||
                    text.includes("pg_catalog")
                  ) {
                    catalogQueries += 1
                  }
                  return ctx.query(text, values)
                },
              }
              return block(wrapped)
            }, options)
          },
        },
      })

      await countingRepository.create({
        identity: { userId: ALICE },
        table: t,
        values: { title: "no catalog" },
      })
      await countingRepository.list({
        identity: { userId: ALICE },
        table: t,
        limit: 10,
        offset: 0,
      })
      await countingRepository.findById({
        identity: { userId: ALICE },
        table: t,
        id: "c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33",
      })

      expect(catalogQueries).toBe(0)
    })

    it("fails closed when CRUD receives an unregistered ExposedTable", async () => {
      const forged: ExposedTable = {
        alias: "forged",
        schema: "public",
        table: "todos",
        primaryKey: "id",
        readableColumns: ["id", "title"],
        insertableColumns: ["title"],
        updatableColumns: ["title"],
      }

      let transactionEntered = 0
      let queriesExecuted = 0
      const guardedRunner = createTransactionRunner(() => pool.connect())
      const guardedRepository = createPostgresDataRepository({
        runner: {
          withTransaction: async (block, options) => {
            transactionEntered += 1
            return guardedRunner.withTransaction(async (ctx) => {
              const wrapped: typeof ctx = {
                ...ctx,
                query: async (text, values) => {
                  queriesExecuted += 1
                  return ctx.query(text, values)
                },
              }
              return block(wrapped)
            }, options)
          },
        },
      })

      await expect(
        guardedRepository.create({
          identity: { userId: ALICE },
          table: forged,
          values: { title: "x" },
        }),
      ).rejects.toMatchObject({
        code: "INTERNAL_ERROR",
        message: expect.stringContaining("No verified metadata"),
      })

      expect(transactionEntered).toBe(0)
      expect(queriesExecuted).toBe(0)
    })
  })

  describe("injection and security", () => {
    it("does not allow table identifier injection", async () => {
      await expect(
        withAdminClient(async (admin) => {
          await buildTableRegistry(
            {
              mappings: [
                {
                  alias: "bad",
                  schema: "public",
                  table: "todos; DROP TABLE public.todos",
                },
              ],
            },
            { query: (text, values) => admin.query(text, values) },
          )
        }),
      ).rejects.toThrow()
    })

    it("does not allow column injection", async () => {
      const t = await table()
      await expect(
        repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { "title; DROP TABLE public.todos": "x" },
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      })
    })

    it("never interpolates request values into SQL", async () => {
      const t = await table()
      const maliciousTitle = "'); DROP TABLE public.todos; --"
      const row = await repository.create({
        identity: { userId: ALICE },
        table: t,
        values: { title: maliciousTitle },
      })
      expect(row.title).toBe(maliciousTitle)

      await withAdminClient(async (admin) => {
        const rs = await admin.query<{ exists: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'todos') AS exists`,
        )
        expect(rs.rows[0]?.exists).toBe(true)
      })
    })

    it("does not expose raw database errors", async () => {
      const t = await table()
      await expect(
        repository.create({
          identity: { userId: ALICE },
          table: t,
          values: { title: "x", user_id: "not-a-uuid" },
        }),
      ).rejects.toMatchObject({
        code: expect.not.stringMatching(/syntax|relation|constraint/i),
        message: expect.not.stringMatching(/todos|constraint|syntax/i),
      })
    })
  })
})
