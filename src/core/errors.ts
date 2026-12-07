// Stable application errors for microJBase v0.1.
//
// Domain errors have machine-readable codes and safe public messages.
// Unexpected errors are wrapped as INTERNAL_ERROR; transport and database
// details are never exposed to clients.

import type {
  AppError as AppErrorContract,
  ErrorCode,
} from "../contracts/index.js"

export type { ErrorCode }

export class AppError extends Error implements AppErrorContract {
  public readonly code: ErrorCode
  public readonly status: number
  public readonly details?: Record<string, unknown>

  constructor(
    code: ErrorCode,
    message: string,
    status: number,
    details?: Record<string, unknown>,
    options?: { cause?: unknown },
  ) {
    // The cause is the original (possibly driver-level) failure. It is kept
    // for server-side logging only: toJSON and the HTTP envelope never
    // include it, so nothing internal reaches a client.
    super(message, options?.cause === undefined ? undefined : options)
    this.name = "AppError"
    this.code = code
    this.status = status
    if (details !== undefined) {
      this.details = details
    }
  }

  toJSON(): Record<string, unknown> {
    const result: Record<string, unknown> = {
      code: this.code,
      message: this.message,
      status: this.status,
    }
    if (this.details !== undefined) {
      result.details = this.details
    }
    return result
  }
}

const ERROR_CODES: readonly string[] = [
  "VALIDATION_ERROR",
  "EMAIL_ALREADY_REGISTERED",
  "INVALID_CREDENTIALS",
  "AUTH_REQUIRED",
  "RATE_LIMITED",
  "TABLE_NOT_FOUND",
  "ROW_NOT_FOUND",
  "CONFLICT",
  "DATABASE_UNAVAILABLE",
  "INTERNAL_ERROR",
]

const isErrorCode = (value: unknown): value is ErrorCode =>
  typeof value === "string" && ERROR_CODES.includes(value)

const isClientErrorStatus = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 400 &&
  value <= 599

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false
  }
  return Object.getPrototypeOf(value) === Object.prototype
}

const looksLikeAppError = (error: unknown): error is AppErrorContract => {
  if (typeof error !== "object" || error === null) {
    return false
  }

  const candidate = error as Record<string, unknown>

  if (!isErrorCode(candidate["code"])) {
    return false
  }
  if (typeof candidate["message"] !== "string") {
    return false
  }
  if (!isClientErrorStatus(candidate["status"])) {
    return false
  }

  const details = candidate["details"]
  if (details !== undefined && !isRecord(details)) {
    return false
  }

  return true
}

export function toPublicError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error
  }

  if (looksLikeAppError(error)) {
    return new AppError(error.code, error.message, error.status, error.details)
  }

  return new AppError("INTERNAL_ERROR", "An unexpected error occurred", 500)
}

export function isAppError(error: unknown): error is AppErrorContract {
  if (error instanceof AppError) {
    return true
  }

  return looksLikeAppError(error)
}

/** Log-safe summary of an error: never the raw object, never credentials. */
export interface LoggedError {
  name: string
  message: string
  code?: string
  stack?: string
  cause?: LoggedError
}

const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@/]*@/gi
const MAX_CAUSE_DEPTH = 3

function scrubCredentials(text: string): string {
  return text.replace(URL_CREDENTIALS, "$1:***@")
}

/**
 * Summarise an unexpected error for server-side logs. Only the name,
 * message, string code (SQLSTATE or Node error code), stack, and cause chain
 * are kept; driver fields such as `detail` (which can carry row values) are
 * deliberately dropped, and URL credentials are masked.
 */
export function describeErrorForLog(error: unknown, depth = 0): LoggedError {
  if (!(error instanceof Error)) {
    return { name: typeof error, message: scrubCredentials(String(error)) }
  }
  const summary: LoggedError = {
    name: error.name,
    message: scrubCredentials(error.message),
  }
  const code = (error as { code?: unknown }).code
  if (typeof code === "string") {
    summary.code = code
  }
  if (typeof error.stack === "string") {
    summary.stack = scrubCredentials(error.stack)
  }
  if (error.cause !== undefined && depth < MAX_CAUSE_DEPTH) {
    summary.cause = describeErrorForLog(error.cause, depth + 1)
  }
  return summary
}
