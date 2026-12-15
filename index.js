/*
 * kristiyan-proxy — the relay half of Kristiyan Playground.
 *
 * Standalone: no site folder needed. Serves
 *   /fq/            Bare v2 transport
 *   /assets/ultra/  Ultraviolet client assets
 *   /a/             Ultraviolet scope fallback
 *   /health         probe used by the site's status dot
 *
 * Env: PORT (default 8080), PROXY_USER + PROXY_PASS (optional basic auth).
 */
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createBareServer } from "@nebula-services/bare-server-node";
import cors from "cors";
import express from "express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ULTRA_DIR = path.join(__dirname, "public", "assets", "ultra");
const PORT = Number(process.env.PORT || 8080);
const BARE_PATH = "/fq/";
const UV_PREFIX = "/a/";

for (const asset of ["bundle.js", "handler.js", "config.js", "sw.js"]) {
  if (!fs.existsSync(path.join(ULTRA_DIR, asset))) {
    console.error(`Missing Ultraviolet asset: ${path.join(ULTRA_DIR, asset)}`);
    process.exit(1);
  }
}

const server = http.createServer();
const app = express();
const bareServer = createBareServer(BARE_PATH);

app.disable("x-powered-by");

/* ---------------------------------------------------------------- bus ----
 * Telemetry bus for the monitoring console. Mounted before the optional
 * basic-auth gate so agents and admins only need BUS_KEY (if set).
 *   POST /_kp/bus/report        agent → bus
 *   GET  /_kp/bus/sessions      admin
 *   GET  /_kp/bus/events?sid=   admin
 *   POST /_kp/bus/cmd           admin → agent
 *   GET  /_kp/bus/cmds?sid=     agent (consumed on read)
 *   POST /_kp/bus/clear?sid=    admin
 * In-memory, 1h TTL, 300 events per session. One relay instance = one bus.
 */
const BUS = new Map();
const BUS_TTL = 3600 * 1000;
const BUS_MAX_EVENTS = 300;
const BUS_KEY = process.env.BUS_KEY || "";

function busAlive(entry) {
  return entry && Date.now() - entry.ts < BUS_TTL;
}

function busGc() {
  const now = Date.now();
  for (const [k, v] of BUS) {
    if (now - v.ts > BUS_TTL) BUS.delete(k);
  }
}

const bus = express.Router();
bus.use(cors({ origin: "*", methods: ["GET", "POST", "OPTIONS"], allowedHeaders: ["content-type", "x-key"] }));
bus.use(express.json({ limit: "256kb" }));

bus.use((req, res, next) => {
  if (!BUS_KEY) return next();
  const given = req.query.key || req.header("x-key") || "";
  if (given === BUS_KEY) return next();
  res.status(401).json({ ok: false, error: "unauthorized" });
});

bus.get("/health", (req, res) => res.json({ ok: true, bus: true, sessions: BUS.size }));

bus.post("/report", (req, res) => {
  const body = req.body || {};
  if (!body.sid) return res.status(400).json({ ok: false, error: "sid required" });
  const sid = String(body.sid).slice(0, 80);
  const ip = (req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();

  if (body.kind === "session") {
    BUS.set("s:" + sid, {
      ts: Date.now(),
      v: {
        sid,
        name: String(body.name || "appareil").slice(0, 80),
        ua: String(body.ua || "").slice(0, 300),
        platform: String(body.platform || "").slice(0, 120),
        ip,
        country: String(req.headers["cf-ipcountry"] || "")
      }
    });
    busGc();
    return res.json({ ok: true });
  }

  const sidEvents = BUS.get("e:" + sid) || { ts: Date.now(), v: [] };
  const ev = Object.assign({}, body, { ts: Date.now(), ip });
  delete ev.sid;
  sidEvents.v.push(ev);
  if (sidEvents.v.length > BUS_MAX_EVENTS) sidEvents.v.splice(0, sidEvents.v.length - BUS_MAX_EVENTS);
  sidEvents.ts = Date.now();
  BUS.set("e:" + sid, sidEvents);
  busGc();
  return res.json({ ok: true });
});

bus.get("/sessions", (req, res) => {
  const out = [];
  for (const [k, entry] of BUS) {
    if (!k.startsWith("s:") || !busAlive(entry)) continue;
    out.push(entry.v);
  }
  out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  res.json({ ok: true, sessions: out });
});

bus.get("/events", (req, res) => {
  const sid = String(req.query.sid || "");
  if (!sid) return res.status(400).json({ ok: false, error: "sid required" });
  const entry = BUS.get("e:" + sid);
  res.json({ ok: true, events: busAlive(entry) ? entry.v : [] });
});

bus.post("/cmd", (req, res) => {
  const body = req.body || {};
  if (!body.sid || !body.cmd) return res.status(400).json({ ok: false, error: "sid + cmd required" });
  const sid = String(body.sid).slice(0, 80);
  const q = BUS.get("c:" + sid) || { ts: Date.now(), v: [] };
  q.v.push({ cmd: String(body.cmd).slice(0, 40), arg: String(body.arg || "").slice(0, 500), ts: Date.now() });
  q.ts = Date.now();
  BUS.set("c:" + sid, q);
  res.json({ ok: true });
});

bus.get("/cmds", (req, res) => {
  const sid = String(req.query.sid || "");
  if (!sid) return res.status(400).json({ ok: false, error: "sid required" });
  const q = BUS.get("c:" + sid);
  const cmds = busAlive(q) ? q.v.splice(0, q.v.length) : [];
  res.json({ ok: true, cmds });
});

bus.post("/clear", (req, res) => {
  const sid = String(req.query.sid || (req.body && req.body.sid) || "");
  if (!sid) return res.status(400).json({ ok: false, error: "sid required" });
  BUS.delete("s:" + sid);
  BUS.delete("e:" + sid);
  BUS.delete("c:" + sid);
  res.json({ ok: true });
});

app.use("/_kp/bus", bus);

if (process.env.PROXY_USER && process.env.PROXY_PASS) {
  const expected = "Basic " + Buffer.from(`${process.env.PROXY_USER}:${process.env.PROXY_PASS}`).toString("base64");
  app.use((req, res, next) => {
    const a = Buffer.from(req.headers.authorization || "");
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
    res.setHeader("WWW-Authenticate", 'Basic realm="proxy"');
    res.status(401).send("Authentication required");
  });
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "interest-cohort=()");
  next();
});

// The Pages site probes /health from another origin, so allow cross-origin reads
// on the probe and the client assets. Bare sets its own CORS on /fq/.
app.use((req, res, next) => {
  if (req.path === "/health" || req.path.startsWith("/assets/")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  next();
});

// The worker scopes /a/ while living at /assets/ultra/sw.js — allow the wider scope.
app.get("/assets/ultra/sw.js", (req, res) => {
  res.setHeader("Service-Worker-Allowed", UV_PREFIX);
  res.setHeader("Content-Type", "application/javascript");
  res.setHeader("Cache-Control", "no-cache");
  fs.createReadStream(path.join(ULTRA_DIR, "sw.js")).pipe(res);
});

app.use(
  "/assets/ultra",
  express.static(ULTRA_DIR, { setHeaders: (res) => res.setHeader("Cache-Control", "public, max-age=3600") })
);

app.use(BARE_PATH, cors({ origin: true, credentials: true }));

// Anything under /a/ that the worker did not intercept means the worker is not
// active on this origin yet. Serve a bootstrap that registers it and reloads;
// the reload is then captured by the worker and rewritten.
const UV_BOOTSTRAP = `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>...</title><meta name="robots" content="noindex">
<style>html,body{margin:0;height:100%;background:#030408;color:#93C5FD;
font:12px ui-monospace,monospace;display:grid;place-items:center}</style></head>
<body><div id="s">initialisation du relais...</div>
<script>
(function () {
  var s = document.getElementById("s");
  function fail(m) { s.textContent = m; }
  if (!("serviceWorker" in navigator)) return fail("Service Worker indisponible (HTTPS requis).");
  navigator.serviceWorker.register("/assets/ultra/sw.js", { scope: "/a/", updateViaCache: "none" }).then(function (reg) {
    if (navigator.serviceWorker.controller) return location.reload();
    if (reg.active) { return location.reload(); }
    var w = reg.installing || reg.waiting;
    if (!w) return location.reload();
    w.addEventListener("statechange", function () {
      if (w.state === "activated") location.reload();
      else if (w.state === "redundant") fail("Worker rejete par le navigateur.");
    });
  }).catch(function (e) { fail("Echec du relais : " + e.message); });
})();
</script></body></html>`;

app.get(`${UV_PREFIX}*`, (req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(UV_BOOTSTRAP);
});

app.get("/health", (req, res) => {
  res.json({ ok: true, bare: BARE_PATH, uv: UV_PREFIX, bus: "/_kp/bus", uptime: process.uptime() });
});

app.get("/", (req, res) => {
  res.type("html").send(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>kristiyan-proxy</title>` +
      `<style>html,body{margin:0;height:100%;background:#030408;color:#E2E8F0;font:14px ui-monospace,monospace;display:grid;place-items:center;text-align:center}</style>` +
      `</head><body><div><div style="font-size:16px;color:#93C5FD">relay online</div>` +
      `<div style="opacity:.7;margin-top:6px">/fq/ &nbsp; /a/ &nbsp; /health</div></div></body></html>`
  );
});

server.on("request", (req, res) => {
  if (bareServer.shouldRoute(req)) bareServer.routeRequest(req, res);
  else app(req, res);
});

server.on("upgrade", (req, socket, head) => {
  if (bareServer.shouldRoute(req)) bareServer.routeUpgrade(req, socket, head);
  else socket.end();
});

server.listen(PORT, () => {
  console.log(`kristiyan-proxy listening on ${PORT} — bare ${BARE_PATH}, uv ${UV_PREFIX}`);
});
