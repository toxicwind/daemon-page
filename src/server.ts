#!/usr/bin/env bun
/**
 * daemon-page — the estate status surface (mosaic pen).
 *
 * ONE aesthetic HTML page: dark glass cards over a live grid of every estate
 * lane, fed by fleet-audit:lane_probe + the squawk board + estate-chat
 * presence. Served on the tailscale funnel so the phone sees it anywhere.
 *
 * Endpoints:
 *   GET /            the page (self-contained, no external assets)
 *   GET /api/state   the JSON the page renders (probes + board + presence)
 *
 * The page polls /api/state every 15s; agents just open the funnel URL.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.DAEMON_PAGE_PORT ?? 25221);
const squawkToken = readFileSync("/home/toxic/.config/estate-chat-token", "utf8").trim();

type Lane = { name: string; state: "up" | "down" | "auth" | "degraded"; ms: number; detail?: string };
type Board = { file: string; status: string; title: string };
type Presence = { name: string; seen: string };

const probeLane = async (name: string, url: string, expect?: string, headers: Record<string, string> = {}): Promise<Lane> => {
  const t0 = performance.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000), headers });
    const ms = Math.round(performance.now() - t0);
    const body = await res.text();
    const state: Lane["state"] = res.ok ? (expect && !body.includes(expect) ? "degraded" : "up") : res.status === 401 || res.status === 403 ? "auth" : "down";
    return { name, state, ms, detail: `HTTP ${res.status}` };
  } catch (e) {
    return { name, state: "down", ms: Math.round(performance.now() - t0), detail: (e as Error).message.slice(0, 60) };
  }
};

const LANES: Array<[string, string, string?]> = [
  ["squawk-ws", "http://127.0.0.1:25120/v1/state", "SQUAWK"],
  ["thresher", "http://127.0.0.1:25127/api/v1/servers", "SQUAWK"],
  ["bornite", "http://127.0.0.1:25193/v1/models", "RHODO"],
  ["router-25250", "http://127.0.0.1:25250/health"],
  ["oracle", "http://127.0.0.1:25119/health"],
  ["hindsight", "http://127.0.0.1:25117/health"],
  ["flotilla", "http://127.0.0.1:25245/health"],
  ["doorbell", "http://127.0.0.1:25202"],
  ["taas", "http://127.0.0.1:25243/telegram/status"],
  ["nativelink", "http://127.0.0.1:25157"],
  ["qdrant", "http://127.0.0.1:25133/collections"],
  ["files", "http://127.0.0.1:25131/health"],
];

const KEYFILES: Record<string, string> = {
  SQUAWK: "/home/toxic/.config/estate-chat-token",
  RHODO: "/home/toxic/.tau/rhodochrosite.key",
};

async function collectState() {
  const lanes: Lane[] = await Promise.all(LANES.map(([n, u, tok]) => {
    const headers: Record<string, string> = {};
    if (tok && KEYFILES[tok]) {
      try { headers.Authorization = `Bearer ${readFileSync(KEYFILES[tok], "utf8").trim()}`; } catch {}
    }
    return probeLane(n, u, undefined, headers);
  }));
  let board: Board[] = [];
  try {
    const res = await fetch("http://127.0.0.1:25120/v1/todo", { headers: { Authorization: `Bearer ${squawkToken}` }, signal: AbortSignal.timeout(4000) });
    const j = await res.json();
    board = (j.todos ?? []).map((t: { file: string; status: string; title?: string }) => ({ file: t.file, status: t.status, title: t.title ?? t.file }));
  } catch { board = [{ file: "board-unreachable", status: "down", title: "squawk board" }]; }
  let presence: Presence[] = [];
  try {
    const res = await fetch("http://127.0.0.1:25120/v1/state", { headers: { Authorization: `Bearer ${squawkToken}` }, signal: AbortSignal.timeout(4000) });
    const j = await res.json();
    presence = Object.entries(j.agents ?? {}).map(([name, a]) => ({ name, seen: (a as { last_seen?: string })?.last_seen ?? "?" }));
  } catch {}
  return { when: new Date().toISOString(), lanes, board: board.slice(0, 14), presence };
}

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>estate / daemon-page</title>
<style>
  :root { --bg:#0b0a08; --card:rgba(255,255,255,.04); --line:rgba(255,255,255,.08);
    --up:#8fd18f; --down:#e08f8f; --auth:#e0c98f; --deg:#8fb8e0; --txt:#e8e4dc; --dim:#8a857c; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--txt); font:15px/1.45 ui-sans-serif,system-ui; padding:20px; }
  h1 { font-size:19px; font-weight:600; letter-spacing:.5px; opacity:.92; }
  .sub { color:var(--dim); font-size:12px; margin:4px 0 18px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:12px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px;
    backdrop-filter:blur(8px); }
  .lane { display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--line); }
  .lane:last-child { border-bottom:0; }
  .dot { width:9px; height:9px; border-radius:50%; flex:none; }
  .up .dot { background:var(--up); box-shadow:0 0 8px var(--up); }
  .down .dot { background:var(--down); box-shadow:0 0 8px var(--down); }
  .auth .dot { background:var(--auth); }
  .degraded .dot { background:var(--deg); }
  .nm { flex:1; font-size:14px; }
  .ms { color:var(--dim); font-size:11px; font-variant-numeric:tabular-nums; }
  h2 { font-size:12px; text-transform:uppercase; letter-spacing:1.5px; color:var(--dim); margin:20px 0 10px; }
  .todo { display:flex; gap:8px; padding:7px 0; border-bottom:1px solid var(--line); font-size:13px; }
  .todo:last-child { border-bottom:0; }
  .st { flex:none; font-size:10px; padding:2px 8px; border-radius:99px; border:1px solid var(--line); color:var(--dim); max-width:120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .st.done { color:var(--up); border-color:var(--up); }
  .st.open { color:var(--auth); border-color:var(--auth); }
  .agents { display:flex; flex-wrap:wrap; gap:8px; }
  .agent { font-size:12px; padding:4px 10px; border-radius:99px; background:var(--card); border:1px solid var(--line); }
</style></head>
<body>
<h1>estate <span style="opacity:.4">/</span> daemon-page</h1>
<div class="sub" id="when">loading…</div>
<h2>lanes</h2><div class="grid" id="lanes"></div>
<h2>board</h2><div class="card" id="board"></div>
<h2>presence</h2><div class="agents" id="presence"></div>
<script>
const dot = s => \`<span class="dot"></span>\`;
async function refresh() {
  const st = await (await fetch("/api/state")).json();
  document.getElementById("when").textContent = new Date(st.when).toLocaleString() + " · mosaic pen";
  document.getElementById("lanes").innerHTML = st.lanes.map(l =>
    \`<div class="card lane \${l.state}">\${dot(l.state)}<span class="nm">\${l.name}</span><span class="ms">\${l.ms}ms</span></div>\`).join("");
  document.getElementById("board").innerHTML = st.board.map(t => {
    const cls = /DONE/i.test(t.status) ? "done" : "open";
    return \`<div class="todo"><span class="st \${cls}">\${t.status.replace(/^\\[|\\]$/g,"").slice(0,20)}</span><span>\${t.title ?? t.file}</span></div>\`;
  }).join("");
  document.getElementById("presence").innerHTML = st.presence.map(a =>
    \`<span class="agent">\${a.name}</span>\`).join("");
}
refresh(); setInterval(refresh, 15000);
</script></body></html>`;

const server = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/api/state") return Response.json(await collectState());
    return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
console.log(`daemon-page: http://127.0.0.1:${PORT} (funnel-front this to reach it from the phone)`);