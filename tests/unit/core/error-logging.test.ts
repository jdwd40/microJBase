// Server-side error logging: the public envelope hides causes, so the
// log-safe summary is the only record of why a request or startup failed.

import type { FastifyReply } from "fastify"
import { describe, expect, it, vi } from "vitest"

import { AppError, describeErrorForLog } from "../../../src/core/index.js"
import { translatePoolError } from "../../../src/database/pool.js"
import { sendAppError } from "../../../src/http/responses.js"

function fakeReply() {
  const error = vi.fn()
  const send = vi.fn()
  const reply = {
    log: { error },
    status: vi.fn(() => reply),
    send,
  }
  return { reply: reply as unknown as FastifyReply, error, send }
}

describe("describeErrorForLog", () => {
  it("keeps name, message, code and the cause chain", () => {
    const driver = Object.assign(new Error("relation does not exist"), {
      code: "42P01",
      detail: "row contains (secret-value)",
    })
    const summary = describeErrorForLog(translatePoolError(driver))
    expect(summary).toMatchObject({
      name: "AppError",
      code: "INTERNAL_ERROR",
      cause: { message: "relation does not exist", code: "42P01" },
    })
    expect(JSON.stringify(summary)).not.toContain("secret-value")
  })

  it("masks credentials in connection URLs", () => {
    const summary = describeErrorForLog(
      new Error("cannot reach postgres://app:hunter2@db.internal:5432/app"),
    )
    expect(summary.message).toContain("postgres://app:***@db.internal")
    expect(JSON.stringify(summary)).not.toContain("hunter2")
  })

  it("summarises non-Error throwables", () => {
    expect(describeErrorForLog("boom")).toEqual({
      name: "string",
      message: "boom",
    })
  })
})

describe("AppError cause", () => {
  it("is kept for logging but never serialised to clients", () => {
    const cause = new Error("driver failure")
    const error = new AppError("INTERNAL_ERROR", "Safe", 500, undefined, {
      cause,
    })
    expect(error.cause).toBe(cause)
    expect(JSON.stringify(error)).not.toContain("driver failure")
  })
})

describe("sendAppError logging", () => {
  it("logs an unexpected error and still sends the generic envelope", () => {
    const { reply, error, send } = fakeReply()
    sendAppError(reply, new Error("unexpected non-database failure"))
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]?.[0]).toMatchObject({
      code: "INTERNAL_ERROR",
      error: { message: "unexpected non-database failure" },
    })
    expect(send).toHaveBeenCalledWith({
      data: null,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    })
  })

  it("logs a translated database failure with its cause", () => {
    const { reply, error } = fakeReply()
    const driver = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    })
    sendAppError(reply, translatePoolError(driver))
    expect(error.mock.calls[0]?.[0]).toMatchObject({
      code: "DATABASE_UNAVAILABLE",
      error: { cause: { code: "ECONNREFUSED" } },
    })
  })

  it("does not log client errors", () => {
    const { reply, error } = fakeReply()
    sendAppError(reply, new AppError("VALIDATION_ERROR", "Bad input", 400))
    sendAppError(reply, new AppError("AUTH_REQUIRED", "Auth required", 401))
    expect(error).not.toHaveBeenCalled()
  })
})
