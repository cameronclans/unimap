# UniMap

Interactive network topology diagram for UniFi Dream Machine SE (and other UniFi OS devices).

![UniMap network diagram](docs/screenshot.png)

## Features

- **Force-directed graph** — Gateway → Switches → APs → Client groups, hierarchy enforced automatically
- **Animated data-flow particles** — Glowing dots travel along each link; frequency and speed scale with live traffic rate
- **Client grouping** — 50–200 clients aggregated per AP/switch with count shown in the node; click to expand individual clients
- **Detail panel** — Slides in on click: model, IP, MAC, firmware, uptime, live TX/RX bars, radio table (APs), port counts (switches), CPU/RAM
- **Hover tooltips** — Quick stats without leaving the diagram
- **WAN stats** — Header shows live WAN TX↑ / RX↓ rates
- **Zoom / pan / fit** — D3 zoom behaviour with toolbar buttons
- **Auto-refresh** — Polls the controller every 30 s (configurable)
- **Self-signed TLS** — Works with the Dream Machine's default certificate out of the box
- **Fully Dockerised** — One `docker-compose up` to run

### Detail panel

![Detail panel showing Dream Machine SE device info](docs/screenshot-detail.png)

## Quick start

```bash
# 1. Copy env file and fill in your credentials
cp .env.example .env
nano .env          # set UNIFI_HOST, UNIFI_USERNAME, UNIFI_PASSWORD

# 2. Build and run
docker-compose up --build

# 3. Open in browser
open http://localhost:3000
```

### Demo mode (no UniFi controller required)

Open `frontend/demo.html` directly in any browser (or via the dev server below) to
see a fully-animated mock network with 7 devices and 44 clients.

## Environment variables

| Variable              | Default                  | Description                                      |
|-----------------------|--------------------------|--------------------------------------------------|
| `UNIFI_HOST`          | `https://192.168.1.1`    | IP/hostname of your Dream Machine                |
| `UNIFI_USERNAME`      | `admin`                  | UniFi OS username                                |
| `UNIFI_PASSWORD`      | *(required)*             | UniFi OS password                                |
| `UNIFI_SITE`          | `default`                | Site name (usually `default`)                    |
| `UNIFI_VERIFY_SSL`    | `false`                  | Set to `true` if you have a valid TLS certificate|
| `REFRESH_INTERVAL_MS` | `30000`                  | Frontend polling interval in milliseconds        |

## Running without Docker (development)

```bash
# Backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp ../.env.example .env   # or export env vars directly
uvicorn main:app --reload --port 8000

# Frontend (second terminal) — any static file server works
cd frontend
python3 -m http.server 8080
# open http://localhost:8080
# Note: set const API = "http://localhost:8000/api"; in app.js for local dev
```

## Architecture

```
browser
  └── frontend (nginx :3000)
        ├── GET /              → serves index.html, app.js, style.css
        └── GET /api/*  ──────→ backend (FastAPI :8000)
                                    └── UniFi controller API
                                        (self-signed TLS supported)
```

## Tech stack

| Layer     | Technology                          |
|-----------|-------------------------------------|
| Backend   | Python 3.11 · FastAPI · httpx       |
| Frontend  | D3.js v7 · Vanilla JS · CSS         |
| Served by | nginx (frontend) + uvicorn (backend)|
| Container | Docker Compose                      |

## Security notes

- Your UniFi credentials are held **only in the backend container** — the browser never sees them.
- Self-signed certificates on the controller are accepted by default (`UNIFI_VERIFY_SSL=false`). Set to `true` if you have a proper cert (e.g. Let's Encrypt via UniFi).
- Only **active** clients are shown; offline/historical records are not displayed.
