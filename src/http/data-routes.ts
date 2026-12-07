// Authenticated data CRUD HTTP routes for microJBase v0.1.
//
// Implements /v1/data/:table, /v1/data/:table/:id as specified in
// docs/api-spec.md. All routes parse the bearer token, authenticate via
// AuthService, build an identity, and call the existing DataService.

import { createHash } from "node:crypto"

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify"

import type { AuthService } from "../contracts/index.js"
import type { DataService } from "../data/index.js"

import { AppError } from "../core/index.js"

import { extractBearerToken } from "./bearer.js"
import type { InMemoryRateLimiter } from "./rate-limiter.js"
import { sendAppError, sendList, sendSuccess } from "./responses.js"

interface DataRouteDependencies {
  applicationAccess?: import("../application-access.js").ApplicationAccess
  authService: AuthService
  dataService: DataService
  /**
   * Limits the shared-mode credential and administration endpoints
   * (authorize, redeem, session exchange, member and exposure changes).
   * Scoped CRUD is not limited.
   */
  appRateLimits?: AppRateLimits
}

/**
 * Shared-mode handoffs arrive through gateways and app backends, so many
 * users share one client address. The working limit is therefore keyed on
 * the app and the presented credential (a digest, never the raw value): one
 * session, token or code gets `perCredential` attempts. `perClient` is a far
 * higher per-address ceiling that still bounds a flood of invalid
 * credentials, each of which would otherwise get its own bucket.
 */
export interface AppRateLimits {
  perCredential: InMemoryRateLimiter
  perClient: InMemoryRateLimiter
}

function credentialKey(authorization: string | string[] | undefined): string {
  const value = Array.isArray(authorization)
    ? authorization.join("\n")
    : (authorization ?? "")
  return createHash("sha256").update(value, "utf8").digest("base64url")
}

export async function registerDataRoutes(
  app: FastifyInstance,
  deps: DataRouteDependencies,
): Promise<void> {
  const access = deps.applicationAccess
  const path = access ? "/v1/apps/:app/data/:table" : "/v1/data/:table"
  async function run<T>(
    request: FastifyRequest,
    operation: (
      service: DataService,
      identity: { userId: string },
    ) => Promise<T>,
  ) {
    const token = extractBearerToken(request.headers.authorization)
    const { app: appId, table } = request.params as {
      app: string
      table: string
    }
    if (access) return access.run(appId, token, table, operation)
    return operation(
      deps.dataService,
      await authenticate(token, deps.authService),
    )
  }
  /** Sends 429 and returns true when the caller is over the limit. */
  function rateLimited(
    request: FastifyRequest,
    reply: FastifyReply,
    endpoint: string,
  ): boolean {
    const limits = deps.appRateLimits
    if (limits === undefined) return false
    const { app: appId } = request.params as { app: string }
    const perCredential = limits.perCredential.check(
      `apps:${endpoint}:${appId}:${credentialKey(request.headers.authorization)}`,
    )
    const limit = perCredential.allowed
      ? limits.perClient.check(`apps:${endpoint}:${request.ip}`)
      : perCredential
    if (limit.allowed) return false
    void sendAppError(
      reply.header("Retry-After", String(limit.retryAfterSeconds)),
      new AppError("RATE_LIMITED", "Rate limit exceeded", 429),
    )
    return true
  }
  if (access) {
    app.get("/v1/apps/:app/admin/schema", async (request, reply) => {
      try {
        const { app: appId } = request.params as { app: string }
        return sendSuccess(
          reply,
          200,
          await access.catalogue(
            appId,
            extractBearerToken(request.headers.authorization),
          ),
        )
      } catch (error) {
        return sendAppError(reply, error)
      }
    })
    app.route({
      method: ["PUT", "DELETE"],
      url: "/v1/apps/:app/admin/exposures/:alias",
      handler: async (request, reply) => {
        if (rateLimited(request, reply, "exposures")) return reply
        try {
          const { app: appId, alias } = request.params as {
            app: string
            alias: string
          }
          await access.visibility(
            appId,
            extractBearerToken(request.headers.authorization),
            alias,
            request.method === "PUT",
          )
          return reply.status(204).send()
        } catch (error) {
          return sendAppError(reply, error)
        }
      },
    })
    for (const action of ["authorize", "redeem"] as const) {
      app.post(`/v1/apps/:app/${action}`, async (request, reply) => {
        if (rateLimited(request, reply, action)) return reply
        try {
          const { app: appId } = request.params as { app: string }
          const value = await access.handoff(
            appId,
            extractBearerToken(request.headers.authorization),
            request.body,
            action === "redeem",
          )
          return sendSuccess(
            reply,
            201,
            action === "redeem" ? { token: value } : { code: value },
          )
        } catch (error) {
          return sendAppError(reply, error)
        }
      })
    }
    app.route({
      method: ["PUT", "DELETE"],
      url: "/v1/apps/:app/admin/members/:user",
      handler: async (request, reply) => {
        if (rateLimited(request, reply, "members")) return reply
        try {
          const { app: appId, user } = request.params as {
            app: string
            user: string
          }
          await access.setMember(
            appId,
            extractBearerToken(request.headers.authorization),
            user,
            request.method === "PUT",
          )
          return reply.status(204).send()
        } catch (error) {
          return sendAppError(reply, error)
        }
      },
    })
    app.post("/v1/apps/:app/session", async (request, reply) => {
      if (rateLimited(request, reply, "session")) return reply
      try {
        const { app: appId } = request.params as { app: string }
        const token = await access.exchange(
          appId,
          extractBearerToken(request.headers.authorization),
        )
        return sendSuccess(reply, 201, { token })
      } catch (error) {
        return sendAppError(reply, error)
      }
    })
  }

  app.get(path, async (request, reply) => {
    try {
      const { table } = request.params as { table: string }
      const query = request.query as {
        limit?: unknown
        offset?: unknown
      }

      const listInput: {
        tableAlias: string
        limit?: number
        offset?: number
      } = {
        tableAlias: table,
      }
      if (query.limit !== undefined) {
        listInput.limit = Number(query.limit)
      }
      if (query.offset !== undefined) {
        listInput.offset = Number(query.offset)
      }

      const page = await run(request, (service, identity) =>
        service.list({ ...listInput, identity }),
      )

      return sendList(reply, page.items, {
        limit: page.limit,
        offset: page.offset,
      })
    } catch (error: unknown) {
      return sendAppError(reply, error)
    }
  })

  app.get(`${path}/:id`, async (request, reply) => {
    try {
      const { table, id } = request.params as { table: string; id: string }

      const row = await run(request, (service, identity) =>
        service.get({
          identity,
          tableAlias: table,
          id,
        }),
      )

      return sendSuccess(reply, 200, row)
    } catch (error: unknown) {
      return sendAppError(reply, error)
    }
  })

  app.post(path, async (request, reply) => {
    try {
      const { table } = request.params as { table: string }

      const row = await run(request, (service, identity) =>
        service.create({
          identity,
          tableAlias: table,
          values: request.body,
        }),
      )

      return sendSuccess(reply, 201, row)
    } catch (error: unknown) {
      return sendAppError(reply, error)
    }
  })

  app.patch(`${path}/:id`, async (request, reply) => {
    try {
      const { table, id } = request.params as { table: string; id: string }

      const row = await run(request, (service, identity) =>
        service.update({
          identity,
          tableAlias: table,
          id,
          values: request.body,
        }),
      )

      return sendSuccess(reply, 200, row)
    } catch (error: unknown) {
      return sendAppError(reply, error)
    }
  })

  app.delete(`${path}/:id`, async (request, reply) => {
    try {
      const { table, id } = request.params as { table: string; id: string }

      await run(request, (service, identity) =>
        service.delete({
          identity,
          tableAlias: table,
          id,
        }),
      )

      return reply.status(204).send()
    } catch (error: unknown) {
      return sendAppError(reply, error)
    }
  })
}

async function authenticate(
  token: string | null,
  authService: AuthService,
): Promise<{ userId: string }> {
  if (token === null) {
    throw new AppError("AUTH_REQUIRED", "Authentication required", 401)
  }

  const user = await authService.authenticate(token)
  return { userId: user.id }
}
