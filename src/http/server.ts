// Fastify HTTP server factory for microJBase v0.1.
//
// Builds a configured Fastify instance with request IDs, body-size limits,
// secret-safe logging, route registration, and safe error mapping.

import { randomBytes } from "node:crypto"

import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from "fastify"

import type { AuthService } from "../contracts/index.js"
import { describeErrorForLog } from "../core/index.js"
import type { DataService } from "../data/index.js"
import type { Pool } from "../database/index.js"

import { type AdminDependencies, registerAdminRoutes } from "./admin-routes.js"
import { registerAdminUi } from "./admin-ui.js"
import { registerAuthRoutes } from "./auth-routes.js"
import { registerDataRoutes } from "./data-routes.js"
import { registerHealthRoute } from "./health.js"
import { InMemoryRateLimiter } from "./rate-limiter.js"

export interface ServerConfig {
  /**
   * If true, exactly one reverse-proxy hop is trusted for the client IP: the
   * address the nearest proxy appended to X-Forwarded-For. Anything further
   * left in that header is client-supplied and ignored. Default false.
   */
  trustProxy?: boolean
  /** Maximum request body size in bytes. Default 1 MiB. */
  maxBodyBytes?: number
  /** Pino log level. Default 'info'. */
  logLevel?: string
  /**
   * Whether to disable request logging. Tests can set this true to avoid
   * verbose output; production keeps it false.
   */
  disableRequestLogging?: boolean
}

export interface ServerDependencies {
  applicationAccess?: import("../application-access.js").ApplicationAccess
  authService: AuthService
  dataService: DataService
  pool?: Pool
  /**
   * Composed admin-lane surface. Present only when both admin settings are
   * configured (D-012); when absent the /v1/admin route tree is not
   * registered at all and those paths fall through to the 404 handler. The
   * rate limiter is owned by the server so the instance is per-process.
   */
  admin?: Omit<AdminDependencies, "rateLimiter">
}

/**
 * True for request paths under /v1/auth/ or /v1/admin/ (and the bare
 * prefixes) and the management UI shell under /admin. All of them require
 * Cache-Control: no-store on every response, including Fastify pre-route
 * failures that never reach a handler. The
 * query string is stripped first: request.url includes it, and an admin
 * path with a query (?x=1) is still an admin-tree path.
 */
function isNoStorePath(url: string): boolean {
  const path = url.split("?")[0] ?? ""
  return (
    path.startsWith("/v1/apps/") ||
    path === "/v1/auth" ||
    path.startsWith("/v1/auth/") ||
    path === "/v1/admin" ||
    path.startsWith("/v1/admin/") ||
    path === "/admin" ||
    path.startsWith("/admin/")
  )
}

/**
 * Trust decision for X-Forwarded-For: hop 0 is the directly connected peer
 * (the reverse proxy). Trusting only that hop makes request.ip the address
 * the proxy itself appended, never an earlier client-supplied entry.
 */
function trustNearestHopOnly(_address: string, hop: number): boolean {
  return hop === 0
}

export async function buildServer(
  deps: ServerDependencies,
  config: ServerConfig = {},
): Promise<FastifyInstance> {
  const opts: FastifyServerOptions = {
    logger: {
      level: config.logLevel ?? "info",
    },
    // One trusted hop, not `true`: Fastify's `true` trusts every hop and
    // resolves request.ip to the LEFTMOST X-Forwarded-For entry, which a
    // client controls whenever the proxy appends to the header (nginx's
    // $proxy_add_x_forwarded_for). That would let a caller pick its own
    // rate-limit bucket. One hop takes the entry the proxy itself added.
    trustProxy: config.trustProxy === true ? trustNearestHopOnly : false,
    bodyLimit: config.maxBodyBytes ?? 1_048_576,
    requestIdHeader: false,
    genReqId: () => randomBytes(16).toString("hex"),
    disableRequestLogging: config.disableRequestLogging ?? false,
    exposeHeadRoutes: false,
  }

  const app = Fastify(opts)

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", reply.request.id)
    // api-spec requires Cache-Control: no-store on every auth response; the
    // admin tree (V02-16) requires the same, including Fastify pre-route
    // failures (malformed JSON, oversized or empty bodies) that never reach
    // the route handlers.
    if (isNoStorePath(request.url)) {
      reply.header("cache-control", "no-store")
    }
    return payload
  })

  app.setErrorHandler((error: FastifyError, request, reply) => {
    // Fastify validation errors (malformed params/query/body) become
    // VALIDATION_ERROR in the microJBase envelope.
    if (error.validation) {
      return reply.status(400).send({
        data: null,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
        },
      })
    }

    // Oversized body is signalled by Fastify as a 413 with code FST_ERR_CTP_BODY_TOO_LARGE.
    if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.status(413).send({
        data: null,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request body too large",
        },
      })
    }

    // Malformed JSON is signalled by Fastify as a 400 with code FST_ERR_CTP_INVALID_MEDIA_TYPE
    // or by the JSON parser as statusCode 400.
    const message = error.message.toLowerCase()
    if (
      error.statusCode === 400 &&
      (message.includes("json") ||
        message.includes("unexpected token") ||
        message.includes("body"))
    ) {
      return reply.status(400).send({
        data: null,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
        },
      })
    }

    // A body in a content type with no registered parser (anything but
    // JSON) is the client's error, not a server fault. Same envelope code as
    // the oversized-body case; Fastify's own message is not exposed.
    if (error.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.status(415).send({
        data: null,
        error: {
          code: "VALIDATION_ERROR",
          message: "Unsupported media type; use application/json",
        },
      })
    }

    // Unmapped Fastify errors must not
    // leak Fastify's status or message into the public envelope; unexpected
    // failures are always 500 INTERNAL_ERROR. The cause is logged here
    // because the envelope deliberately hides it.
    request.log.error(
      { error: describeErrorForLog(error), code: "INTERNAL_ERROR" },
      "Request failed",
    )
    return reply.status(500).send({
      data: null,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    })
  })

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      data: null,
      error: {
        code: "TABLE_NOT_FOUND",
        message: "Resource not found",
      },
    })
  })

  await registerRoutes(app, deps)

  return app
}

function registerRoutes(
  app: FastifyInstance,
  deps: ServerDependencies,
): Promise<void> {
  const rateLimiter = new InMemoryRateLimiter()
  const promises: Promise<void>[] = []

  if (deps.pool !== undefined) {
    promises.push(registerHealthRoute(app, { pool: deps.pool }))
  }

  promises.push(
    registerAuthRoutes(app, {
      authService: deps.authService,
      rateLimiter,
    }),
  )

  promises.push(
    registerDataRoutes(app, {
      authService: deps.authService,
      dataService: deps.dataService,
      ...(deps.applicationAccess
        ? {
            applicationAccess: deps.applicationAccess,
            // Own limiters: shared-mode handoffs are never coupled to the
            // global login/register budget. See AppRateLimits.
            appRateLimits: {
              perCredential: new InMemoryRateLimiter({
                attemptsPerWindow: 30,
                windowMs: 60_000,
                maxEntries: 50_000,
              }),
              perClient: new InMemoryRateLimiter({
                attemptsPerWindow: 600,
                windowMs: 60_000,
              }),
            },
          }
        : {}),
    }),
  )

  if (deps.admin !== undefined) {
    // Separate bounded limiter instance for the admin tree: admin traffic is
    // never counted against (nor starved by) the auth limiter and vice
    // versa.
    const adminRateLimiter = new InMemoryRateLimiter({
      attemptsPerWindow: 30,
      windowMs: 60_000,
    })
    promises.push(
      registerAdminRoutes(app, {
        ...deps.admin,
        rateLimiter: adminRateLimiter,
      }),
    )
    // The management UI shell ships with the same process and exists only
    // alongside the admin lane it speaks to (D-012).
    promises.push(registerAdminUi(app))
  }

  return Promise.all(promises).then(() => undefined)
}
