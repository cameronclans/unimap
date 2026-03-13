# UniMap

Interactive network topology diagram for UniFi Dream Machine SE (and other UniFi OS devices).

- Real-time D3.js force-directed graph: gateway → switches → APs → clients
- Animated data-flow particles on every link (traffic-proportional)
- Click any device to open a detail panel (model, IP, uptime, TX/RX, ports, radios)
- Client groups are aggregated by parent AP/switch; click to expand individual clients
- WAN and per-device live traffic rates
- Auto-refreshes every 30 s (configurable)
- Fully Dockerised — one `docker-compose up` to run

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

## Environment variables

| Variable              | Default                  | Description                                      |
|-----------------------|--------------------------|--------------------------------------------------|
| `UNIFI_HOST`          | `https://192.168.1.1`    | IP/hostname of your Dream Machine                |
| `UNIFI_USERNAME`      | `admin`                  | UniFi OS username                                |
| `UNIFI_PASSWORD`      | *(required)*             | UniFi OS password                                |
| `UNIFI_SITE`          | `default`                | Site name (usually `default`)                    |
| `UNIFI_VERIFY_SSL`    | `false`                  | Set to `true` if you have a valid TLS cert       |
| `REFRESH_INTERVAL_MS` | `30000`                  | Frontend polling interval in milliseconds        |

## Running without Docker (development)

```bash
# Backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp ../.env.example .env   # or set env vars directly
uvicorn main:app --reload --port 8000

# Frontend (in a second terminal) — any static file server works
cd frontend
npx serve .   # or python -m http.server 8080
# then open http://localhost:8080 — the app will call /api which won't
# resolve unless you set:
#   const API = "http://localhost:8000/api";  in app.js
```

## Architecture

```
browser
  └── frontend (nginx :3000)
        ├── GET /              → serves index.html, app.js, style.css
        └── GET /api/*  ──────→ backend (FastAPI :8000)
                                    └── connects to UniFi controller
                                        (self-signed TLS supported)
```

## Notes

- The backend connects to the UniFi controller using cookie-based auth (UniFi OS / Dream Machine).
  It **never** exposes your credentials to the browser.
- Self-signed certificates on the controller are accepted by default (`UNIFI_VERIFY_SSL=false`).
  Set to `true` if you have a proper cert (e.g. Let's Encrypt via UniFi).
- The diagram only shows **active** clients. Offline / historical clients are not shown.
