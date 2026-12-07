import { describe, expect, it, vi } from "vitest"

import {
  assertSchemaAdminPrivileges,
  malformedState,
} from "../../../src/database/admin-checks.js"

describe("assertSchemaAdminPrivileges", () => {
  it("probes every privilege through pg_catalog-qualified functions", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ has: true }] })
    await assertSchemaAdminPrivileges({ query } as never, [
      { kind: "table", name: "microjbase.t", privilege: "INSERT" },
      { kind: "sequence", name: "microjbase.t_id_seq", privilege: "USAGE" },
    ])
    expect(query.mock.calls).toEqual([
      [
        "SELECT pg_catalog.has_table_privilege(current_user, $1, $2) AS has",
        ["microjbase.t", "INSERT"],
      ],
      [
        "SELECT pg_catalog.has_sequence_privilege(current_user, $1, $2) AS has",
        ["microjbase.t_id_seq", "USAGE"],
      ],
    ])
  })

  it("fails with an operator-facing 503 naming the missing privilege", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ has: false }] })
    await expect(
      assertSchemaAdminPrivileges({ query } as never, [
        { kind: "table", name: "microjbase.t", privilege: "UPDATE" },
      ]),
    ).rejects.toMatchObject({
      code: "DATABASE_UNAVAILABLE",
      status: 503,
      message:
        "Schema-admin database role is missing required privilege UPDATE on microjbase.t",
      details: { object: "microjbase.t", privilege: "UPDATE" },
    })
  })
})

describe("malformedState", () => {
  it("keeps the existing message shape", () => {
    expect(malformedState("schema catalogue row", "bad").toJSON()).toEqual({
      code: "INTERNAL_ERROR",
      status: 500,
      message: "Malformed schema catalogue row: bad",
    })
  })
})
