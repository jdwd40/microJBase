import { randomBytes, randomUUID } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  createPool,
  createSessionPurger,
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

const quietLogger = { info() {}, warn() {}, error() {} }

describe("purge_expired_sessions", () => {
  let pool: Pool
  const userId = randomUUID()
  const live = randomUUID()
  const expired = randomUUID()
  const revoked = randomUUID()
  let appId = ""

  beforeAll(async () => {
    await applyMigrationsAndGrants(adminDatabaseUrl, "microjbase_runtime")
    pool = createPool({ databaseUrl })
    await withClient(adminDatabaseUrl, async (client) => {
      await client.query(
        "INSERT INTO microjbase.users(id,email,password_hash) VALUES($1,$2,'x')",
        [userId, `purge-${userId}@example.test`],
      )
      const insert =
        "INSERT INTO microjbase.sessions(id,user_id,token_hash,expires_at,revoked_at) VALUES($1,$2,$3,$4,$5)"
      const day = 24 * 60 * 60 * 1000
      await client.query(insert, [
        live,
        userId,
        randomBytes(32),
        new Date(Date.now() + day),
        null,
      ])
      await client.query(insert, [
        expired,
        userId,
        randomBytes(32),
        new Date(Date.now() - 1000),
        null,
      ])
      await client.query(insert, [
        revoked,
        userId,
        randomBytes(32),
        new Date(Date.now() + day),
        new Date(),
      ])
      const app = await client.query<{ id: string }>(
        "INSERT INTO microjbase.applications(name,schema_name,enabled) VALUES($1,'public',true) RETURNING id",
        [`purge-app-${userId}`],
      )
      appId = app.rows[0]!.id
      // An expired token on a live session, and a live token on a live
      // session (none on the dead sessions, so only expiry removes them).
      await client.query(
        "INSERT INTO microjbase.application_tokens(session_id,app_id,token_hash,expires_at) VALUES($1,$2,$3,now() - interval '1 minute')",
        [live, appId, randomBytes(32)],
      )
      await client.query(
        "INSERT INTO microjbase.application_codes(session_id,app_id,code_hash,callback_url,challenge,expires_at) VALUES($1,$2,$3,'https://example.test/cb',$4,now() - interval '1 minute')",
        [live, appId, randomBytes(32), randomBytes(32)],
      )
    })
  })

  afterAll(async () => {
    await withClient(adminDatabaseUrl, async (client) => {
      await client.query("DELETE FROM microjbase.applications WHERE id=$1", [
        appId,
      ])
      await client.query("DELETE FROM microjbase.users WHERE id=$1", [userId])
    })
    await pool.close()
  })

  it("is not executable by PUBLIC", async () => {
    await withClient(adminDatabaseUrl, async (client) => {
      const result = await client.query<{ public_exec: boolean }>(
        "SELECT has_function_privilege('public', 'microjbase.purge_expired_sessions(integer)', 'EXECUTE') AS public_exec",
      )
      expect(result.rows[0]?.public_exec).toBe(false)
    })
  })

  it("lets the runtime role delete only dead sessions and expired app credentials", async () => {
    const purger = createSessionPurger({
      query: (text, values) => pool.query(text, values),
      logger: quietLogger,
    })
    const removed = await purger.runOnce()
    expect(removed).toBeGreaterThanOrEqual(2)

    await withClient(adminDatabaseUrl, async (client) => {
      const sessions = await client.query<{ id: string }>(
        "SELECT id FROM microjbase.sessions WHERE user_id=$1",
        [userId],
      )
      expect(sessions.rows.map((row) => row.id)).toEqual([live])
      const tokens = await client.query(
        "SELECT 1 FROM microjbase.application_tokens WHERE app_id=$1",
        [appId],
      )
      expect(tokens.rowCount).toBe(0)
      const codes = await client.query(
        "SELECT 1 FROM microjbase.application_codes WHERE app_id=$1",
        [appId],
      )
      expect(codes.rowCount).toBe(0)
    })
  })
})
