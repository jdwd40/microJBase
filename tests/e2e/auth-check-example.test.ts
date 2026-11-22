import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import https from "node:https"
import { tmpdir } from "node:os"
import path from "node:path"
import { beforeAll, afterAll, expect, it } from "vitest"
import { registerUser } from "./helpers/http.js"
import {
  startE2EFile,
  stopE2EFile,
  type E2EContext,
} from "./helpers/lifecycle.js"
import { allocatePort, startE2EServer } from "./helpers/server.js"

let ctx: E2EContext
let child: ChildProcess
let port: number
let origin: string
const tmp = mkdtempSync(path.join(tmpdir(), "auth-check-"))
const cert = path.join(tmp, "cert.pem")
const key = path.join(tmp, "key.pem")
const session = path.join(tmp, "session.key")
const email = "demo@example.test"
const password = randomBytes(24).toString("hex")
async function start() {
  child = spawn(process.execPath, ["examples/auth-check/server.mjs"], {
    env: {
      ...process.env,
      PORT: String(port),
      PUBLIC_ORIGIN: origin,
      MICROJBASE_ORIGIN: ctx.server.baseUrl,
      TLS_CERT_FILE: cert,
      TLS_KEY_FILE: key,
      SESSION_KEY_FILE: session,
    },
  })
  await Promise.race([
    once(child.stdout!, "data"),
    once(child, "exit").then(() => {
      throw Error("Demo exited before readiness")
    }),
  ])
}
async function stop() {
  if (!child || child.exitCode !== null) return
  const done = once(child, "exit")
  child.kill("SIGTERM")
  await done
}
function send(
  route: string,
  method = "GET",
  cookie = "",
  form = "",
  requestOrigin = origin,
) {
  return new Promise<{ status: number; cookie: string; body: string }>(
    (resolve, reject) => {
      const request = https.request(
        origin + route,
        {
          method,
          ca: readFileSync(cert),
          agent: false,
          headers: {
            Origin: requestOrigin,
            Cookie: cookie,
            "Content-Type": "application/x-www-form-urlencoded",
          },
        },
        (response) => {
          let body = ""
          response.setEncoding("utf8")
          response.on("data", (chunk) => {
            body += chunk
          })
          response.on("end", () =>
            resolve({
              status: response.statusCode!,
              cookie: response.headers["set-cookie"]?.[0] ?? "",
              body,
            }),
          )
        },
      )
      request.on("error", reject)
      request.end(form)
    },
  )
}
beforeAll(async () => {
  ctx = await startE2EFile()
  await registerUser(ctx.api, email, password)
  port = await allocatePort()
  origin = "https://127.0.0.1:" + port
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  )
  writeFileSync(session, randomBytes(32), { mode: 0o600 })
  await start()
})
afterAll(async () => {
  try {
    await stop()
    if (ctx) await stopE2EFile(ctx)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
it("authenticates over verified TLS, retains identity across restart and revokes the session on logout", async () => {
  expect((await send("/")).body).toContain("Sign in")
  const form = new URLSearchParams({ email, password }).toString()
  expect(
    (await send("/login", "POST", "", form, "https://other.example")).status,
  ).toBe(403)
  expect(
    (
      await send(
        "/login",
        "POST",
        "",
        "email=demo%40example.test&password=wrong",
      )
    ).status,
  ).toBe(401)
  const login = await send("/login", "POST", "", form)
  expect(login.status).toBe(303)
  expect(login.cookie).toMatch(
    /^__Host-authcheck=.*; Path=\/; Secure; HttpOnly; SameSite=Lax/,
  )
  const cookie = login.cookie.split(";")[0]!
  await stop()
  await start()
  expect((await send("/", "GET", cookie)).body).toContain(email)
  expect(
    (await send("/logout", "POST", cookie, "", "https://other.example")).status,
  ).toBe(403)
  const logout = await send("/logout", "POST", cookie)
  expect(logout.cookie).toContain("Max-Age=0")
  expect((await send("/", "GET", cookie)).status).toBe(303)
})

it("withholds the account while microJBase is offline and restores access after reconnection", async () => {
  const form = new URLSearchParams({ email, password }).toString()
  const login = await send("/login", "POST", "", form)
  expect(login.status).toBe(303)
  const cookie = login.cookie.split(";")[0]!
  await ctx.server.stop()
  const unavailable = await send("/", "GET", cookie)
  expect(unavailable.status).toBe(503)
  expect(unavailable.body).not.toContain(email)
  ctx.server = await startE2EServer()
  // The E2E helper assigns a new upstream port at every launch.
  await stop()
  await start()
  expect((await send("/", "GET", cookie)).body).toContain(email)
})
