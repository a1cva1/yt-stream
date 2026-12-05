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
  * { box-sizing: border-box; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 16px; background: #0f1115; color: #e8eaed; }
  .wrap { max-width: 520px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 4px 0 14px; }
  label { display: block; font-size: 13px; color: #9aa0a6; margin: 14px 0 5px; }
  input, select { width: 100%; padding: 11px; border-radius: 8px; border: 1px solid #3c4043; background: #1a1d23; color: #e8eaed; font-size: 15px; }
  .panel { display: none; }
  .panel.on { display: block; }
  button { width: 100%; padding: 13px; border: 0; border-radius: 8px; font-size: 16px; font-weight: 600; cursor: pointer; margin-top: 18px; }
  #startBtn { background: #d93025; color: #fff; }
  #runsBtn { background: #2b2f36; color: #e8eaed; font-size: 14px; padding: 11px; }
  button:disabled { opacity: .55; }
  #msg { margin-top: 14px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; }
  .ok { color: #7ee2a0; } .err { color: #ff8a80; }
  .run { background: #1a1d23; border: 1px solid #3c4043; border-radius: 8px; padding: 9px 11px; margin-top: 8px; font-size: 13px; }
  .run a { color: #8ab4f8; text-decoration: none; }
  .hint { font-size: 12px; color: #9aa0a6; margin-top: 6px; line-height: 1.45; }
</style>
</head>
<body>
<div class="wrap">
  <h1>YT Stream Panel</h1>

  <label>PIN</label>
  <input id="pin" type="password" placeholder="Your private PIN" autocomplete="off">
  <div class="hint">The GitHub token never touches this page — it stays inside the Worker as a secret. The PIN is saved only in this browser, on this device.</div>

  <label>Workflow</label>
  <select id="wf">
    <option value="stream">Stream to YouTube (pre-recorded video)</option>
    <option value="subchallenge">Sub Challenge Stream</option>
    <option value="avatar">Avatar Live Stream (MR. MASK)</option>
  </select>

  <div class="panel on" id="p-stream">
    <label>Video URL — Google Drive share link or Dropbox (dl=1) link</label>
    <input id="in-video_url" placeholder="https://drive.google.com/file/d/...">
  </div>

  <div class="panel" id="p-subchallenge">
    <label>Channel ID</label>
    <input id="in-channel_id" value="UCjLe7lNN0FK4XL1X1-Ezfzg">
  </div>

  <div class="panel" id="p-avatar">
    <label>Avatar name</label>
    <input id="in-avatar_name" value="MR. MASK">
    <label>Live video URL (optional — only for UNLISTED test streams)</label>
    <input id="in-avatar_video_url" placeholder="https://www.youtube.com/watch?v=...">
  </div>

  <button id="startBtn">Start workflow</button>
  <button id="runsBtn">Check recent runs</button>
  <div id="msg"></div>
  <div id="runs"></div>
</div>

<script>
var $ = function (id) { return document.getElementById(id); };
$("pin").value = localStorage.getItem("yt_pin") || "";
$("pin").addEventListener("change", function (e) { localStorage.setItem("yt_pin", e.target.value); });

$("wf").addEventListener("change", function (e) {
  var panels = document.querySelectorAll(".panel");
  for (var i = 0; i < panels.length; i++) panels[i].classList.remove("on");
  $("p-" + e.target.value).classList.add("on");
});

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

function callApi(payload) {
  var pin = $("pin").value;
  if (!pin) return Promise.reject(new Error("PIN is empty."));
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

function show(text, cls) { var m = $("msg"); m.textContent = text; m.className = cls || ""; }

$("startBtn").addEventListener("click", function () {
  var wf = $("wf").value;
  var inputs = collectInputs(wf);
  if (wf === "stream" && !inputs.video_url) { show("Video URL dao age.", "err"); return; }
  if (wf === "subchallenge" && !inputs.channel_id) { show("Channel ID dao age.", "err"); return; }
  var btn = $("startBtn"); btn.disabled = true; show("Sending...");
  callApi({ workflow: wf, inputs: inputs }).then(function () {
    show("Workflow started: " + wf + "\\nEbar YouTube Studio-te giye Go Live chapo (auto-start off ache).", "ok");
  }).catch(function (e) {
    show("Error: " + e.message, "err");
  }).finally(function () { btn.disabled = false; });
});

$("runsBtn").addEventListener("click", function () {
  var btn = $("runsBtn"); btn.disabled = true;
  callApi({ action: "runs" }).then(function (data) {
    var box = $("runs"); box.innerHTML = "";
    if (!data.runs.length) { box.innerHTML = '<div class="run">No runs found.</div>'; return; }
    data.runs.forEach(function (run) {
      var st = run.status === "completed" ? (run.conclusion || "completed") : run.status;
      var d = document.createElement("div"); d.className = "run";
      var b = document.createElement("b"); b.textContent = run.name;
      var a = document.createElement("a");
      a.textContent = "Open in GitHub"; a.href = run.url; a.target = "_blank"; a.rel = "noopener";
      d.appendChild(b);
      d.appendChild(document.createTextNode(" — " + st));
      d.appendChild(document.createElement("br"));
      d.appendChild(document.createTextNode(new Date(run.created_at).toLocaleString() + " · "));
      d.appendChild(a);
      box.appendChild(d);
    });
  }).catch(function (e) {
    show("Error: " + e.message, "err");
  }).finally(function () { btn.disabled = false; });
});
</script>
</body>
</html>`;
