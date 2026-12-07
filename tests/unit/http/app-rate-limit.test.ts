import type { FastifyInstance } from "fastify"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ApplicationAccess } from "../../../src/application-access.js"
import { buildServer } from "../../../src/http/index.js"
import { serviceSpies } from "./service-spies.js"

const APP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const headers = { authorization: "Bearer t" }

function fakeAccess() {
  return {
    exchange: vi.fn().mockResolvedValue("app-token"),
    handoff: vi.fn().mockResolvedValue("code"),
    setMember: vi.fn().mockResolvedValue(undefined),
    catalogue: vi.fn().mockResolvedValue([]),
    visibility: vi.fn().mockResolvedValue(undefined),
    run: vi.fn().mockResolvedValue({ items: [], limit: 50, offset: 0 }),
  }
}

describe("shared-mode rate limiting", () => {
  let app: FastifyInstance
  let access: ReturnType<typeof fakeAccess>

  beforeEach(async () => {
    access = fakeAccess()
    app = await buildServer(
      {
        ...serviceSpies(),
        applicationAccess: access as unknown as ApplicationAccess,
      },
      { disableRequestLogging: true },
    )
  })
  afterEach(async () => {
    await app.close()
  })

  it.each([
    ["POST", `/v1/apps/${APP}/session`, 201],
    ["POST", `/v1/apps/${APP}/authorize`, 201],
    ["POST", `/v1/apps/${APP}/redeem`, 201],
    ["PUT", `/v1/apps/${APP}/admin/members/${USER}`, 204],
    ["DELETE", `/v1/apps/${APP}/admin/exposures/todos`, 204],
  ] as const)(
    "%s %s returns 429 after 30 requests a minute",
    async (method, url, ok) => {
      for (let i = 0; i < 30; i += 1) {
        const response = await app.inject({ method, url, headers, payload: {} })
        expect(response.statusCode).toBe(ok)
      }
      const limited = await app.inject({ method, url, headers, payload: {} })
      expect(limited.statusCode).toBe(429)
      expect(limited.headers["retry-after"]).toMatch(/^\d+$/)
      expect(limited.json()).toMatchObject({
        data: null,
        error: { code: "RATE_LIMITED" },
      })
    },
  )

  it("counts each endpoint separately and does not limit scoped CRUD", async () => {
    for (let i = 0; i < 30; i += 1) {
      await app.inject({
        method: "POST",
        url: `/v1/apps/${APP}/session`,
        headers,
      })
    }
    const other = await app.inject({
      method: "POST",
      url: `/v1/apps/${APP}/authorize`,
      headers,
      payload: {},
    })
    expect(other.statusCode).toBe(201)
    for (let i = 0; i < 40; i += 1) {
      const list = await app.inject({
        method: "GET",
        url: `/v1/apps/${APP}/data/todos`,
        headers,
      })
      expect(list.statusCode).toBe(200)
    }
  })
})
