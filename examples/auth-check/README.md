# Auth Check

A small first-party web app for testing an existing microJBase account. Sign
in, view the verified account email and sign out. It only calls the login,
me and logout endpoints. It accepts any valid global account and grants no
application data access. Run it only on a hostname you control.

## Run on a public hostname

Use a Linux host running Node 22.13 or newer. Point an A record (and an AAAA
record only if IPv6 works) at its public address. Provision an automatically
renewed TLS certificate covering that hostname. Choose a free address and
port reachable through your VPS firewall. This example serves TLS directly.
If nginx already owns port 443 on this address, use a dedicated address or
choose a different public TLS port and include it in PUBLIC_ORIGIN.

Place the example under /opt/microjbase/app/examples/auth-check. Create
/etc/auth-check owned by root with mode 0700. Provide fullchain.pem and
privkey.pem there as links to the certificate manager's current files. To
create the session key once, run the following in a root shell:

```sh
(umask 077; set -C; openssl rand 32 > /etc/auth-check/session.key)
```

Keep that file across restarts. Replacing it signs all demo users out locally.
Keep it and both TLS files outside the checkout. The systemd service reads
private files through its credential directory. Set /etc/auth-check/config:

```ini
PUBLIC_ORIGIN=https://auth.example.com
MICROJBASE_ORIGIN=http://127.0.0.1:3000
HOST=0.0.0.0
PORT=443
```

Replace auth.example.com with the certificate hostname. For a remote
microJBase server, use its verified HTTPS origin. Keep PostgreSQL private.
The app requires no database password, schema-admin token or additional
npm packages. All upstream login attempts share the gateway's IP quota.

```sh
sudo install -m 0644 /opt/microjbase/app/examples/auth-check/auth-check.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now auth-check
```

Adjust ExecStart if Node lives outside /usr/bin. Configure the certificate
renewal deploy hook to restart auth-check after successful renewal. Verify
the deployed site from outside the VPS network, such as a phone on mobile
data. Sign in with a dedicated test account, refresh the account page, then
sign out and refresh again.

## Session behaviour

The app seals the microJBase bearer into an authenticated encrypted,
host-only Secure/HttpOnly cookie. The cookie lasts at most eight hours.
Every protected page checks the live microJBase session. Login and logout
require the configured origin. If the upstream is down, the page returns
503 and preserves the cookie so the user can retry. A successful logout
revokes the microJBase session before clearing the cookie.

## Reproduce the end-to-end test

Use the project's disposable E2E database setup and OpenSSL. From the root:

```sh
npm run build
npm run test:e2e -- tests/e2e/auth-check-example.test.ts
```

The test creates a temporary TLS certificate, verifies it on the client,
and uses a real API process and PostgreSQL database with a disposable user.
