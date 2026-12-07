import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  createPool,
  readTableCatalogueFingerprint,
  type Pool,
} from "../../../src/database/index.js"
import { applyMigrationsAndGrants, withClient } from "./bootstrap.js"

const databaseUrl = process.env.INTEGRATION_DATABASE_URL
const adminDatabaseUrl = process.env.INTEGRATION_ADMIN_DATABASE_URL
if (!databaseUrl || !adminDatabaseUrl) {
  throw new Error(
    "INTEGRATION_DATABASE_URL and INTEGRATION_ADMIN_DATABASE_URL are required",
  )
}

const TABLE = "fingerprint_notes"
const ROLE = "fingerprint_member_role"

describe("readTableCatalogueFingerprint", () => {
  let pool: Pool
  const read = () =>
    readTableCatalogueFingerprint(
      (text, values) => pool.query(text, values),
      "public",
      TABLE,
    )
  const admin = (sql: string) =>
    withClient(adminDatabaseUrl, (client) => client.query(sql))

  beforeAll(async () => {
    await applyMigrationsAndGrants(adminDatabaseUrl, "microjbase_runtime")
    pool = createPool({ databaseUrl })
    await admin(`
      DROP TABLE IF EXISTS public.${TABLE};
      DROP ROLE IF EXISTS ${ROLE};
      CREATE ROLE ${ROLE} NOLOGIN;
      CREATE TABLE public.${TABLE} (id uuid PRIMARY KEY, title text);
      GRANT USAGE ON SCHEMA public TO microjbase_runtime;
      GRANT SELECT ON public.${TABLE} TO microjbase_runtime;
    `)
  })

  afterAll(async () => {
    await admin(
      `DROP TABLE IF EXISTS public.${TABLE}; DROP ROLE IF EXISTS ${ROLE}`,
    )
    await pool.close()
  })

  it("is null for a missing table and stable without changes", async () => {
    await expect(
      readTableCatalogueFingerprint(
        (text, values) => pool.query(text, values),
        "public",
        "no_such_table_here",
      ),
    ).resolves.toBeNull()
    const first = await read()
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    await expect(read()).resolves.toBe(first)
  })

  it.each([
    ["a column is added", `ALTER TABLE public.${TABLE} ADD COLUMN body text`],
    [
      "a default changes",
      `ALTER TABLE public.${TABLE} ALTER COLUMN title SET DEFAULT 'x'`,
    ],
    [
      "a default expression is replaced",
      `ALTER TABLE public.${TABLE} ALTER COLUMN title SET DEFAULT 'y'`,
    ],
    [
      "a table grant changes",
      `GRANT INSERT ON public.${TABLE} TO microjbase_runtime`,
    ],
    [
      "a column grant changes",
      `GRANT UPDATE (title) ON public.${TABLE} TO microjbase_runtime`,
    ],
    ["RLS is enabled", `ALTER TABLE public.${TABLE} ENABLE ROW LEVEL SECURITY`],
    [
      "a policy is created",
      `CREATE POLICY fp_all ON public.${TABLE} USING (true)`,
    ],
    [
      "a policy is altered",
      `ALTER POLICY fp_all ON public.${TABLE} USING (false)`,
    ],
    [
      "an index is created",
      `CREATE INDEX fp_title_idx ON public.${TABLE}(title)`,
    ],
    [
      "a column type changes",
      `ALTER TABLE public.${TABLE} ALTER COLUMN body TYPE varchar(20)`,
    ],
    // Loosening direction (#92): what a stale cache entry would hide.
    [
      "FORCE RLS is enabled",
      `ALTER TABLE public.${TABLE} FORCE ROW LEVEL SECURITY`,
    ],
    [
      "FORCE RLS is disabled",
      `ALTER TABLE public.${TABLE} NO FORCE ROW LEVEL SECURITY`,
    ],
    [
      "RLS is disabled",
      `ALTER TABLE public.${TABLE} DISABLE ROW LEVEL SECURITY`,
    ],
    ["a policy is dropped", `DROP POLICY fp_all ON public.${TABLE}`],
    [
      "a column grant is revoked",
      `REVOKE UPDATE (title) ON public.${TABLE} FROM microjbase_runtime`,
    ],
    [
      "a table grant is revoked",
      `REVOKE INSERT ON public.${TABLE} FROM microjbase_runtime`,
    ],
    [
      "a default is dropped",
      `ALTER TABLE public.${TABLE} ALTER COLUMN title DROP DEFAULT`,
    ],
    ["an index is dropped", `DROP INDEX public.fp_title_idx`],
    ["a column is dropped", `ALTER TABLE public.${TABLE} DROP COLUMN body`],
    ["a role membership is granted", `GRANT ${ROLE} TO microjbase_runtime`],
    ["a role membership is revoked", `REVOKE ${ROLE} FROM microjbase_runtime`],
  ])("changes when %s", async (_label, sql) => {
    const before = await read()
    await admin(sql)
    const after = await read()
    expect(after).not.toBe(before)
  })
})
