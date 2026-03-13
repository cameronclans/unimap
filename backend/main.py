"""
UniMap backend — FastAPI app that proxies the UniFi controller API
and returns a clean topology graph for the frontend.
"""

import logging
import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from topology import build_topology
from unifi_client import UniFiAuthError, UniFiClient

load_dotenv()
logging.basicConfig(level=logging.INFO, format="%(levelname)s  %(name)s: %(message)s")
logger = logging.getLogger("unimap")

# ------------------------------------------------------------------
# Configuration (from env / .env file)
# ------------------------------------------------------------------

UNIFI_HOST = os.getenv("UNIFI_HOST", "https://192.168.1.1")
UNIFI_USERNAME = os.getenv("UNIFI_USERNAME", "admin")
UNIFI_PASSWORD = os.getenv("UNIFI_PASSWORD", "")
UNIFI_SITE = os.getenv("UNIFI_SITE", "default")
UNIFI_VERIFY_SSL = os.getenv("UNIFI_VERIFY_SSL", "false").lower() == "true"

# ------------------------------------------------------------------
# App lifespan — create / close the UniFi HTTP client
# ------------------------------------------------------------------

unifi: UniFiClient | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global unifi
    if not UNIFI_PASSWORD:
        logger.warning(
            "UNIFI_PASSWORD is not set. Set it in your .env file or environment."
        )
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
        # Continue anyway — requests will retry auth
    yield
    if unifi:
        await unifi.close()


app = FastAPI(title="UniMap", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)


# ------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------


def _require_client() -> UniFiClient:
    if unifi is None:
        raise HTTPException(503, detail="UniFi client not initialised.")
    return unifi


# ------------------------------------------------------------------
# Routes
# ------------------------------------------------------------------


@app.get("/api/health")
async def api_health():
    """Returns application + controller health."""
    client = _require_client()
    try:
        health = await client.get_health()
        return {"status": "ok", "controller": UNIFI_HOST, "health": health}
    except Exception as exc:
        raise HTTPException(502, detail=str(exc)) from exc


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
        raise HTTPException(401, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Error fetching UniFi data")
        raise HTTPException(502, detail=str(exc)) from exc

    topology = build_topology(raw)
    return topology


@app.get("/api/devices")
async def api_devices():
    """Raw device list from UniFi."""
    client = _require_client()
    try:
        return {"devices": await client.get_devices()}
    except Exception as exc:
        raise HTTPException(502, detail=str(exc)) from exc


@app.get("/api/clients")
async def api_clients():
    """Raw active-client list from UniFi."""
    client = _require_client()
    try:
        return {"clients": await client.get_clients()}
    except Exception as exc:
        raise HTTPException(502, detail=str(exc)) from exc


@app.get("/api/stats/24h")
async def api_stats_24h():
    """Hourly TX/RX totals for the past 24 hours."""
    client = _require_client()
    end_ts = int(time.time()) * 1000
    start_ts = end_ts - 86_400_000  # 24 h in ms
    try:
        data = await client.get_hourly_site_stats(start_ts, end_ts)
        total_tx = sum(r.get("tx_bytes", 0) for r in data)
        total_rx = sum(r.get("rx_bytes", 0) for r in data)
        return {
            "total_tx_bytes": total_tx,
            "total_rx_bytes": total_rx,
            "hourly": data,
        }
    except Exception as exc:
        logger.warning("Could not fetch 24h stats: %s", exc)
        return {"total_tx_bytes": 0, "total_rx_bytes": 0, "hourly": []}


@app.get("/api/config")
async def api_config():
    """Return non-sensitive runtime config for the frontend."""
    refresh = int(os.getenv("REFRESH_INTERVAL_MS", "30000"))
    return {
        "refresh_interval_ms": refresh,
        "controller_host": UNIFI_HOST,
    }
