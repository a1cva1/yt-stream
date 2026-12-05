// yt — stream panel Worker (name kept tiny so the URL stays short: yt.<you>.workers.dev)
//
// This ONE Worker does both jobs:
//   GET  /     -> serves the control panel page (no GitHub Pages needed)
//   POST /api  -> checks the PIN, then starts a workflow / lists recent runs
//
// Secrets — set them in Cloudflare Dashboard -> Workers & Pages -> yt
// -> Settings -> Variables and Secrets (add both as "Secret").
// They survive redeploys, so you set them only once:
//   GH_TOKEN  = fine-grained GitHub PAT, ONLY repo a1cva1/yt-stream,
//               permission: Actions -> Read and write
//   PAGE_PIN  = a private PIN you choose. Nothing runs without it.

const REPO = "a1cva1/yt-stream";
const WORKFLOWS = {
  stream: "stream.yml",
  subchallenge: "subchallenge.yml",
  avatar: "avatar.yml",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response(PANEL_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "POST" && url.pathname === "/api") {
      let body;
      try {
        body = await request.json();
      } catch {
        return reply({ error: "Bad JSON" }, 400);
      }

      if (!env.GH_TOKEN || !env.PAGE_PIN) {
        return reply({ error: "Worker secrets not set yet (GH_TOKEN / PAGE_PIN)" }, 500);
      }
      if (body.pin !== env.PAGE_PIN) {
        return reply({ error: "Wrong PIN" }, 401);
      }

      // Status check: latest workflow runs
      if (body.action === "runs") {
        const r = await fetch(
          "https://api.github.com/repos/" + REPO + "/actions/runs?per_page=8",
          { headers: ghHeaders(env) }
        );
        if (!r.ok) return reply({ error: "GitHub returned " + r.status }, 502);
        const data = await r.json();
        const runs = (data.workflow_runs || []).map((x) => ({
          name: x.name,
          status: x.status,
          conclusion: x.conclusion,
          created_at: x.created_at,
          url: x.html_url,
        }));
        return reply({ ok: true, runs }, 200);
      }

      // Dispatch a workflow
      const file = WORKFLOWS[body.workflow];
      if (!file) return reply({ error: "Unknown workflow" }, 400);

      const r = await fetch(
        "https://api.github.com/repos/" + REPO + "/actions/workflows/" + file + "/dispatches",
        {
          method: "POST",
          headers: ghHeaders(env),
          body: JSON.stringify({ ref: "main", inputs: body.inputs || {} }),
        }
      );
      if (r.status === 204) return reply({ ok: true, workflow: body.workflow }, 200);
      const detail = (await r.text()).slice(0, 300);
      return reply({ error: "GitHub returned " + r.status, detail }, 502);
    }

    return new Response("Not found", { status: 404 });
  },
};

function ghHeaders(env) {
  return {
    Authorization: "Bearer " + env.GH_TOKEN,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "yt-stream-panel-worker",
  };
}

function reply(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const PANEL_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>YT Stream Panel</title>
<style>
  :root {
    --bg: #0b0d10; --surface: #15181d; --surface2: #1c2027; --border: #2a2f37;
    --text: #eef1f4; --muted: #9aa3ad; --red: #e62117; --red2: #ff3b30;
    --green: #2ecc71; --amber: #f5a623; --blue: #4f8ff7;
    --radius: 14px;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin: 0; font-family: "Segoe UI", system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
  a { color: var(--blue); text-decoration: none; }

  header.top {
    position: sticky; top: 0; z-index: 20;
    background: linear-gradient(135deg, #1a0505 0%, #3d0a06 55%, #e62117 160%);
    border-bottom: 1px solid var(--border);
    padding: 14px 16px 12px;
  }
  .brand { max-width: 860px; margin: 0 auto; display: flex; align-items: center; gap: 12px; }
  .logo {
    width: 42px; height: 42px; border-radius: 11px; flex: 0 0 auto;
    background: var(--red); display: flex; align-items: center; justify-content: center;
    box-shadow: 0 4px 14px rgba(230,33,23,.45);
  }
  .logo svg { width: 20px; height: 20px; fill: #fff; margin-left: 2px; }
  .brand h1 { font-size: 19px; margin: 0; letter-spacing: .3px; }
  .brand .sub { font-size: 12px; color: #f3c1bc; margin-top: 1px; }
  .live-dot { margin-left: auto; display: flex; align-items: center; gap: 7px; font-size: 11px; font-weight: 700; letter-spacing: 1px; color: #ffb3ae; }
  .live-dot i { width: 9px; height: 9px; border-radius: 50%; background: var(--red2); display: inline-block; animation: pulse 1.6s infinite; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(255,59,48,.55); } 70% { box-shadow: 0 0 0 8px rgba(255,59,48,0); } 100% { box-shadow: 0 0 0 0 rgba(255,59,48,0); } }

  nav.tabs { position: sticky; top: 69px; z-index: 19; background: rgba(11,13,16,.92); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border); }
  .tabs-in { max-width: 860px; margin: 0 auto; display: flex; gap: 4px; padding: 8px 12px; overflow-x: auto; }
  .tab { border: 1px solid transparent; background: transparent; color: var(--muted); font-size: 14px; font-weight: 600; padding: 8px 16px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
  .tab.on { background: var(--surface2); color: var(--text); border-color: var(--border); }
  .tab.cta { background: var(--red); color: #fff; }
  .tab.cta.on { background: var(--red2); border-color: transparent; }

  main { max-width: 860px; margin: 0 auto; padding: 18px 14px 42px; }
  section.page { display: none; }
  section.page.on { display: block; animation: fade .18s ease-in; }
  @keyframes fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; margin-bottom: 14px; }
  .card h2 { font-size: 16px; margin: 0 0 6px; }
  .card p { color: var(--muted); font-size: 13.5px; line-height: 1.55; margin: 0; }
  .grid { display: grid; grid-template-columns: 1fr; gap: 14px; }
  @media (min-width: 640px) { .grid { grid-template-columns: 1fr 1fr 1fr; } }

  .wf-card { display: flex; flex-direction: column; gap: 8px; }
  .wf-ico { width: 40px; height: 40px; border-radius: 10px; background: var(--surface2); border: 1px solid var(--border); display: flex; align-items: center; justify-content: center; }
  .wf-ico svg { width: 20px; height: 20px; fill: var(--red2); }
  .wf-card h3 { margin: 0; font-size: 15.5px; }
  .wf-card p { flex: 1; }
  .btn { display: inline-block; text-align: center; border: 0; cursor: pointer; border-radius: 10px; padding: 11px 16px; font-size: 14.5px; font-weight: 700; }
  .btn-red { background: var(--red); color: #fff; }
  .btn-red:active { background: var(--red2); }
  .btn-ghost { background: var(--surface2); color: var(--text); border: 1px solid var(--border); }
  .btn:disabled { opacity: .55; }
  .btn-big { width: 100%; padding: 15px; font-size: 16.5px; border-radius: 12px; box-shadow: 0 6px 20px rgba(230,33,23,.35); }

  .kv { display: flex; justify-content: space-between; gap: 10px; font-size: 13.5px; padding: 7px 0; border-bottom: 1px dashed var(--border); }
  .kv:last-child { border-bottom: 0; }
  .kv b { color: var(--muted); font-weight: 600; }
  .kv span { text-align: right; word-break: break-all; }

  label { display: block; font-size: 13px; color: var(--muted); margin: 14px 0 5px; font-weight: 600; }
  label:first-child { margin-top: 0; }
  input, select { width: 100%; padding: 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); font-size: 15px; outline: none; }
  input:focus, select:focus { border-color: var(--red); }
  .hint { font-size: 12px; color: var(--muted); margin-top: 7px; line-height: 1.5; }

  .pick { display: grid; grid-template-columns: 1fr; gap: 10px; margin-bottom: 6px; }
  @media (min-width: 640px) { .pick { grid-template-columns: 1fr 1fr 1fr; } }
  .pick-card { background: var(--surface); border: 2px solid var(--border); border-radius: var(--radius); padding: 14px; cursor: pointer; }
  .pick-card.on { border-color: var(--red); background: #1d1518; }
  .pick-card h3 { margin: 0 0 4px; font-size: 15px; display: flex; align-items: center; gap: 8px; }
  .pick-card h3 i { width: 9px; height: 9px; border-radius: 50%; border: 2px solid var(--muted); display: inline-block; flex: 0 0 auto; }
  .pick-card.on h3 i { background: var(--red2); border-color: var(--red2); }
  .pick-card p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
  .panel { display: none; }
  .panel.on { display: block; }

  #msg { margin-top: 14px; font-size: 14px; line-height: 1.5; white-space: pre-wrap; }
  .ok { color: var(--green); } .err { color: #ff8a80; }

  .run { display: flex; align-items: center; gap: 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 11px 13px; margin-bottom: 9px; font-size: 13.5px; }
  .run .meta { flex: 1; min-width: 0; }
  .run .meta b { display: block; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .run .meta small { color: var(--muted); }
  .badge { font-size: 11px; font-weight: 800; letter-spacing: .4px; padding: 4px 9px; border-radius: 999px; text-transform: uppercase; flex: 0 0 auto; }
  .b-run { background: rgba(245,166,35,.15); color: var(--amber); }
  .b-ok { background: rgba(46,204,113,.14); color: var(--green); }
  .b-bad { background: rgba(255,59,48,.13); color: #ff8a80; }
  .b-que { background: rgba(154,163,173,.15); color: var(--muted); }
  .empty { color: var(--muted); font-size: 13.5px; padding: 8px 2px; }
  footer { text-align: center; color: #5c646d; font-size: 12px; padding: 0 16px 26px; line-height: 1.6; }
</style>
</head>
<body>

<header class="top">
  <div class="brand">
    <div class="logo"><svg viewBox="0 0 24 24"><path d="M6 3.8v16.4c0 .9 1 1.5 1.8 1L20 13a1.2 1.2 0 0 0 0-2L7.8 2.9C7 2.4 6 3 6 3.8z"/></svg></div>
    <div>
      <h1>YT Stream Panel</h1>
      <div class="sub">Server-side live streaming control room</div>
    </div>
    <div class="live-dot"><i></i>CONTROL</div>
  </div>
</header>

<nav class="tabs">
  <div class="tabs-in">
    <button class="tab on" data-go="home">Home</button>
    <button class="tab cta" data-go="golive">Go Live</button>
    <button class="tab" data-go="runs">Runs</button>
    <button class="tab" data-go="settings">Settings</button>
  </div>
</nav>

<main>

  <!-- HOME -->
  <section class="page on" id="pg-home">
    <div class="card">
      <h2>Welcome back, streamer</h2>
      <p>Everything runs on GitHub Actions servers — your phone only sends the command. Pick a stream type below, or head straight to Go Live.</p>
      <div style="height:10px"></div>
      <div class="kv"><b>Channel ID</b><span>UCjLe7lNN0FK4XL1X1-Ezfzg</span></div>
      <div class="kv"><b>Repository</b><span>a1cva1/yt-stream</span></div>
      <div class="kv"><b>Stream key</b><span>Saved as repo secret — never shown here</span></div>
    </div>

    <div class="grid">
      <div class="card wf-card">
        <div class="wf-ico"><svg viewBox="0 0 24 24"><path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm6 3.2v5.6c0 .6.7 1 1.2.7l4.6-2.8c.5-.3.5-1 0-1.3L11.2 7.5c-.5-.3-1.2.1-1.2.7zM8 18h8v2H8z"/></svg></div>
        <h3>Stream to YouTube</h3>
        <p>Stream a pre-recorded video file (intro already baked in) from a Drive or Dropbox link, in copy mode.</p>
        <button class="btn btn-red" data-pick="stream">Set up stream</button>
      </div>
      <div class="card wf-card">
        <div class="wf-ico"><svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 1 7 7c0 2.4-1.2 4.2-2.6 5.6-.9.9-1.4 2.1-1.4 3.4H9c0-1.3-.5-2.5-1.4-3.4C6.2 13.2 5 11.4 5 9a7 7 0 0 1 7-7zM9 20h6v1a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-1z"/></svg></div>
        <h3>Sub Challenge</h3>
        <p>The animation IS the stream — subscriber names from your live chat, typed on screen one by one. No video file needed.</p>
        <button class="btn btn-red" data-pick="subchallenge">Set up stream</button>
      </div>
      <div class="card wf-card">
        <div class="wf-ico"><svg viewBox="0 0 24 24"><path d="M12 2a5 5 0 0 1 5 5v1h1a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3h1V7a5 5 0 0 1 5-5zm-3 8.5c-.8 0-1.5.7-1.5 1.5S8.2 13.5 9 13.5 10.5 12.8 10.5 12 9.8 10.5 9 10.5zm6 0c-.8 0-1.5.7-1.5 1.5s.7 1.5 1.5 1.5 1.5-.7 1.5-1.5-.7-1.5-1.5-1.5zM8.5 17c1 .8 2.2 1.2 3.5 1.2s2.5-.4 3.5-1.2l-.7-1c-.8.6-1.7.9-2.8.9s-2-.3-2.8-.9l-.7 1z"/></svg></div>
        <h3>Avatar — MR. MASK</h3>
        <p>AI avatar that reads your live chat and answers out loud, in the commenter's language (EN / BN).</p>
        <button class="btn btn-red" data-pick="avatar">Set up stream</button>
      </div>
    </div>

    <div class="card">
      <h2>Latest activity</h2>
      <div id="homeRuns"><div class="empty">Enter your PIN in Settings, then recent runs will show here.</div></div>
    </div>
  </section>

  <!-- GO LIVE -->
  <section class="page" id="pg-golive">
    <div class="pick">
      <div class="pick-card on" data-wf="stream"><h3><i></i>Stream to YouTube</h3><p>Pre-recorded video from a link</p></div>
      <div class="pick-card" data-wf="subchallenge"><h3><i></i>Sub Challenge</h3><p>Subscriber-names animation stream</p></div>
      <div class="pick-card" data-wf="avatar"><h3><i></i>Avatar Live</h3><p>MR. MASK answers your chat</p></div>
    </div>

    <div class="card">
      <div class="panel on" id="p-stream">
        <label>Video URL — Google Drive share link or Dropbox (dl=1) link</label>
        <input id="in-video_url" placeholder="https://drive.google.com/file/d/...">
        <div class="hint">Intro must already be inside the video. The file streams in copy mode; if that fails, the workflow re-encodes automatically.</div>
      </div>

      <div class="panel" id="p-subchallenge">
        <label>Channel ID</label>
        <input id="in-channel_id" value="UCjLe7lNN0FK4XL1X1-Ezfzg">
        <div class="hint">Turn ON subscribers-only chat in YouTube Studio before starting, so names come only from subscribers.</div>
      </div>

      <div class="panel" id="p-avatar">
        <label>Avatar name</label>
        <input id="in-avatar_name" value="MR. MASK">
        <label>Live video URL (optional — only for UNLISTED test streams)</label>
        <input id="in-avatar_video_url" placeholder="https://www.youtube.com/watch?v=...">
        <div class="hint">For a public live, leave the URL empty — the avatar finds the live chat from your channel automatically.</div>
      </div>

      <button class="btn btn-red btn-big" id="startBtn">GO LIVE — Start workflow</button>
      <div id="msg"></div>
      <div class="hint">Reminder: after the workflow starts, open YouTube Studio and press <b>Go Live</b> — auto-start is off, so YouTube holds the feed until you press it.</div>
    </div>
  </section>

  <!-- RUNS -->
  <section class="page" id="pg-runs">
    <div class="card">
      <h2>Recent runs</h2>
      <p>Latest workflow activity on the repo, newest first.</p>
      <div style="height:12px"></div>
      <button class="btn btn-ghost" id="runsBtn" style="width:100%">Refresh runs</button>
      <div style="height:12px"></div>
      <div id="runsList"><div class="empty">Press Refresh — your saved PIN is used automatically.</div></div>
    </div>
  </section>

  <!-- SETTINGS -->
  <section class="page" id="pg-settings">
    <div class="card">
      <h2>Access PIN</h2>
      <p>The panel is protected by the PIN you set inside the Worker. The GitHub token itself never touches this page — it stays in the Worker's secret storage.</p>
      <label>PIN</label>
      <input id="pin" type="password" placeholder="Your private PIN" autocomplete="off">
      <div class="hint">Saved only in this browser, on this device. Anyone with your unlocked phone can see the panel, so keep the PIN private.</div>
      <div style="height:12px"></div>
      <button class="btn btn-ghost" id="clearPin" style="width:100%">Forget saved PIN on this device</button>
    </div>
    <div class="card">
      <h2>How this works</h2>
      <div class="kv"><b>Panel</b><span>Served by Cloudflare Worker "yt"</span></div>
      <div class="kv"><b>Streams</b><span>GitHub Actions (yt-stream repo)</span></div>
      <div class="kv"><b>Token</b><span>Worker secret — never in this page</span></div>
      <div class="kv"><b>Run limit</b><span>Max ~6 hours per workflow run</span></div>
    </div>
  </section>

</main>

<footer>YT Stream Panel · Runs on Cloudflare Workers + GitHub Actions<br>Keep streams public and saved as VOD if you want the watch hours to count.</footer>

<script>
var $ = function (id) { return document.getElementById(id); };
var currentWf = "stream";

function go(name) {
  var tabs = document.querySelectorAll(".tab");
  for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle("on", tabs[i].getAttribute("data-go") === name);
  var pages = document.querySelectorAll("section.page");
  for (var j = 0; j < pages.length; j++) pages[j].classList.toggle("on", pages[j].id === "pg-" + name);
  window.scrollTo(0, 0);
}
var tabBtns = document.querySelectorAll(".tab");
for (var t = 0; t < tabBtns.length; t++) {
  tabBtns[t].addEventListener("click", function () { go(this.getAttribute("data-go")); });
}

function selectWf(wf) {
  currentWf = wf;
  var cards = document.querySelectorAll(".pick-card");
  for (var i = 0; i < cards.length; i++) cards[i].classList.toggle("on", cards[i].getAttribute("data-wf") === wf);
  var panels = document.querySelectorAll(".panel");
  for (var j = 0; j < panels.length; j++) panels[j].classList.toggle("on", panels[j].id === "p-" + wf);
}
var pickCards = document.querySelectorAll(".pick-card");
for (var p = 0; p < pickCards.length; p++) {
  pickCards[p].addEventListener("click", function () { selectWf(this.getAttribute("data-wf")); });
}
var pickBtns = document.querySelectorAll("[data-pick]");
for (var b = 0; b < pickBtns.length; b++) {
  pickBtns[b].addEventListener("click", function () { selectWf(this.getAttribute("data-pick")); go("golive"); });
}

$("pin").value = localStorage.getItem("yt_pin") || "";
$("pin").addEventListener("change", function (e) { localStorage.setItem("yt_pin", e.target.value); });
$("clearPin").addEventListener("click", function () {
  localStorage.removeItem("yt_pin"); $("pin").value = "";
  showSettingsMsg();
});
function showSettingsMsg() { /* PIN cleared */ }

function callApi(payload) {
  var pin = $("pin").value;
  if (!pin) return Promise.reject(new Error("PIN is empty — set it in the Settings tab first."));
  localStorage.setItem("yt_pin", pin);
  payload.pin = pin;
  return fetch("/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (data) {
      if (!r.ok || data.error) throw new Error(data.error || ("HTTP " + r.status));
      return data;
    });
  });
}

function collectInputs(wf) {
  if (wf === "stream") return { video_url: $("in-video_url").value.trim() };
  if (wf === "subchallenge") return { channel_id: $("in-channel_id").value.trim() };
  if (wf === "avatar") {
    var inputs = { avatar_name: $("in-avatar_name").value.trim() || "MR. MASK" };
    var v = $("in-avatar_video_url").value.trim();
    if (v) inputs.video_url = v;
    return inputs;
  }
  return {};
}

function show(text, cls) { var m = $("msg"); m.textContent = text; m.className = cls || ""; }

$("startBtn").addEventListener("click", function () {
  var inputs = collectInputs(currentWf);
  if (currentWf === "stream" && !inputs.video_url) { show("Video URL dao age.", "err"); return; }
  if (currentWf === "subchallenge" && !inputs.channel_id) { show("Channel ID dao age.", "err"); return; }
  var btn = $("startBtn"); btn.disabled = true; btn.textContent = "Starting...";
  show("Sending the start command...");
  callApi({ workflow: currentWf, inputs: inputs }).then(function () {
    show("Workflow started: " + currentWf + "\\nEbar YouTube Studio-te giye Go Live chapo (auto-start off ache).", "ok");
    loadRuns();
  }).catch(function (e) {
    show("Error: " + e.message, "err");
  }).finally(function () { btn.disabled = false; btn.textContent = "GO LIVE — Start workflow"; });
});

function badge(run) {
  if (run.status === "in_progress") return '<span class="badge b-run">Live / Running</span>';
  if (run.status === "queued") return '<span class="badge b-que">Queued</span>';
  if (run.conclusion === "success") return '<span class="badge b-ok">Success</span>';
  if (run.conclusion === "failure") return '<span class="badge b-bad">Failed</span>';
  if (run.conclusion === "cancelled") return '<span class="badge b-que">Cancelled</span>';
  return '<span class="badge b-que">' + (run.conclusion || run.status) + "</span>";
}

function renderRuns(el, runs) {
  el.innerHTML = "";
  if (!runs.length) { el.innerHTML = '<div class="empty">No runs found yet.</div>'; return; }
  runs.forEach(function (run) {
    var d = document.createElement("div"); d.className = "run";
    var meta = document.createElement("div"); meta.className = "meta";
    var b = document.createElement("b"); b.textContent = run.name;
    var s = document.createElement("small"); s.textContent = new Date(run.created_at).toLocaleString();
    meta.appendChild(b); meta.appendChild(s);
    var holder = document.createElement("span"); holder.innerHTML = badge(run);
    var a = document.createElement("a"); a.textContent = "Open"; a.href = run.url; a.target = "_blank"; a.rel = "noopener";
    d.appendChild(meta); d.appendChild(holder.firstChild); d.appendChild(a);
    el.appendChild(d);
  });
}

function loadRuns() {
  if (!$("pin").value) return;
  callApi({ action: "runs" }).then(function (data) {
    renderRuns($("homeRuns"), data.runs.slice(0, 3));
    renderRuns($("runsList"), data.runs);
  }).catch(function () { /* stay silent on Home; Runs tab shows errors via button */ });
}

$("runsBtn").addEventListener("click", function () {
  var btn = $("runsBtn"); btn.disabled = true; btn.textContent = "Loading...";
  callApi({ action: "runs" }).then(function (data) {
    renderRuns($("runsList"), data.runs);
    renderRuns($("homeRuns"), data.runs.slice(0, 3));
  }).catch(function (e) {
    $("runsList").innerHTML = '<div class="empty">Error: ' + e.message + "</div>";
  }).finally(function () { btn.disabled = false; btn.textContent = "Refresh runs"; });
});

loadRuns();
</script>
</body>
</html>`;
