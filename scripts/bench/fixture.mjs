import http from "node:http";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";

export const fixtureVersion = "native-local-form-list-v2";
const timingFields = new Set(["startTime", "duration", "fetchStart", "domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd", "secureConnectionStart", "requestStart", "responseStart", "responseEnd", "domInteractive", "domContentLoadedEventStart", "domContentLoadedEventEnd", "domComplete", "loadEventStart", "loadEventEnd", "transferSize", "encodedBodySize", "decodedBodySize"]);

function pageHTML(beacon) {
  const items = Array.from({ length: 250 }, (_, index) => `<li>Deterministic item ${index + 1}</li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Local native benchmark fixture</title>
<style>body{font:16px sans-serif;margin:24px;color:#111;background:#fff}input,button{font:inherit;padding:8px}ul{columns:3}li{padding:3px}</style></head>
<body><h1>Local benchmark fixture</h1><form><label>Text <input value="Ready"></label><button type="button">Increment</button><output>0</output></form><ul>${items}</ul>
<script>
const endpoint=${JSON.stringify(beacon)};
const button=document.querySelector('button'),output=document.querySelector('output');
let count=0,readySent=false;
button.addEventListener('click',()=>{output.value=String(++count)});
document.querySelector('form').addEventListener('submit',event=>event.preventDefault());
const payload=stage=>({stage,visibility:document.visibilityState,userAgent:navigator.userAgent,viewport:{width:innerWidth,height:innerHeight},navigation:performance.getEntriesByType('navigation')[0]?.toJSON()||{},clientNowMs:performance.now()});
const send=stage=>fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload(stage)),keepalive:true}).catch(()=>{});
const ready=()=>{if(readySent||document.visibilityState!=='visible')return;requestAnimationFrame(()=>requestAnimationFrame(()=>{if(readySent||document.visibilityState!=='visible'||button.getBoundingClientRect().width<=0)return;readySent=true;send('ready')}))};
document.addEventListener('visibilitychange',ready);
ready();
window.addEventListener('load',()=>setTimeout(()=>send('loaded'),0),{once:true});
</script></body></html>`;
}

function validateBeacon(value) {
  if (!value || typeof value !== "object" || !["ready", "loaded"].includes(value.stage)) return false;
  if (!["visible", "hidden"].includes(value.visibility) || value.stage === "ready" && value.visibility !== "visible") return false;
  if (typeof value.userAgent !== "string" || !value.userAgent.length || value.userAgent.length > 1024) return false;
  const minimumViewport = value.stage === "ready" ? 1 : 0;
  if (!value.viewport || ![value.viewport.width, value.viewport.height].every(number => Number.isFinite(number) && number >= minimumViewport && number < 20000)) return false;
  if (!value.navigation || typeof value.navigation !== "object" || Array.isArray(value.navigation)) return false;
  return Object.entries(value.navigation).filter(([key]) => timingFields.has(key)).every(([, item]) => typeof item === "number" && Number.isFinite(item) && item >= 0);
}

export async function createFixtureServer() {
  const trials = new Map();
  const server = http.createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      const match = /^\/(page|beacon)\/([a-zA-Z0-9_-]+)\/(\d+)$/.exec(url.pathname);
      const entry = match && trials.get(match[2]);
      const tab = match ? Number(match[3]) : -1;
      if (!entry || url.searchParams.get("token") !== entry.token || tab >= entry.tabs) {
        response.writeHead(404).end();
        return;
      }
      if (match[1] === "page" && request.method === "GET") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(pageHTML(`/beacon/${entry.id}/${tab}?token=${entry.token}`));
        return;
      }
      if (match[1] !== "beacon" || request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 16384) { response.writeHead(413).end(); return; }
      }
      const value = JSON.parse(body);
      if (!validateBeacon(value)) { response.writeHead(400).end(); return; }
      const observation = {
        tab, stage: value.stage, receivedAtMonotonicMs: performance.now(), visibility: value.visibility,
        userAgent: value.userAgent, viewport: value.viewport,
        clientNowMs: Number.isFinite(value.clientNowMs) ? value.clientNowMs : null,
        navigation: Object.fromEntries(Object.entries(value.navigation).filter(([key]) => timingFields.has(key))),
      };
      if (value.stage === "ready" && !entry.firstVisibleReady) entry.firstVisibleReady = observation;
      if (value.stage === "loaded" && !entry.loaded.has(tab)) entry.loaded.set(tab, observation);
      response.writeHead(204).end();
    } catch {
      response.writeHead(400).end();
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    registerTrial(id, tabs) {
      if (!/^[a-zA-Z0-9_-]{1,120}$/.test(id) || trials.has(id)) throw new Error("Trial identifier must be unique and URL-safe");
      if (!Number.isSafeInteger(tabs) || tabs < 1 || tabs > 20) throw new Error("Fixture tab count must be between 1 and 20");
      const entry = { id, tabs, token: randomBytes(18).toString("hex"), firstVisibleReady: null, loaded: new Map() };
      trials.set(id, entry);
      return {
        urls: Array.from({ length: tabs }, (_, tab) => `${origin}/page/${id}/${tab}?token=${entry.token}`),
        snapshot: () => ({ firstVisibleReady: entry.firstVisibleReady && structuredClone(entry.firstVisibleReady), loaded: [...entry.loaded.values()].sort((left, right) => left.tab - right.tab).map(value => structuredClone(value)) }),
        dispose: () => trials.delete(id),
      };
    },
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}
