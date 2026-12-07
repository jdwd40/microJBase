// Small helpers shared by the schema-admin modules: the startup privilege
// probe and the "malformed internal state" error.

import type pg from "pg"

import { AppError } from "../core/index.js"

export interface RequiredPrivilege {
  readonly kind: "table" | "sequence"
  /** Lowercase `schema.object`, passed as text to the has_*_privilege probe. */
  readonly name: string
  readonly privilege: string
}

/**
 * Fail with an operator-facing 503 unless the current role holds every
 * listed privilege. The probe functions are pg_catalog-qualified (D-032):
 * these statements run before the executor pins search_path, so an
 * unqualified call could resolve to a function planted earlier in the path.
 */
export async function assertSchemaAdminPrivileges(
  client: Pick<pg.ClientBase, "query">,
  required: readonly RequiredPrivilege[],
): Promise<void> {
  for (const entry of required) {
    const probe =
      entry.kind === "table"
        ? "pg_catalog.has_table_privilege"
        : "pg_catalog.has_sequence_privilege"
    const result = await client.query<{ has: boolean }>(
      `SELECT ${probe}(current_user, $1, $2) AS has`,
      [entry.name, entry.privilege],
    )
    const row = result.rows[0]
    if (row === undefined || !row.has) {
      throw new AppError(
        "DATABASE_UNAVAILABLE",
        `Schema-admin database role is missing required privilege ${entry.privilege} on ${entry.name}`,
        503,
        { object: entry.name, privilege: entry.privilege },
      )
    }
  }
}

/** INTERNAL_ERROR for internal state that does not have its expected shape. */
export function malformedState(subject: string, reason: string): AppError {
  return new AppError("INTERNAL_ERROR", `Malformed ${subject}: ${reason}`, 500)
}
