import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:https"
import { Buffer } from "node:buffer"
import process from "node:process"
import { URL, URLSearchParams } from "node:url"
const { AbortSignal, fetch } = globalThis

const env = process.env
const origin = new URL(env.PUBLIC_ORIGIN)
const api = new URL(env.MICROJBASE_ORIGIN)
if (
  origin.protocol !== "https:" ||
  env.PUBLIC_ORIGIN !== origin.origin ||
  env.MICROJBASE_ORIGIN !== api.origin ||
  !(
    api.protocol === "https:" ||
    (api.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(api.hostname))
  )
) {
  throw new Error(
    "Use an HTTPS public origin and HTTPS or loopback HTTP for microJBase",
  )
}
const key = readFileSync(env.SESSION_KEY_FILE)
if (key.length !== 32)
  throw new Error("Session key file must contain 32 random bytes")
const cookie = "__Host-authcheck"
const flags = "; Path=/; Secure; HttpOnly; SameSite=Lax"
const lifetime = 8 * 3600

function seal(token) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from(origin.origin))
  const ciphertext = Buffer.concat([
    cipher.update(
      JSON.stringify({ token, until: Date.now() + lifetime * 1000 }),
    ),
    cipher.final(),
  ])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64url",
  )
}
function unseal(header = "") {
  const value = header
    .split(/;\s*/)
    .find((entry) => entry.startsWith(cookie + "="))
    ?.slice(cookie.length + 1)
  if (!value || value.length > 512) return null
  try {
    const bytes = Buffer.from(value, "base64url")
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12))
    cipher.setAAD(Buffer.from(origin.origin))
    cipher.setAuthTag(bytes.subarray(12, 28))
    const data = JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString(),
    )
    return data.until > Date.now() && /^[A-Za-z0-9_-]{43}$/.test(data.token)
      ? data.token
      : null
  } catch {
    return null
  }
}
const escape = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
const login = `<form action="/login" method="post"><label>Email<input type="email" name="email" autocomplete="username" required></label><label>Password<input type="password" name="password" autocomplete="current-password" required></label><button>Sign in</button></form>`
function page(res, status, title, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
  res.end(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · microJBase</title><style>html{color-scheme:light;background:#eaf2ec;color:#142f26;font:1rem/1.5 system-ui}main{max-width:25rem;margin:12vh auto;padding:2rem;background:#fff;border:1px solid #bdd0c3;border-radius:1rem}h1{line-height:1.1}label,input{display:block}input,button{font:inherit;padding:.7rem;border-radius:.35rem}input{width:100%;box-sizing:border-box;margin:.3rem 0 1rem;border:1px solid #819889}button{background:#175741;color:white;border:0;cursor:pointer}</style><main><small>microJBase</small><h1>${title}</h1>${body}</main></html>`,
  )
}
function home(res) {
  res.writeHead(303, { Location: "/" })
  res.end()
}
function upstream(path, token, body) {
  return fetch(new URL("/v1/auth/" + path, api), {
    method: path === "me" ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}
const unavailable = (res) =>
  page(
    res,
    503,
    "Login service unavailable",
    "<p>Please try again shortly.</p><a href='/'>Return to account</a>",
  )
const server = createServer(
  {
    cert: readFileSync(env.TLS_CERT_FILE),
    key: readFileSync(env.TLS_KEY_FILE),
    minVersion: "TLSv1.2",
    requestTimeout: 15000,
    headersTimeout: 10000,
  },
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    )
    res.setHeader("Strict-Transport-Security", "max-age=31536000")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("X-Content-Type-Options", "nosniff")
    const clear = () =>
      res.setHeader("Set-Cookie", cookie + "=" + flags + "; Max-Age=0")
    try {
      if (req.headers.host !== origin.host)
        return page(res, 421, "Unknown host", "")
      const token = unseal(req.headers.cookie)
      if (req.method === "GET" && req.url === "/") {
        if (!token) return page(res, 200, "Sign in", login)
        const result = await upstream("me", token)
        if (result.status === 401) {
          clear()
          return home(res)
        }
        if (!result.ok) return unavailable(res)
        const { data } = await result.json()
        return page(
          res,
          200,
          "Your account",
          `<p>Signed in as <strong>${escape(data.email)}</strong>.</p><form action="/logout" method="post"><button>Sign out</button></form>`,
        )
      }
      if (req.method !== "POST" || !["/login", "/logout"].includes(req.url))
        return page(res, 404, "Page unavailable", "")
      if (req.headers.origin !== origin.origin)
        return page(res, 403, "Request denied", "")
      if (req.url === "/logout") {
        if (token) {
          const result = await upstream("logout", token)
          if (!result.ok && result.status !== 401) return unavailable(res)
        }
        clear()
        return home(res)
      }
      if (
        req.headers["content-type"]?.split(";")[0] !==
        "application/x-www-form-urlencoded"
      )
        return page(res, 415, "Unsupported form", "")
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 4096) return page(res, 413, "Form too large", "")
        chunks.push(chunk)
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString())
      const result = await upstream("login", null, {
        email: form.get("email"),
        password: form.get("password"),
      })
      if (result.status === 401 || result.status === 400)
        return page(
          res,
          401,
          "Sign in",
          "<p>Email or password was incorrect.</p>" + login,
        )
      if (result.status === 429)
        return page(res, 429, "Too many attempts", "<p>Try again later.</p>")
      if (!result.ok) return unavailable(res)
      const { data } = await result.json()
      if (
        typeof data?.token !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(data.token)
      )
        return unavailable(res)
      res.setHeader(
        "Set-Cookie",
        cookie + "=" + seal(data.token) + flags + "; Max-Age=" + lifetime,
      )
      home(res)
    } catch {
      if (!res.headersSent) unavailable(res)
      else res.end()
    }
  },
)
server.listen(Number(env.PORT ?? 8443), env.HOST ?? "127.0.0.1", () =>
  process.stdout.write("Auth check ready\n"),
)
process.on("SIGTERM", () => server.close())
