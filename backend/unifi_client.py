"""
Async HTTP client for the UniFi OS API (Dream Machine SE / Dream Machine Pro / UDM).
Handles self-signed TLS, cookie-based auth + CSRF token refresh, and automatic
re-authentication on 401 responses.
"""

import asyncio
import logging
from typing import Any

import httpx

logger = logging.getLogger(__name__)


class UniFiAuthError(Exception):
    pass


class UniFiClient:
    def __init__(
        self,
        host: str,
        username: str,
        password: str,
        site: str = "default",
        verify_ssl: bool = False,
    ):
        self.host = host.rstrip("/")
        self.username = username
        self.password = password
        self.site = site
        self.verify_ssl = verify_ssl

        # UniFi OS (UDM-based) paths
        self._login_url = f"{self.host}/api/auth/login"
        self._api_base = f"{self.host}/proxy/network/api/s/{site}"

        self._session_token: str | None = None
        self._csrf_token: str | None = None
        self._http: httpx.AsyncClient | None = None

    # ------------------------------------------------------------------
    # Session management
    # ------------------------------------------------------------------

    def _build_client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            verify=self.verify_ssl,
            timeout=30.0,
            follow_redirects=True,
        )

    async def _ensure_client(self) -> httpx.AsyncClient:
        if self._http is None or self._http.is_closed:
            self._http = self._build_client()
        return self._http

    async def login(self) -> None:
        """Authenticate and store the session token + CSRF token."""
        client = await self._ensure_client()
        try:
            resp = await client.post(
                self._login_url,
                json={
                    "username": self.username,
                    "password": self.password,
                    "rememberMe": False,
                },
            )
        except httpx.ConnectError as exc:
            raise UniFiAuthError(
                f"Cannot reach UniFi controller at {self.host}: {exc}"
            ) from exc

        if resp.status_code not in (200, 201):
            raise UniFiAuthError(
                f"UniFi login failed: HTTP {resp.status_code} — "
                "check credentials and host address."
            )

        # TOKEN cookie
        token = resp.cookies.get("TOKEN")
        if not token:
            raise UniFiAuthError("UniFi login succeeded but no TOKEN cookie returned.")
        self._session_token = token

        # CSRF token — may be in response header or a separate cookie
        self._csrf_token = (
            resp.headers.get("X-CSRF-Token")
            or resp.cookies.get("csrf_token")
            or resp.cookies.get("CSRF-TOKEN")
        )

        logger.info("Authenticated with UniFi controller at %s", self.host)

    async def _request(self, method: str, path: str, **kwargs) -> Any:
        """Make an authenticated request, auto-refreshing auth on 401."""
        if not self._session_token:
            await self.login()

        for attempt in range(2):
            client = await self._ensure_client()
            headers = {"Cookie": f"TOKEN={self._session_token}"}
            if self._csrf_token:
                headers["X-CSRF-Token"] = self._csrf_token

            url = f"{self._api_base}/{path.lstrip('/')}"
            resp = await client.request(method, url, headers=headers, **kwargs)

            if resp.status_code == 401 and attempt == 0:
                logger.info("Session expired — re-authenticating.")
                self._session_token = None
                await self.login()
                continue

            resp.raise_for_status()
            return resp.json()

        raise UniFiAuthError("Failed to authenticate after retry.")

    async def close(self) -> None:
        if self._http and not self._http.is_closed:
            await self._http.aclose()

    # ------------------------------------------------------------------
    # Network API endpoints
    # ------------------------------------------------------------------

    async def get_devices(self) -> list[dict]:
        """Return all managed devices (switches, APs, gateways)."""
        data = await self._request("GET", "stat/device")
        return data.get("data", [])

    async def get_clients(self) -> list[dict]:
        """Return all active clients (wired + wireless)."""
        data = await self._request("GET", "stat/sta")
        return data.get("data", [])

    async def get_health(self) -> list[dict]:
        """Return per-subsystem health stats."""
        data = await self._request("GET", "stat/health")
        return data.get("data", [])

    async def get_known_clients(self) -> list[dict]:
        """Return known (saved) client records including names."""
        data = await self._request("GET", "rest/user")
        return data.get("data", [])

    async def get_hourly_site_stats(self, start_ts: int, end_ts: int) -> list[dict]:
        """Return hourly aggregate TX/RX bytes for the site."""
        data = await self._request(
            "POST",
            "stat/report/hourly.site",
            json={
                "attrs": ["tx_bytes", "rx_bytes", "wan-tx_bytes", "wan-rx_bytes"],
                "start": start_ts,
                "end": end_ts,
            },
        )
        return data.get("data", [])

    async def get_all(self) -> dict:
        """Fetch devices, active clients, and health in parallel."""
        devices, clients, health = await asyncio.gather(
            self.get_devices(),
            self.get_clients(),
            self.get_health(),
            return_exceptions=True,
        )

        def safe(result, fallback):
            return result if not isinstance(result, Exception) else fallback

        return {
            "devices": safe(devices, []),
            "clients": safe(clients, []),
            "health": safe(health, []),
        }
