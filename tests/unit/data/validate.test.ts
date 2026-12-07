import { describe, expect, it } from "vitest"

import { isJsonValue, isPlainObject } from "../../../src/data/index.js"

class Point {
  x = 1
}

function nullProto(fields: Record<string, unknown>): object {
  return Object.assign(Object.create(null) as object, fields)
}

describe("isJsonValue arrays", () => {
  it.each([
    ["NaN first", [Number.NaN]],
    ["a function first", [() => 1]],
    ["Infinity first, valid after", [Number.POSITIVE_INFINITY, 1, "a"]],
    ["undefined first", [undefined, 2]],
    ["a bigint nested in an array", [1, [10n]]],
    ["a Date inside an object inside an array", [{ when: new Date(0) }]],
  ])("rejects %s", (_label, value) => {
    expect(isJsonValue(value)).toBe(false)
  })

  it("accepts arrays of JSON values, nested", () => {
    expect(isJsonValue([0, "a", true, null, [1, { b: [2] }]])).toBe(true)
  })
})

describe("plain objects", () => {
  it("accepts null-prototype objects", () => {
    const value = nullProto({ a: 1, b: [true] })
    expect(isPlainObject(value)).toBe(true)
    expect(isJsonValue(value)).toBe(true)
  })

  it.each([
    ["a class instance", new Point()],
    ["a Map", new Map([["a", 1]])],
    ["an object inheriting from another", Object.create({ inherited: 1 })],
  ])("rejects %s", (_label, value) => {
    expect(isPlainObject(value)).toBe(false)
    expect(isJsonValue(value)).toBe(false)
    expect(isJsonValue([value])).toBe(false)
  })
})
