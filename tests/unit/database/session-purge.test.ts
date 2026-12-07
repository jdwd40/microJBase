import { describe, expect, it, vi } from "vitest"

import { AppError } from "../../../src/core/index.js"
import { createSessionPurger } from "../../../src/database/session-purge.js"

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

function result(removed: number) {
  return { rows: [{ removed }], rowCount: 1 } as never
}

describe("session purger", () => {
  it("repeats full batches until one comes back short", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce(result(1000))
      .mockResolvedValueOnce(result(1000))
      .mockResolvedValueOnce(result(7))
    const log = logger()
    const purger = createSessionPurger({ query, logger: log })
    await expect(purger.runOnce()).resolves.toBe(2007)
    expect(query).toHaveBeenCalledTimes(3)
    expect(query).toHaveBeenCalledWith(
      "SELECT microjbase.purge_expired_sessions($1) AS removed",
      [1000],
    )
    expect(log.info).toHaveBeenCalledWith(
      { removed: 2007 },
      "Purged expired sessions",
    )
  })

  it("stops after a bounded number of batches", async () => {
    const query = vi.fn().mockResolvedValue(result(1000))
    const purger = createSessionPurger({ query, logger: logger() })
    await expect(purger.runOnce()).resolves.toBe(20_000)
    expect(query).toHaveBeenCalledTimes(20)
  })

  it("switches itself off with one warning when EXECUTE is not granted", async () => {
    const denied = new AppError(
      "INTERNAL_ERROR",
      "An unexpected database error occurred",
      500,
      undefined,
      {
        cause: Object.assign(new Error("permission denied"), {
          code: "42501",
        }),
      },
    )
    const query = vi.fn().mockRejectedValue(denied)
    const log = logger()
    const purger = createSessionPurger({ query, logger: log })
    await expect(purger.runOnce()).resolves.toBe(0)
    await expect(purger.runOnce()).resolves.toBe(0)
    expect(query).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.error).not.toHaveBeenCalled()
  })

  it("logs other failures and keeps running", async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(result(0))
    const log = logger()
    const purger = createSessionPurger({ query, logger: log })
    await expect(purger.runOnce()).resolves.toBe(0)
    await expect(purger.runOnce()).resolves.toBe(0)
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledTimes(2)
  })

  it("runs on start and on its interval until stopped", async () => {
    vi.useFakeTimers()
    try {
      const query = vi.fn().mockResolvedValue(result(0))
      const purger = createSessionPurger({
        query,
        logger: logger(),
        intervalMs: 1000,
      })
      purger.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(query).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(query).toHaveBeenCalledTimes(2)
      purger.stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(query).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
