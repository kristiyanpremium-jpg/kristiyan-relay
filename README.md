# kristiyan-proxy

Relay service for Kristiyan Playground. Owns `/fq/` (Bare v2), `/a/` (Ultraviolet scope), `/assets/ultra/`, and `/health`. The Pages site stays static and points here.

## Deploy on Render (no local Node needed)

1. Render → **New** → **Blueprint**.
2. Pick the repo `kristiyanpremium-jpg/kristiyan-playground`, branch **proxy**.
3. Render reads `render.yaml`, builds `npm install`, starts `npm start`, health-checks `/health`.
4. Copy the service URL.
5. On the live site: header → **Proxy** (Alt+P) → **Serveur proxy distant** → paste URL → Enregistrer.

Free plan sleeps after idle; first proxied request after a sleep takes a few seconds.

## Deploy elsewhere

| host | how |
|---|---|
| Koyeb | Dockerfile, port 8080, health `/health` |
| Railway / Fly | `npm start`, same env |
| local | `npm install && npm start` → http://localhost:8080 |

## Env

| key | default | note |
|---|---|---|
| `PORT` | `8080` | hosts inject their own |
| `PROXY_USER` / `PROXY_PASS` | unset | set both to require Basic auth |
| `BUS_KEY` | unset | set to require `?key=` / `x-key` on `/_kp/bus/*` |

Basic auth covers the relay paths; the bus is mounted **before** it, so agents only
need `BUS_KEY`.

## Endpoints

- `GET /health` → `{ ok: true, bare, uv, bus, uptime }`
- `/fq/` — Bare v2; CORS open by design, it is a fetch relay, not a file server
- `/a/*` — served by the service worker once the site registers it

## Telemetry bus (`/_kp/bus`)

In-memory, one relay instance = one bus. TTL 1 h, 300 events per session, CORS open
on this prefix only.

| method | path | who | purpose |
|---|---|---|---|
| `POST` | `/report` | agent | `{ sid, kind:"session", … }` registers; any other `kind` appends an event |
| `GET` | `/sessions` | admin | active sessions |
| `GET` | `/events?sid=` | admin | event feed for one session |
| `POST` | `/cmd` | admin | `{ sid, cmd, arg }` queued |
| `GET` | `/cmds?sid=` | agent | drains the queue |
| `POST` | `/clear` | admin | drops session, events and queue |

Commands understood by `agent.html`: `notify`, `open`, `lock`, `beep`, `vibrate`,
`fullscreen`, `reload`, `clipboard`, `speak`, `redir`, `blur`, `wipe`, `geo`.

The site opens the dashboard through `kp-monitor.js` (button 🛡️ / key `7`), which
loads `admin.html?relay=…&key=…` from the Pages origin.
