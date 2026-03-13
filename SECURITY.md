# Security Policy

## Intended deployment model

UniMap is designed to run **inside a trusted private LAN** alongside a UniFi Dream Machine or other UniFi OS device. It is **not** hardened for direct internet exposure. The attack surface it is designed to defend against is:

- Accidental exposure to other LAN segments (e.g. IoT VLAN)
- Browser-based attacks against users who have the dashboard open
- Credential leakage through misconfiguration

If you intend to expose UniMap beyond your home network, see the [additional hardening](#additional-hardening) section.

---

## Reporting a vulnerability

Please open a [GitHub issue](https://github.com/cameronclans/unimap/issues) marked **[SECURITY]**. For sensitive findings, include only enough detail to describe the class of vulnerability and contact me via the profile for a private channel.

---

## Security review findings & status

A full review was conducted on 2026-03-13. Below is a summary of every finding and its current status.

### CRITICAL

| # | Finding | Status |
|---|---------|--------|
| C1 | **CORS allows all origins** — any site could call the API from an authenticated browser | ✅ Fixed — CORS now restricted to `ALLOWED_ORIGINS` env var (defaults to `localhost`) |
| C2 | **SSL/TLS verification disabled by default** — Dream Machine uses a self-signed cert | ⚠️ By design — necessary for UniFi self-signed certs on LAN. A startup warning is logged. Set `UNIFI_VERIFY_SSL=true` if you add a valid cert to your controller. |
| C3 | **No startup validation of required credentials** — app would start silently with blank password | ✅ Fixed — app exits immediately at startup if `UNIFI_HOST`, `UNIFI_USERNAME`, or `UNIFI_PASSWORD` are not set |

### HIGH

| # | Finding | Status |
|---|---------|--------|
| H1 | **Missing HTTP security headers** — no CSP, X-Frame-Options, X-Content-Type-Options, etc. | ✅ Fixed — nginx now sets `X-Frame-Options`, `X-Content-Type-Options`, `X-XSS-Protection`, `Referrer-Policy`, and `Content-Security-Policy` |
| H2 | **No rate limiting** — unlimited requests to backend/controller | ✅ Fixed — nginx rate-limits `/api/` to 20 req/s per IP (burst 40) |
| H3 | **Containers ran as root** | ✅ Fixed — backend runs as `appuser (uid 1000)`; frontend uses `nginxinc/nginx-unprivileged` (non-root, port 8080) |
| H4 | **Raw exception messages returned to clients** — internal error details leaked | ✅ Fixed — all `/api/*` routes now return generic error messages; full exceptions are only logged server-side |
| H5 | **No TLS on frontend** — traffic between browser and nginx in cleartext | ⚠️ By design for LAN use. See [HTTPS setup](#enabling-https) below. |
| H6 | **Backend port bound to all interfaces** | ✅ Fixed — backend port `8000` now bound to `127.0.0.1` only in `docker-compose.yml` |

### MEDIUM

| # | Finding | Status |
|---|---------|--------|
| M1 | **No API authentication** — all `/api/*` endpoints are unauthenticated | ⚠️ Acceptable for LAN-only deployment. See [API auth](#api-authentication) below if you need it. |
| M2 | **Docker image tags not pinned to digest** | ℹ️ Minor versions are pinned (`python:3.11-slim`, `nginxinc/nginx-unprivileged:1.27-alpine`). Dependabot will surface updates. |
| M3 | **Demo file contained personal device names** | ✅ Fixed — names replaced with generic identifiers |

### LOW / INFO

| # | Finding | Status |
|---|---------|--------|
| L1 | **No dependency hash pinning** (`requirements.txt`) | ℹ️ Versions pinned; Dependabot monitors for updates weekly |
| L2 | **Inline script in `demo.html`** | ℹ️ Demo only — never served in production Docker image in a way that matters for CSP |
| L3 | **No comprehensive audit logging** | ℹ️ HTTP request/response logging added via FastAPI middleware |
| L4 | **`controller_host` leaked in `/api/config`** | ✅ Fixed — removed from config response |

---

## Configuration reference

### Credential handling

Credentials are stored **only** in environment variables on the backend container. They are never sent to the browser and never logged. Use a `.env` file (not committed to git) or Docker secrets.

```bash
cp .env.example .env
chmod 600 .env   # readable only by owner
```

### Enabling HTTPS

The simplest approach for a home lab is a **reverse proxy** in front of UniMap:

```
Internet / LAN → Caddy / Traefik / nginx (TLS termination) → UniMap :3000
```

[Caddy](https://caddyserver.com) will auto-provision a TLS certificate via Let's Encrypt or a local CA with a single config line:

```
your.domain.local {
    reverse_proxy localhost:3000
}
```

Alternatively, enable HTTPS directly in the `frontend/nginx.conf` by adding a TLS server block and mounting your certificates into the container.

### API authentication

If you need to restrict who can access the API (e.g. exposing UniMap on a semi-trusted VLAN), add a simple API-key check to the backend:

```python
# backend/main.py
from fastapi.security import APIKeyHeader
from fastapi import Security

API_KEY = os.getenv("API_KEY", "")
_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

async def require_api_key(key: str = Security(_key_header)):
    if API_KEY and key != API_KEY:
        raise HTTPException(403, "Invalid API key")
```

Then set `API_KEY=<random-secret>` in your `.env` and pass `X-API-Key: <secret>` from the frontend by adding it to the `fetch` headers in `app.js`.

### CORS

The `ALLOWED_ORIGINS` environment variable controls which browser origins may call the API. Defaults to localhost only. For a custom domain:

```
ALLOWED_ORIGINS=https://dashboard.example.com
```

**Never set `ALLOWED_ORIGINS=*` in production.**

---

## Additional hardening

For deployments beyond a home LAN:

1. **Put a TLS-terminating reverse proxy in front** (Caddy, Traefik, or nginx)
2. **Add API key authentication** (see above)
3. **Restrict network access** — place UniMap on its own VLAN or Docker network; the backend should only be reachable from the frontend container
4. **Enable `UNIFI_VERIFY_SSL=true`** after adding a valid certificate to your UniFi controller
5. **Set `ALLOWED_ORIGINS`** to your specific domain
6. **Review Dependabot PRs** weekly to keep base images and Python packages current

---

## Automated dependency updates

[Dependabot](https://github.com/cameronclans/unimap/blob/main/.github/dependabot.yml) is configured to open weekly PRs for:

- Python packages (`backend/requirements.txt`)
- Docker base images (`backend/Dockerfile`, `frontend/Dockerfile`)
