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

const APP_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
const auth = (token: string) => ({ authorization: `Bearer ${token}` })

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
    "%s %s allows one credential 30 requests a minute, then 429",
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

  it("does not share one budget between users behind the same gateway address", async () => {
    // 100 users exchanging through one gateway IP: well past the old
    // 30-per-IP cap, all allowed.
    for (let user = 0; user < 100; user += 1) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/apps/${APP}/session`,
        headers: auth(`user-${user}`),
      })
      expect(response.statusCode).toBe(201)
    }
  })

  it("keeps a separate budget for the same credential in another app", async () => {
    for (let i = 0; i < 30; i += 1) {
      await app.inject({
        method: "POST",
        url: `/v1/apps/${APP}/session`,
        headers,
      })
    }
    const sameApp = await app.inject({
      method: "POST",
      url: `/v1/apps/${APP}/session`,
      headers,
    })
    const otherApp = await app.inject({
      method: "POST",
      url: `/v1/apps/${APP_2}/session`,
      headers,
    })
    expect(sameApp.statusCode).toBe(429)
    expect(otherApp.statusCode).toBe(201)
  })

  it("caps one client address at 600 requests a minute across credentials", async () => {
    for (let i = 0; i < 600; i += 1) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/apps/${APP}/session`,
        headers: auth(`flood-${i}`),
      })
      expect(response.statusCode).toBe(201)
    }
    const limited = await app.inject({
      method: "POST",
      url: `/v1/apps/${APP}/session`,
      headers: auth("flood-next"),
    })
    expect(limited.statusCode).toBe(429)
    // Another address is unaffected.
    const elsewhere = await app.inject({
      method: "POST",
      url: `/v1/apps/${APP}/session`,
      headers: auth("flood-next"),
      remoteAddress: "10.0.0.9",
    })
    expect(elsewhere.statusCode).toBe(201)
  })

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
