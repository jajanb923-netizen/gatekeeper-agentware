/**
 * monitor.mjs — live monitoring dashboard for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only (node:http).
 *
 * Tiny server on MONITOR_PORT (default 8787):
 *   GET  /        — HTML dashboard (current step, tool calls, decisions,
 *                   LLM spend so far, kill-switch state; live via SSE)
 *   GET  /events  — Server-Sent Events stream of trace events
 *   GET  /state   — current state as JSON
 *   POST /kill    — kill switch (HTTP path). Returns 200 only after the
 *                   agent has stopped and the trace is flushed.
 *
 *   startMonitor({ port, getState, onKill, onEvent }) ->
 *     { stop(), url, port, broadcast(event) }
 */

import { createServer } from "node:http";

export function startMonitor({ port = 8787, getState, onKill } = {}) {
  const clients = new Set();
  let killedAck = null;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(dashboardHtml());
      return;
    }
    if (req.method === "GET" && url.pathname === "/state") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(getState ? getState() : {}, null, 2));
      return;
    }
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (req.method === "POST" && url.pathname === "/kill") {
      // HTTP kill path: trigger the kill, then wait until the agent has
      // actually stopped (trace flushed) before answering 200.
      try {
        const ack = onKill ? await onKill("POST /kill") : null;
        killedAck = ack ?? { source: "http", at: new Date().toISOString() };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ killed: true, ...killedAck }));
      } catch (err) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ killed: false, error: String(err) }));
      }
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  function broadcast(event) {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) {
      try {
        res.write(line);
      } catch {
        clients.delete(res);
      }
    }
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        url: `http://127.0.0.1:${server.address().port}`,
        broadcast,
        stop: () =>
          new Promise((done) => {
            for (const res of clients) {
              try {
                res.end();
              } catch {
                /* ignore */
              }
            }
            clients.clear();
            server.close(() => done());
          }),
      });
    });
  });
}

function dashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Gatekeeper — live monitor</title>
<style>body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;background:#0d1117;color:#e6edf3}
h1{font-size:1.3rem}.pill{display:inline-block;padding:.1rem .6rem;border-radius:1rem;background:#238636;color:#fff;font-size:.8rem}
.pill.killed{background:#da3633}#log{white-space:pre-wrap;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:1rem;height:55vh;overflow:auto;font-family:ui-monospace,monospace;font-size:.85rem}
button{padding:.5rem 1rem;border-radius:6px;border:1px solid #da3633;background:#da3633;color:#fff;cursor:pointer;font-weight:600}
#state{color:#8b949e}</style></head>
<body>
<h1>Gatekeeper — live monitor <span class="pill" id="pill">RUNNING</span></h1>
<p id="state">connecting…</p>
<p><button id="kill">STOP AGENT (kill switch)</button></p>
<pre id="log"></pre>
<script>
const log=document.getElementById('log'),state=document.getElementById('state'),pill=document.getElementById('pill');
const es=new EventSource('/events');
es.onmessage=(e)=>{const ev=JSON.parse(e.data);log.textContent+=ev.ts+' ['+ev.type+'] '+(ev.step||'')+' '+JSON.stringify(ev.detail)+'\\n';log.scrollTop=log.scrollHeight;};
setInterval(async()=>{try{const s=await (await fetch('/state')).json();state.textContent='step: '+(s.step||'-')+' · tool calls: '+(s.toolCalls??0)+' · LLM calls: '+(s.llmCalls??0)+' · est. cost: $'+(s.costUsd??0).toFixed(4)+' · killed: '+(s.killed?'YES':'no');if(s.killed){pill.textContent='KILLED';pill.classList.add('killed');}}catch{}},1000);
document.getElementById('kill').onclick=async()=>{const r=await fetch('/kill',{method:'POST'});alert('kill: '+r.status+' '+(await r.text()));};
</script></body></html>`;
}
