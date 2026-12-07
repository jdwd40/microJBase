// Periodic purge of expired/revoked sessions and expired application
// credentials (migration 0012). Runs in-process: once shortly after startup,
// then on an unref'd interval, so it never keeps the process alive and stops
// with it. A deployment that has not granted EXECUTE on the purge function
// keeps working; the purge just logs one warning and switches itself off.

import type { Pool } from "./pool.js"

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000
const BATCH_LIMIT = 1000
const MAX_BATCHES_PER_RUN = 20
const PG_INSUFFICIENT_PRIVILEGE = "42501"
const PG_UNDEFINED_FUNCTION = "42883"

export interface SessionPurgeLogger {
  info(obj: object, msg: string): void
  warn(obj: object, msg: string): void
  error(obj: object, msg: string): void
}

export interface SessionPurger {
  /** Runs one purge now (up to MAX_BATCHES_PER_RUN batches). Never throws. */
  runOnce(): Promise<number>
  start(): void
  stop(): void
}

function causeCode(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const code = (current as { code?: unknown }).code
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code
    current = current.cause
  }
  return undefined
}

export function createSessionPurger(deps: {
  query: Pool["query"]
  logger: SessionPurgeLogger
  intervalMs?: number
}): SessionPurger {
  let timer: NodeJS.Timeout | undefined
  let disabled = false
  let running: Promise<number> | undefined

  async function purge(): Promise<number> {
    let total = 0
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const result = await deps.query<{ removed: number }>(
        "SELECT microjbase.purge_expired_sessions($1) AS removed",
        [BATCH_LIMIT],
      )
      const removed = Number(result.rows[0]?.removed ?? 0)
      total += removed
      if (removed < BATCH_LIMIT) break
    }
    return total
  }

  async function runOnce(): Promise<number> {
    if (disabled) return 0
    if (running !== undefined) return running
    running = purge()
      .then((removed) => {
        if (removed > 0) {
          deps.logger.info({ removed }, "Purged expired sessions")
        }
        return removed
      })
      .catch((error: unknown) => {
        const code = causeCode(error)
        if (
          code === PG_INSUFFICIENT_PRIVILEGE ||
          code === PG_UNDEFINED_FUNCTION
        ) {
          disabled = true
          stop()
          deps.logger.warn(
            { code },
            "Session purge disabled: grant EXECUTE on microjbase.purge_expired_sessions(integer) to the runtime role (docs/deployment.md)",
          )
        } else {
          deps.logger.error(
            { code, message: error instanceof Error ? error.message : "" },
            "Session purge failed",
          )
        }
        return 0
      })
      .finally(() => {
        running = undefined
      })
    return running
  }

  function start(): void {
    if (timer !== undefined || disabled) return
    void runOnce()
    timer = setInterval(() => {
      void runOnce()
    }, deps.intervalMs ?? DEFAULT_INTERVAL_MS)
    timer.unref()
  }

  function stop(): void {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  return { runOnce, start, stop }
}
