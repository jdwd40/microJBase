import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  installShutdownHandlers,
  type Closeable,
} from "../../../src/core/lifecycle.js"

class SecretFailingCloseable implements Closeable {
  close = async (): Promise<void> => {
    throw new Error("bearerToken RAW_SECRET_VALUE postgres://u:secret@host/db")
  }
}

describe("installShutdownHandlers", () => {
  let uninstall: (() => void) | null = null

  beforeEach(() => {
    // Prevent handlers installed during tests from terminating the process.
    process.removeAllListeners("SIGTERM")
    process.removeAllListeners("SIGINT")
  })

  afterEach(() => {
    uninstall?.()
    uninstall = null
    process.removeAllListeners("SIGTERM")
    process.removeAllListeners("SIGINT")
  })

  it("installs listeners for default signals", () => {
    uninstall = installShutdownHandlers([])

    expect(process.listenerCount("SIGTERM")).toBeGreaterThan(0)
    expect(process.listenerCount("SIGINT")).toBeGreaterThan(0)
  })

  it("removes only its own listeners when uninstalled", () => {
    const existing = vi.fn()
    process.on("SIGTERM", existing)

    uninstall = installShutdownHandlers([])
    uninstall()

    expect(process.listenerCount("SIGTERM")).toBe(1)
    expect(process.listeners("SIGTERM")).toContain(existing)
  })

  it("logs only a generic safe message when close fails with secrets", async () => {
    const stderrSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined)

    uninstall = installShutdownHandlers([new SecretFailingCloseable()], {
      signals: ["SIGUSR2"],
      timeoutMs: 100,
    })

    process.emit("SIGUSR2")

    // Allow the async handler to run.
    await new Promise((resolve) => setTimeout(resolve, 20))

    const logged = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        call[0].includes("Error during graceful shutdown"),
    )
    expect(logged).toBeDefined()
    expect(logged?.[0]).not.toContain("bearerToken")
    expect(logged?.[0]).not.toContain("RAW_SECRET_VALUE")
    expect(logged?.[0]).not.toContain("postgres://")
    expect(logged?.[0]).not.toContain("secret")

    stderrSpy.mockRestore()
  })
})
