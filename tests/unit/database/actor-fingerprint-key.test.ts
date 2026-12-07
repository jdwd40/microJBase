import { createHmac } from "node:crypto"

import { describe, expect, it } from "vitest"

import {
  computeActorFingerprint,
  configureActorFingerprintKey,
} from "../../../src/database/index.js"

const digestA = Buffer.alloc(32, 0xa1)
const digestB = Buffer.alloc(32, 0xb2)

describe("configureActorFingerprintKey", () => {
  it("gives the same fingerprint for the same operator digest (across restarts)", () => {
    configureActorFingerprintKey(digestA)
    const first = computeActorFingerprint("operator")
    // A restart re-derives the key from the same configured digest.
    configureActorFingerprintKey(Buffer.from(digestA))
    expect(computeActorFingerprint("operator")).toBe(first)
  })

  it("changes the fingerprint when the operator digest changes", () => {
    configureActorFingerprintKey(digestA)
    const withA = computeActorFingerprint("operator")
    configureActorFingerprintKey(digestB)
    expect(computeActorFingerprint("operator")).not.toBe(withA)
  })

  it("never keys the HMAC with the raw digest", () => {
    configureActorFingerprintKey(digestA)
    const raw = createHmac("sha256", digestA)
      .update("v1|actor|operator", "utf8")
      .digest("hex")
    expect(computeActorFingerprint("operator")).not.toBe(raw)
    expect(computeActorFingerprint("operator")).not.toContain(
      digestA.toString("hex"),
    )
  })

  it("rejects short key material", () => {
    expect(() => configureActorFingerprintKey(Buffer.alloc(16))).toThrow(
      /at least 32 bytes/,
    )
  })
})
