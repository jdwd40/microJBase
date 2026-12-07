// Bearer token parsing helper for microJBase v0.1.
//
// Strict parsing: only `Authorization: Bearer <token>` is accepted.
// Malformed or missing headers return null; the caller maps this to
// 401 AUTH_REQUIRED. Raw tokens are never logged or persisted.

const BEARER_PREFIX = "Bearer "
const BEARER_PREFIX_LOWER = "bearer "

/**
 * Extract a raw token from an Authorization header value.
 * Returns null if the header is missing, malformed, or not Bearer.
 */
export function extractBearerToken(
  header: string | string[] | undefined,
): string | null {
  // Multiple Authorization headers are invalid.
  const raw = Array.isArray(header)
    ? header.length === 1
      ? header[0]
      : undefined
    : header
  const value = raw?.trim()
  if (!value) {
    return null
  }

  // Must be exactly `Bearer <token>`; be case-sensitive except for the
  // leading `Bearer` word, which we accept in either casing per RFC 9110.
  if (
    !value.startsWith(BEARER_PREFIX) &&
    !value.startsWith(BEARER_PREFIX_LOWER)
  ) {
    return null
  }

  // Both prefixes are 7 characters, and `value` is trimmed, so a value that
  // starts with "Bearer " always has a non-empty token after the prefix.
  return value.slice(BEARER_PREFIX.length).trim()
}
