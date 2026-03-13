"""
UniMap backend — FastAPI app that proxies the UniFi controller API
and returns a clean topology graph for the frontend.
"""

import logging
import os
import sys
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from topology import build_topology
from unifi_client import UniFiAuthError, UniFiClient

load_dotenv()
logging.basicConfig(level=logging.INFO, format="%(levelname)s  %(name)s: %(message)s")
logger = logging.getLogger("unimap")

# ------------------------------------------------------------------
# Configuration (from env / .env file)
# ------------------------------------------------------------------

UNIFI_HOST     = os.getenv("UNIFI_HOST", "")
UNIFI_USERNAME = os.getenv("UNIFI_USERNAME", "")
UNIFI_PASSWORD = os.getenv("UNIFI_PASSWORD", "")
UNIFI_SITE     = os.getenv("UNIFI_SITE", "default")
UNIFI_VERIFY_SSL = os.getenv("UNIFI_VERIFY_SSL", "false").lower() == "true"

# CORS: restrict to the origins that are allowed to use this API.
# Comma-separated list, e.g. "http://localhost:3000,https://dash.example.com"
# Defaults to localhost only. Set to "*" only if you understand the implications.
_raw_origins = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:8080,http://localhost:8765")
ALLOWED_ORIGINS = [o.strip() for o in _raw_origins.split(",") if o.strip()]

# ------------------------------------------------------------------
# Startup validation
# ------------------------------------------------------------------

def _validate_config() -> None:
    missing = []
    if not UNIFI_HOST:
        missing.append("UNIFI_HOST")
    if not UNIFI_USERNAME:
        missing.append("UNIFI_USERNAME")
    if not UNIFI_PASSWORD:
        missing.append("UNIFI_PASSWORD")
    if missing:
        logger.error(
            "Required environment variable(s) not set: %s — "
            "copy .env.example to .env and fill in your credentials.",
            ", ".join(missing),
        )
        sys.exit(1)

    if not UNIFI_VERIFY_SSL:
        logger.warning(
            "UNIFI_VERIFY_SSL=false — TLS certificate verification is disabled. "
            "This is expected for Dream Machine self-signed certs on a trusted LAN. "
            "Set UNIFI_VERIFY_SSL=true if your controller has a valid certificate."
        )

# ------------------------------------------------------------------
# App lifespan — create / close the UniFi HTTP client
# ------------------------------------------------------------------

unifi: UniFiClient | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    _validate_config()
    global unifi
    unifi = UniFiClient(
        host=UNIFI_HOST,
        username=UNIFI_USERNAME,
        password=UNIFI_PASSWORD,
        site=UNIFI_SITE,
        verify_ssl=UNIFI_VERIFY_SSL,
    )
    try:
        await unifi.login()
        logger.info("Connected to UniFi controller at %s", UNIFI_HOST)
    except UniFiAuthError as exc:
        logger.error("Could not authenticate with UniFi: %s", exc)
        # Continue — requests will retry auth on first call
    yield
    if unifi:
        await unifi.close()


app = FastAPI(title="UniMap", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET"],
    allow_headers=["*"],
)


# ------------------------------------------------------------------
# Request logging middleware
# ------------------------------------------------------------------

@app.middleware("http")
async def log_requests(request: Request, call_next):
    response = await call_next(request)
    logger.info(
        "%s %s %s — %d",
        request.client.host if request.client else "unknown",
        request.method,
        request.url.path,
        response.status_code,
    )
    return response


# ------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------


def _require_client() -> UniFiClient:
    if unifi is None:
        raise HTTPException(503, detail="Service not ready.")
    return unifi


def _controller_error(exc: Exception) -> HTTPException:
    """Log full exception internally; return a safe generic message to the client."""
    logger.error("Controller error: %s", exc, exc_info=True)
    return HTTPException(502, detail="Could not retrieve data from the UniFi controller.")


# ------------------------------------------------------------------
# Routes
# ------------------------------------------------------------------


@app.get("/api/health")
async def api_health():
    """Returns application + controller health."""
    client = _require_client()
    try:
        health = await client.get_health()
        return {"status": "ok", "health": health}
    except Exception as exc:
        raise _controller_error(exc) from exc


@app.get("/api/topology")
async def api_topology():
    """
    Returns the full network topology as graph nodes + links,
    ready for D3.js rendering.
    """
    client = _require_client()
    try:
        raw = await client.get_all()
    except UniFiAuthError as exc:
        logger.warning("Auth failure fetching topology: %s", exc)
        raise HTTPException(401, detail="Authentication with controller failed.") from exc
    except Exception as exc:
        raise _controller_error(exc) from exc

    return build_topology(raw)


@app.get("/api/devices")
async def api_devices():
    """Raw device list from UniFi."""
    client = _require_client()
    try:
        return {"devices": await client.get_devices()}
    except Exception as exc:
        raise _controller_error(exc) from exc


@app.get("/api/clients")
async def api_clients():
    """Raw active-client list from UniFi."""
    client = _require_client()
    try:
        return {"clients": await client.get_clients()}
    except Exception as exc:
        raise _controller_error(exc) from exc


@app.get("/api/stats/24h")
async def api_stats_24h():
    """Hourly TX/RX totals for the past 24 hours."""
    client = _require_client()
    end_ts   = int(time.time()) * 1000
    start_ts = end_ts - 86_400_000  # 24 h in ms
    try:
        data     = await client.get_hourly_site_stats(start_ts, end_ts)
        total_tx = sum(r.get("tx_bytes", 0) for r in data)
        total_rx = sum(r.get("rx_bytes", 0) for r in data)
        return {"total_tx_bytes": total_tx, "total_rx_bytes": total_rx, "hourly": data}
    except Exception as exc:
        logger.warning("Could not fetch 24h stats: %s", exc)
        return {"total_tx_bytes": 0, "total_rx_bytes": 0, "hourly": []}


@app.get("/api/config")
async def api_config():
    """Return non-sensitive runtime config for the frontend."""
    return {
        "refresh_interval_ms": int(os.getenv("REFRESH_INTERVAL_MS", "30000")),
    }
