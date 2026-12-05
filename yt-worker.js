// yt — stream panel Worker (name kept tiny so the URL stays short: yt.<you>.workers.dev)
//
// This ONE Worker does everything:
//   GET  /            -> serves the control panel page
//   POST /api         -> PIN check, then: dispatch a workflow / list runs / fetch run logs
//   POST /api/upload/* -> chunked direct file upload into R2 (needs the FILES binding)
//   GET  /file/<key>  -> serves an uploaded file (the workflow downloads from this URL)
//
// Secrets — Cloudflare Dashboard -> Workers & Pages -> yt -> Settings
// -> Variables and Secrets (add as "Secret"; they survive redeploys):
//   GH_TOKEN  = fine-grained GitHub PAT, ONLY repo a1cva1/yt-stream,
//               permission: Actions -> Read and write
//   PAGE_PIN  = a private PIN you choose. Nothing runs without it.
//
// Direct upload activates when wrangler.toml has the R2 binding:
//   [[r2_buckets]]  binding = "FILES"  bucket_name = "<your bucket>"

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

    // Serve an uploaded file (GitHub downloads the video from here)
    if (request.method === "GET" && url.pathname.startsWith("/file/")) {
      if (!env.FILES) return new Response("Upload storage not configured", { status: 501 });
      const key = decodeURIComponent(url.pathname.slice("/file/".length));
      const obj = await env.FILES.get(key);
      if (!obj) return new Response("Not found", { status: 404 });
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set("etag", obj.httpEtag);
      return new Response(obj.body, { headers });
    }

    if (request.method === "POST" && url.pathname.startsWith("/api/upload/")) {
      return handleUpload(request, env, url);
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

      // Latest workflow runs (Activity page)
      if (body.action === "runs") {
        const r = await fetch(
          "https://api.github.com/repos/" + REPO + "/actions/runs?per_page=10",
          { headers: ghHeaders(env) }
        );
        if (!r.ok) return reply({ error: "GitHub returned " + r.status }, 502);
        const data = await r.json();
        const runs = (data.workflow_runs || []).map((x) => ({
          id: x.id,
          name: x.name,
          status: x.status,
          conclusion: x.conclusion,
          created_at: x.created_at,
          url: x.html_url,
        }));
        return reply({ ok: true, runs }, 200);
      }

      // Logs for one run (Activity -> click a run)
      if (body.action === "logs") {
        if (!body.runId) return reply({ error: "runId missing" }, 400);
        const jr = await fetch(
          "https://api.github.com/repos/" + REPO + "/actions/runs/" + body.runId + "/jobs",
          { headers: ghHeaders(env) }
        );
        if (!jr.ok) return reply({ error: "GitHub returned " + jr.status }, 502);
        const jdata = await jr.json();
        const jobs = [];
        for (const job of jdata.jobs || []) {
          let log = "";
          try {
            const lr = await fetch(
              "https://api.github.com/repos/" + REPO + "/actions/jobs/" + job.id + "/logs",
              { headers: ghHeaders(env) }
            );
            if (lr.ok) {
              const text = await lr.text();
              const lines = text.split("\n");
              log = lines.slice(-250).join("\n");
            }
          } catch (e) {
            log = "";
          }
          jobs.push({
            name: job.name,
            status: job.status,
            conclusion: job.conclusion,
            steps: (job.steps || []).map((s) => ({
              name: s.name,
              status: s.status,
              conclusion: s.conclusion,
              number: s.number,
            })),
            log: log,
          });
        }
        return reply({ ok: true, jobs: jobs }, 200);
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

// ---------- Direct upload (browser -> this Worker in chunks -> R2) ----------
async function handleUpload(request, env, url) {
  if (!env.FILES) {
    return reply({ error: "Upload is not configured yet — the R2 bucket binding (FILES) is missing in wrangler.toml." }, 501);
  }
  const pin = request.headers.get("X-Pin") || "";
  if (!env.PAGE_PIN || pin !== env.PAGE_PIN) return reply({ error: "Wrong PIN" }, 401);

  const action = url.pathname.split("/").pop();

  if (action === "init") {
    let body;
    try { body = await request.json(); } catch { return reply({ error: "Bad JSON" }, 400); }
    const safe = String(body.filename || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_");
    const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const key = "uploads/" + rand + "-" + safe;
    const mp = await env.FILES.createMultipartUpload(key, {
      httpMetadata: { contentType: body.contentType || "video/mp4" },
    });
    return reply({ ok: true, key: key, uploadId: mp.uploadId }, 200);
  }

  if (action === "part") {
    const key = request.headers.get("X-Key");
    const uploadId = request.headers.get("X-Upload-Id");
    const partNumber = parseInt(request.headers.get("X-Part") || "0", 10);
    if (!key || !uploadId || !partNumber) return reply({ error: "Missing part headers" }, 400);
    const mp = env.FILES.resumeMultipartUpload(key, uploadId);
    const data = await request.arrayBuffer();
    const part = await mp.uploadPart(partNumber, data);
    return reply({ ok: true, partNumber: part.partNumber, etag: part.etag }, 200);
  }

  if (action === "complete") {
    let body;
    try { body = await request.json(); } catch { return reply({ error: "Bad JSON" }, 400); }
    const mp = env.FILES.resumeMultipartUpload(body.key, body.uploadId);
    await mp.complete(body.parts || []);
    const fileUrl = url.origin + "/file/" + encodeURIComponent(body.key);
    return reply({ ok: true, url: fileUrl }, 200);
  }

  if (action === "abort") {
    let body;
    try { body = await request.json(); } catch { return reply({ error: "Bad JSON" }, 400); }
    try {
      const mp = env.FILES.resumeMultipartUpload(body.key, body.uploadId);
      await mp.abort();
    } catch (e) { /* already gone — fine */ }
    return reply({ ok: true }, 200);
  }

  return reply({ error: "Unknown upload action" }, 404);
}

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
    --bg: #f3f4f6; --surface: #ffffff; --surface2: #f7f8fa; --border: #e2e5ea;
    --text: #14181d; --muted: #5f6b76; --red: #e62117; --red2: #c81e12;
    --green: #12805c; --amber: #9a6a00; --blue: #1a5fd7;
    --radius: 14px; --shadow: 0 1px 3px rgba(16,24,40,.07), 0 1px 2px rgba(16,24,40,.05);
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin: 0; font-family: "Segoe UI", system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
  a { color: var(--blue); text-decoration: none; }

  header.top { position: sticky; top: 0; z-index: 20; background: var(--surface); border-bottom: 1px solid var(--border); box-shadow: var(--shadow); padding: 13px 16px 11px; }
  .brand { max-width: 880px; margin: 0 auto; display: flex; align-items: center; gap: 12px; }
  .logo { width: 42px; height: 42px; border-radius: 11px; flex: 0 0 auto; background: var(--red); display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 12px rgba(230,33,23,.3); }
  .logo svg { width: 20px; height: 20px; fill: #fff; margin-left: 2px; }
  .brand h1 { font-size: 19px; margin: 0; letter-spacing: .2px; }
  .brand .sub { font-size: 12px; color: var(--muted); margin-top: 1px; }
  .live-dot { margin-left: auto; display: flex; align-items: center; gap: 7px; font-size: 11px; font-weight: 700; letter-spacing: 1px; color: var(--red2); }
  .live-dot i { width: 9px; height: 9px; border-radius: 50%; background: var(--red); display: inline-block; animation: pulse 1.6s infinite; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(230,33,23,.4); } 70% { box-shadow: 0 0 0 8px rgba(230,33,23,0); } 100% { box-shadow: 0 0 0 0 rgba(230,33,23,0); } }

  nav.tabs { position: sticky; top: 65px; z-index: 19; background: rgba(255,255,255,.94); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border); }
  .tabs-in { max-width: 880px; margin: 0 auto; display: flex; gap: 4px; padding: 8px 12px; overflow-x: auto; }
  .tab { border: 1px solid transparent; background: transparent; color: var(--muted); font-size: 14px; font-weight: 600; padding: 8px 16px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
  .tab.on { background: #eef1f5; color: var(--text); border-color: var(--border); }
  .tab.cta { background: var(--red); color: #fff; }
  .tab.cta.on { background: var(--red2); border-color: transparent; }

  main { max-width: 880px; margin: 0 auto; padding: 18px 14px 42px; }
  section.page { display: none; }
  section.page.on { display: block; animation: fade .18s ease-in; }
  @keyframes fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; margin-bottom: 14px; box-shadow: var(--shadow); }
  .card h2 { font-size: 16px; margin: 0 0 6px; }
  .card p { color: var(--muted); font-size: 13.5px; line-height: 1.55; margin: 0; }
  .grid { display: grid; grid-template-columns: 1fr; gap: 14px; }
  @media (min-width: 640px) { .grid { grid-template-columns: 1fr 1fr 1fr; } }

  .wf-card { display: flex; flex-direction: column; gap: 8px; }
  .wf-ico { width: 40px; height: 40px; border-radius: 10px; background: #fdecea; border: 1px solid #f6d5d1; display: flex; align-items: center; justify-content: center; }
  .wf-ico svg { width: 20px; height: 20px; fill: var(--red); }
  .wf-card h3 { margin: 0; font-size: 15.5px; }
  .wf-card p { flex: 1; }
  .btn { display: inline-block; text-align: center; border: 0; cursor: pointer; border-radius: 10px; padding: 11px 16px; font-size: 14.5px; font-weight: 700; font-family: inherit; }
  .btn-red { background: var(--red); color: #fff; }
  .btn-red:active { background: var(--red2); }
  .btn-ghost { background: var(--surface2); color: var(--text); border: 1px solid var(--border); }
  .btn:disabled { opacity: .55; }
  .btn-big { width: 100%; padding: 15px; font-size: 16.5px; border-radius: 12px; box-shadow: 0 6px 18px rgba(230,33,23,.28); }
  .btn-small { padding: 8px 13px; font-size: 13px; }

  .kv { display: flex; justify-content: space-between; gap: 10px; font-size: 13.5px; padding: 7px 0; border-bottom: 1px dashed var(--border); }
  .kv:last-child { border-bottom: 0; }
  .kv b { color: var(--muted); font-weight: 600; }
  .kv span { text-align: right; word-break: break-all; }

  label { display: block; font-size: 15.5px; color: var(--text); margin: 16px 0 6px; font-weight: 700; }
  label:first-child { margin-top: 0; }
  input, select { width: 100%; padding: 13px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 16px; outline: none; font-family: inherit; }
  input:focus, select:focus { border-color: var(--red); }
  input[type="file"] { padding: 10px; background: var(--surface2); }
  .hint { font-size: 13.5px; color: var(--muted); margin-top: 7px; line-height: 1.55; }

  .pick { display: grid; grid-template-columns: 1fr; gap: 10px; margin-bottom: 14px; }
  @media (min-width: 640px) { .pick { grid-template-columns: 1fr 1fr 1fr; } }
  .pick-card { background: var(--surface); border: 2px solid var(--border); border-radius: var(--radius); padding: 14px; cursor: pointer; box-shadow: var(--shadow); }
  .pick-card.on { border-color: var(--red); background: #fff8f7; }
  .pick-card h3 { margin: 0 0 4px; font-size: 15px; display: flex; align-items: center; gap: 8px; }
  .pick-card h3 i { width: 9px; height: 9px; border-radius: 50%; border: 2px solid #b6bec7; display: inline-block; flex: 0 0 auto; }
  .pick-card.on h3 i { background: var(--red); border-color: var(--red); }
  .pick-card p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
  .panel { display: none; }
  .panel.on { display: block; }

  .link-row { border: 1.5px solid var(--border); border-radius: 12px; padding: 10px; margin-bottom: 10px; background: var(--surface); }
  .link-top { display: flex; gap: 8px; }
  .link-top input { flex: 1; min-width: 0; }
  .link-top button { flex: 0 0 auto; width: 44px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface2); color: var(--red2); font-size: 17px; font-weight: 700; cursor: pointer; }
  .link-controls { display: flex; align-items: center; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
  .link-controls .lc-label { font-size: 15.5px; font-weight: 700; color: var(--text); }
  .link-row .row-count { flex: 0 0 66px; width: 66px; font-size: 16px; padding: 9px; }
  .link-controls .lc-times { font-size: 14px; color: var(--muted); }
  .seg { display: flex; gap: 8px; margin: 4px 0 6px; }
  .seg button { flex: 1; padding: 13px; border: 1.5px solid var(--border); background: var(--surface); border-radius: 10px; font-weight: 700; cursor: pointer; color: var(--text); font-size: 15.5px; }
  .seg button.on { background: var(--blue); color: #fff; border-color: var(--blue); }
  .switch { position: relative; display: inline-block; width: 54px; height: 31px; flex: 0 0 auto; }
  .switch input { opacity: 0; width: 0; height: 0; position: absolute; }
  .switch .track { position: absolute; inset: 0; background: #c3cedb; border-radius: 999px; transition: .2s; cursor: pointer; }
  .switch .track:before { content: ""; position: absolute; width: 25px; height: 25px; left: 3px; top: 3px; background: #fff; border-radius: 50%; transition: .2s; box-shadow: 0 1px 3px rgba(0,0,0,.3); }
  .switch input:checked + .track { background: var(--blue); }
  .switch input:checked + .track:before { transform: translateX(23px); }
  .switch input:disabled + .track { opacity: .35; cursor: not-allowed; }
  input:disabled { opacity: .35; }
  .merge-box { border: 1.5px solid var(--border); border-radius: 12px; padding: 6px 14px 12px; margin-top: 16px; background: var(--surface2); }
  .merge-head { display: flex; align-items: center; gap: 12px; font-size: 16px; font-weight: 700; color: var(--text); margin: 12px 0 4px; cursor: pointer; }
  .add-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 4px; }

  progress { width: 100%; height: 10px; margin-top: 10px; display: none; }
  progress::-webkit-progress-bar { background: #eceff2; border-radius: 99px; }
  progress::-webkit-progress-value { background: var(--red); border-radius: 99px; }

  #msg { display: none; margin-top: 14px; font-size: 14px; line-height: 1.6; white-space: pre-wrap; padding: 13px 15px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface2); }
  #msg.show { display: block; }
  #msg.ok { background: #e9f9f1; border-color: #b7e6cd; color: #0b5c3f; }
  #msg.err { background: #fdecea; border-color: #f3c1bb; color: #8f1d14; }
  .note { margin-top: 14px; background: #eef4fe; border: 1px solid #cfdefc; color: #274b8f; border-radius: 12px; padding: 12px 14px; font-size: 13px; line-height: 1.6; }

  .run { display: flex; align-items: center; gap: 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 11px 13px; margin-bottom: 9px; font-size: 13.5px; box-shadow: var(--shadow); }
  .run.clickable { cursor: pointer; }
  .run.clickable:active { background: var(--surface2); }
  .run .meta { flex: 1; min-width: 0; }
  .run .meta b { display: block; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .run .meta small { color: var(--muted); }
  .badge { font-size: 11px; font-weight: 800; letter-spacing: .4px; padding: 4px 9px; border-radius: 999px; text-transform: uppercase; flex: 0 0 auto; }
  .b-run { background: #fdf3e0; color: var(--amber); }
  .b-ok { background: #e5f6ee; color: var(--green); }
  .b-bad { background: #fdecea; color: var(--red2); }
  .b-que { background: #eceff2; color: var(--muted); }
  .chev { color: #b6bec7; font-size: 18px; font-weight: 700; flex: 0 0 auto; }
  .empty { color: var(--muted); font-size: 13.5px; padding: 8px 2px; }

  .step-row { display: flex; align-items: center; gap: 9px; font-size: 13.5px; padding: 6px 0; border-bottom: 1px dashed var(--border); }
  .step-row:last-child { border-bottom: 0; }
  .step-row .n { color: var(--muted); width: 20px; flex: 0 0 auto; }
  pre.log { background: #0d1117; color: #d6e0ea; border-radius: 12px; padding: 13px; font-size: 11.8px; line-height: 1.5; overflow: auto; max-height: 480px; white-space: pre-wrap; word-break: break-word; margin: 10px 0 4px; }
  pre.log.failed { outline: 2px solid var(--red); }
  .backbtn { margin-bottom: 12px; }
  footer { text-align: center; color: #98a1ab; font-size: 12px; padding: 0 16px 26px; line-height: 1.6; }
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
    <button class="tab" data-go="activity">Activity</button>
    <button class="tab" data-go="settings">Settings</button>
  </div>
</nav>

<main>

  <!-- HOME -->
  <section class="page on" id="pg-home">
    <div class="card">
      <h2>Welcome back, streamer</h2>
      <p>Everything runs on GitHub Actions servers — your phone only sends the command. Add as many video files as you want, or upload directly, then go live.</p>
    </div>

    <div class="grid">
      <div class="card wf-card">
        <div class="wf-ico"><svg viewBox="0 0 24 24"><path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm6 3.2v5.6c0 .6.7 1 1.2.7l4.6-2.8c.5-.3.5-1 0-1.3L11.2 7.5c-.5-.3-1.2.1-1.2.7zM8 18h8v2H8z"/></svg></div>
        <h3>Stream to YouTube</h3>
        <p>One or many pre-recorded videos, played back-to-back in order. Links or direct uploads — intro already baked into each file.</p>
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
      <p>Tap any run to open its full log.</p>
      <div style="height:8px"></div>
      <div id="homeRuns"><div class="empty">Enter your PIN in Settings, then recent runs will show here.</div></div>
    </div>
  </section>

  <!-- GO LIVE -->
  <section class="page" id="pg-golive">
    <div class="pick">
      <div class="pick-card on" data-wf="stream"><h3><i></i>Stream to YouTube</h3><p>Pre-recorded videos — links or uploads, as many as you want</p></div>
      <div class="pick-card" data-wf="subchallenge"><h3><i></i>Sub Challenge</h3><p>Subscriber-names animation stream</p></div>
      <div class="pick-card" data-wf="avatar"><h3><i></i>Avatar Live</h3><p>MR. MASK answers your chat</p></div>
    </div>

    <div class="card">
      <div class="panel on" id="p-stream">
        <label>Stream format</label>
        <div class="seg"><button type="button" class="fmt-btn on" data-fmt="long">Long — 16:9</button><button type="button" class="fmt-btn" data-fmt="short">Short — 9:16</button></div>
        <label>Streaming Soon animation (minutes)</label>
        <input id="in-anim_minutes" type="number" min="1" max="30" value="5">
        <div class="hint">Every stream plays in this order: (1) animated STREAMING SOON screen, (2) your splash image with the STARTING IN countdown, (3) your videos, (4) a 2-minute ending screen with an end timer. Parts 1, 2 and 4 play once only — they are never part of any loop.</div>
        <label>Video files — links play in order, top to bottom (1, 2, 3...). Tick Loop on a video to repeat it.</label>
        <div id="linkRows"></div>
        <div class="add-row">
          <button class="btn btn-ghost btn-small" id="addLinkBtn" type="button">+ Add files (more links)</button>
        </div>
        <label>Or upload a video file directly from this device</label>
        <input type="file" id="upFile" accept="video/*">
        <div class="add-row">
          <button class="btn btn-ghost btn-small" id="upBtn" type="button">Upload file</button>
        </div>
        <progress id="upBar" max="100" value="0"></progress>
        <div class="hint" id="upMsg">Uploaded files are stored in your R2 bucket and added to the list above automatically. Large files upload in chunks — keep this tab open until it finishes.</div>
        <label>Splash image (optional)</label>
        <input id="in-splash_url" placeholder="Drive share link of the splash image">
        <label>Splash countdown (minutes)</label>
        <input id="in-splash_minutes" type="number" min="1" max="30" value="5">
        <div class="hint">The splash image shows with STARTING IN written above a big countdown timer, then your videos start. If you give no image, a plain screen with the same timer is used. Total stream time (everything included) can be at most about 5 hours 50 minutes.</div>
        <label>Or upload the splash image directly from this device</label>
        <input type="file" id="spFile" accept="image/*">
        <div class="add-row">
          <button class="btn btn-ghost btn-small" id="spBtn" type="button">Upload splash image</button>
        </div>
        <progress id="spBar" max="100" value="0"></progress>
        <div class="hint" id="spMsg">The uploaded image link fills the splash box above automatically.</div>
        <div class="merge-box">
          <label class="merge-head"><span class="switch"><input type="checkbox" id="in-merge_loop"><span class="track"></span></span><span>Merge loop — merge all videos into one and loop that</span></label>
          <label>Merge loop count</label>
          <input id="in-merge_plays" type="number" min="1" max="20" value="1" disabled>
          <div class="hint">While Merge loop is ON, the per-video Loop toggles are switched off — only one kind of loop can run at a time. Merge loop applies to the videos only, never to the animation, splash or ending.</div>
        </div>
      </div>

      <div class="panel" id="p-subchallenge">
        <label>Channel ID</label>
        <input id="in-channel_id" placeholder="Paste your channel ID (starts with UC)">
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
      <div class="note"><b>One more step after starting:</b> YouTube holds the feed until you press <b>Go Live</b> in YouTube Studio — auto-start is off. You can follow the run step by step on the Activity page. <b>Preparation takes time:</b> downloading and converting your videos can take around 10 minutes before anything reaches YouTube — that wait is normal, do not cancel the run.</div>
    </div>
  </section>

  <!-- ACTIVITY -->
  <section class="page" id="pg-activity">
    <div class="card">
      <h2>Activity</h2>
      <p>Every workflow run on the repo, newest first. Tap a run to see its steps and the full log — including the failure log when a run fails.</p>
      <div style="height:12px"></div>
      <button class="btn btn-ghost" id="runsBtn" style="width:100%">Refresh activity</button>
      <div style="height:12px"></div>
      <div id="runsList"><div class="empty">Press Refresh — your saved PIN is used automatically.</div></div>
    </div>
  </section>

  <!-- LOG VIEW -->
  <section class="page" id="pg-logs">
    <button class="btn btn-ghost btn-small backbtn" id="backBtn">&larr; Back to Activity</button>
    <div class="card">
      <h2 id="logTitle">Run log</h2>
      <p id="logMeta"></p>
      <div style="height:8px"></div>
      <div id="logBody"><div class="empty">Loading log...</div></div>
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
  </section>

</main>

<footer>YT Stream Panel · Cloudflare Workers + GitHub Actions<br>Keep streams public and saved as VOD if you want the watch hours to count.</footer>

<script>
var $ = function (id) { return document.getElementById(id); };
var currentWf = "stream";
var lastRuns = [];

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
$("in-channel_id").value = localStorage.getItem("yt_channel") || "";
$("in-channel_id").addEventListener("change", function (e) { localStorage.setItem("yt_channel", e.target.value.trim()); });
$("clearPin").addEventListener("click", function () { localStorage.removeItem("yt_pin"); $("pin").value = ""; });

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

/* ---------- Multi-link rows ---------- */
function addLinkRow(value) {
  var wrap = document.createElement("div"); wrap.className = "link-row";
  var top = document.createElement("div"); top.className = "link-top";
  var inp = document.createElement("input");
  inp.type = "text"; inp.className = "link-input";
  inp.placeholder = "Drive share link or Dropbox (dl=1) link";
  if (value) inp.value = value;
  var del = document.createElement("button"); del.type = "button"; del.textContent = "\u00d7";
  del.addEventListener("click", function () {
    if (document.querySelectorAll(".link-row").length > 1) wrap.remove();
    else inp.value = "";
  });
  top.appendChild(inp); top.appendChild(del);
  var controls = document.createElement("div"); controls.className = "link-controls";
  var lc = document.createElement("span"); lc.className = "lc-label"; lc.textContent = "Loop";
  var sw = document.createElement("label"); sw.className = "switch";
  var tg = document.createElement("input"); tg.type = "checkbox"; tg.className = "row-loop";
  var track = document.createElement("span"); track.className = "track";
  sw.appendChild(tg); sw.appendChild(track);
  var cnt = document.createElement("input"); cnt.type = "number"; cnt.className = "row-count";
  cnt.min = "1"; cnt.max = "20"; cnt.value = "1"; cnt.disabled = true; cnt.title = "Times this video plays";
  var times = document.createElement("span"); times.className = "lc-times"; times.textContent = "times";
  tg.addEventListener("change", function () { cnt.disabled = !tg.checked; });
  controls.appendChild(lc); controls.appendChild(sw); controls.appendChild(cnt); controls.appendChild(times);
  wrap.appendChild(top); wrap.appendChild(controls);
  $("linkRows").appendChild(wrap);
  applyMergeState();
  return inp;
}
addLinkRow("");
$("addLinkBtn").addEventListener("click", function () { var i = addLinkRow(""); i.focus(); });

/* ---------- Format picker + merge loop exclusivity ---------- */
var selectedFmt = "long";
document.querySelectorAll(".fmt-btn").forEach(function (b) {
  b.addEventListener("click", function () {
    selectedFmt = b.getAttribute("data-fmt");
    document.querySelectorAll(".fmt-btn").forEach(function (x) { x.classList.toggle("on", x === b); });
  });
});
function applyMergeState() {
  var m = $("in-merge_loop"); if (!m) return;
  var on = m.checked;
  $("in-merge_plays").disabled = !on;
  var rows = document.querySelectorAll(".link-row");
  for (var i = 0; i < rows.length; i++) {
    var tg = rows[i].querySelector(".row-loop");
    var cnt = rows[i].querySelector(".row-count");
    if (tg) tg.disabled = on;
    if (cnt) cnt.disabled = on || !(tg && tg.checked);
  }
}
$("in-merge_loop").addEventListener("change", applyMergeState);

function collectUrls() {
  var inputs = document.querySelectorAll(".link-input");
  var out = [];
  for (var i = 0; i < inputs.length; i++) {
    var v = inputs[i].value.trim();
    if (v) out.push(v);
  }
  return out;
}

/* ---------- Direct upload (chunked, via this Worker into R2) ---------- */
var CHUNK = 10 * 1024 * 1024;
function upHeaders(extra) {
  var h = { "X-Pin": $("pin").value };
  if (extra) for (var k in extra) h[k] = extra[k];
  return h;
}
$("upBtn").addEventListener("click", function () {
  var f = $("upFile").files[0];
  if (!f) { $("upMsg").textContent = "Choose a video file first."; return; }
  if (!$("pin").value) { $("upMsg").textContent = "Set your PIN in the Settings tab first."; return; }
  var btn = $("upBtn"); btn.disabled = true;
  var bar = $("upBar"); bar.style.display = "block"; bar.value = 0;
  var key = "", uploadId = "";
  $("upMsg").textContent = "Starting upload of " + f.name + " ...";
  fetch("/api/upload/init", {
    method: "POST",
    headers: upHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ filename: f.name, contentType: f.type || "video/mp4" })
  }).then(function (r) {
    return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
  }).then(function (init) {
    key = init.key; uploadId = init.uploadId;
    var parts = [];
    var total = Math.max(1, Math.ceil(f.size / CHUNK));
    var idx = 0;
    function next() {
      if (idx >= total) {
        return fetch("/api/upload/complete", {
          method: "POST",
          headers: upHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ key: key, uploadId: uploadId, parts: parts })
        }).then(function (r) {
          return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
        }).then(function (done) {
          bar.value = 100;
          $("upMsg").textContent = "Upload complete — the file link was added to the list above.";
          addLinkRow(done.url);
        });
      }
      var partNo = idx + 1;
      var blob = f.slice(idx * CHUNK, Math.min(f.size, (idx + 1) * CHUNK));
      return fetch("/api/upload/part", {
        method: "POST",
        headers: upHeaders({ "X-Key": key, "X-Upload-Id": uploadId, "X-Part": String(partNo) }),
        body: blob
      }).then(function (r) {
        return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
      }).then(function (part) {
        parts.push({ partNumber: part.partNumber, etag: part.etag });
        idx++;
        bar.value = Math.round((idx / total) * 100);
        $("upMsg").textContent = "Uploading " + f.name + " — part " + idx + " of " + total + " (" + bar.value + "%)";
        return next();
      });
    }
    return next();
  }).catch(function (e) {
    $("upMsg").textContent = "Upload failed: " + e.message;
    if (key && uploadId) {
      fetch("/api/upload/abort", {
        method: "POST",
        headers: upHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ key: key, uploadId: uploadId })
      }).catch(function () {});
    }
  }).finally(function () { btn.disabled = false; });
});

/* ---------- Splash image upload (same chunked route into R2) ---------- */
function chunkUpload(file, bar, msgEl, onDone) {
  var key = "", uploadId = "";
  msgEl.textContent = "Starting upload of " + file.name + " ...";
  fetch("/api/upload/init", {
    method: "POST",
    headers: upHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ filename: file.name, contentType: file.type || "application/octet-stream" })
  }).then(function (r) {
    return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
  }).then(function (init) {
    key = init.key; uploadId = init.uploadId;
    var parts = [];
    var total = Math.max(1, Math.ceil(file.size / CHUNK));
    var idx = 0;
    function next() {
      if (idx >= total) {
        return fetch("/api/upload/complete", {
          method: "POST",
          headers: upHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ key: key, uploadId: uploadId, parts: parts })
        }).then(function (r) {
          return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
        }).then(function (done) {
          bar.value = 100;
          onDone(done.url);
        });
      }
      var partNo = idx + 1;
      var blob = file.slice(idx * CHUNK, Math.min(file.size, (idx + 1) * CHUNK));
      return fetch("/api/upload/part", {
        method: "POST",
        headers: upHeaders({ "X-Key": key, "X-Upload-Id": uploadId, "X-Part": String(partNo) }),
        body: blob
      }).then(function (r) {
        return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || ("HTTP " + r.status)); return d; });
      }).then(function (part) {
        parts.push({ partNumber: part.partNumber, etag: part.etag });
        idx++;
        bar.value = Math.round((idx / total) * 100);
        msgEl.textContent = "Uploading " + file.name + " — part " + idx + " of " + total + " (" + bar.value + "%)";
        return next();
      });
    }
    return next();
  }).catch(function (e) {
    msgEl.textContent = "Upload failed: " + e.message;
    if (key && uploadId) {
      fetch("/api/upload/abort", {
        method: "POST",
        headers: upHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ key: key, uploadId: uploadId })
      }).catch(function () {});
    }
  });
}
$("spBtn").addEventListener("click", function () {
  var f = $("spFile").files[0];
  if (!f) { $("spMsg").textContent = "Choose a splash image first."; return; }
  if (!$("pin").value) { $("spMsg").textContent = "Set your PIN in the Settings tab first."; return; }
  var btn = $("spBtn"); btn.disabled = true;
  var bar = $("spBar"); bar.style.display = "block"; bar.value = 0;
  chunkUpload(f, bar, $("spMsg"), function (url) {
    $("in-splash_url").value = url;
    $("spMsg").textContent = "Splash image uploaded — its link is now in the splash box above.";
    btn.disabled = false;
  });
});

/* ---------- Start workflow ---------- */
function collectInputs(wf) {
  if (wf === "stream") {
    var mergeOn = $("in-merge_loop").checked;
    var counts = [];
    var rows = document.querySelectorAll(".link-row");
    for (var i = 0; i < rows.length; i++) {
      var inp = rows[i].querySelector(".link-input");
      if (!inp || !inp.value.trim()) continue;
      var tg = rows[i].querySelector(".row-loop");
      var cnt = rows[i].querySelector(".row-count");
      counts.push(mergeOn ? "1" : ((tg && tg.checked) ? (cnt.value || "1") : "1"));
    }
    return { video_urls: collectUrls().join("\\n"), format: selectedFmt, anim_minutes: ($("in-anim_minutes").value.trim() || "5"), splash_url: $("in-splash_url").value.trim(), splash_minutes: ($("in-splash_minutes").value.trim() || "5"), loop_counts: counts.join(","), merge_loop: mergeOn ? "true" : "false", merge_plays: ($("in-merge_plays").value.trim() || "1") };
  }
  if (wf === "subchallenge") return { channel_id: $("in-channel_id").value.trim() };
  if (wf === "avatar") {
    var inputs = { avatar_name: $("in-avatar_name").value.trim() || "MR. MASK" };
    var v = $("in-avatar_video_url").value.trim();
    if (v) inputs.video_url = v;
    return inputs;
  }
  return {};
}
function show(text, cls) { var m = $("msg"); m.textContent = text; m.className = "show " + (cls || ""); }

$("startBtn").addEventListener("click", function () {
  if (currentWf === "stream" && collectUrls().length === 0) { show("Please add at least one video link above — or upload a file first.", "err"); return; }
  if (currentWf === "subchallenge" && !$("in-channel_id").value.trim()) { show("Please enter your Channel ID first.", "err"); return; }
  var inputs = collectInputs(currentWf);
  var btn = $("startBtn"); btn.disabled = true; btn.textContent = "Starting...";
  show("Starting your stream — sending the command to GitHub Actions...");
  callApi({ workflow: currentWf, inputs: inputs }).then(function () {
    show("Success - the workflow has started. Now open YouTube Studio and press Go Live to push the feed to your channel. You can follow every step on the Activity page.", "ok");
    loadRuns();
  }).catch(function (e) {
    show("Error: " + e.message, "err");
  }).finally(function () { btn.disabled = false; btn.textContent = "GO LIVE — Start workflow"; });
});

/* ---------- Activity + logs ---------- */
function badge(run) {
  if (run.status === "in_progress") return '<span class="badge b-run">Running</span>';
  if (run.status === "queued") return '<span class="badge b-que">Queued</span>';
  if (run.conclusion === "success") return '<span class="badge b-ok">Success</span>';
  if (run.conclusion === "failure") return '<span class="badge b-bad">Failed</span>';
  if (run.conclusion === "cancelled") return '<span class="badge b-que">Cancelled</span>';
  return '<span class="badge b-que">' + (run.conclusion || run.status) + "</span>";
}
function stepBadge(s) {
  if (s.status === "in_progress") return '<span class="badge b-run">Running</span>';
  if (s.conclusion === "success") return '<span class="badge b-ok">OK</span>';
  if (s.conclusion === "failure") return '<span class="badge b-bad">Failed</span>';
  if (s.conclusion === "skipped") return '<span class="badge b-que">Skipped</span>';
  return '<span class="badge b-que">' + (s.conclusion || s.status) + "</span>";
}

function renderRuns(el, runs, limit) {
  el.innerHTML = "";
  var list = limit ? runs.slice(0, limit) : runs;
  if (!list.length) { el.innerHTML = '<div class="empty">No runs found yet.</div>'; return; }
  list.forEach(function (run) {
    var d = document.createElement("div"); d.className = "run clickable";
    var meta = document.createElement("div"); meta.className = "meta";
    var b = document.createElement("b"); b.textContent = run.name;
    var s = document.createElement("small"); s.textContent = new Date(run.created_at).toLocaleString() + " · tap for log";
    meta.appendChild(b); meta.appendChild(s);
    var holder = document.createElement("span"); holder.innerHTML = badge(run);
    var chev = document.createElement("span"); chev.className = "chev"; chev.textContent = "›";
    d.appendChild(meta); d.appendChild(holder.firstChild); d.appendChild(chev);
    d.addEventListener("click", function () { openLogs(run); });
    el.appendChild(d);
  });
}

function loadRuns() {
  if (!$("pin").value) return Promise.resolve();
  return callApi({ action: "runs" }).then(function (data) {
    lastRuns = data.runs;
    renderRuns($("homeRuns"), data.runs, 3);
    renderRuns($("runsList"), data.runs, 0);
  }).catch(function () {});
}

$("runsBtn").addEventListener("click", function () {
  var btn = $("runsBtn"); btn.disabled = true; btn.textContent = "Loading...";
  callApi({ action: "runs" }).then(function (data) {
    lastRuns = data.runs;
    renderRuns($("runsList"), data.runs, 0);
    renderRuns($("homeRuns"), data.runs, 3);
  }).catch(function (e) {
    $("runsList").innerHTML = '<div class="empty">Error: ' + e.message + "</div>";
  }).finally(function () { btn.disabled = false; btn.textContent = "Refresh activity"; });
});

$("backBtn").addEventListener("click", function () { go("activity"); });

function openLogs(run) {
  go("logs");
  $("logTitle").textContent = run.name;
  $("logMeta").innerHTML = new Date(run.created_at).toLocaleString() + " · " + '<a href="' + run.url + '" target="_blank" rel="noopener">Open in GitHub</a>';
  var body = $("logBody");
  body.innerHTML = '<div class="empty">Loading log...</div>';
  callApi({ action: "logs", runId: run.id }).then(function (data) {
    body.innerHTML = "";
    if (!data.jobs.length) { body.innerHTML = '<div class="empty">No jobs found for this run.</div>'; return; }
    data.jobs.forEach(function (job) {
      var h = document.createElement("h3");
      h.style.margin = "12px 0 4px"; h.style.fontSize = "15px";
      h.textContent = "Job: " + job.name;
      body.appendChild(h);
      job.steps.forEach(function (s) {
        var row = document.createElement("div"); row.className = "step-row";
        var n = document.createElement("span"); n.className = "n"; n.textContent = s.number + ".";
        var nm = document.createElement("span"); nm.style.flex = "1"; nm.textContent = s.name;
        var bd = document.createElement("span"); bd.innerHTML = stepBadge(s);
        row.appendChild(n); row.appendChild(nm); row.appendChild(bd.firstChild);
        body.appendChild(row);
      });
      var pre = document.createElement("pre");
      pre.className = "log" + (job.conclusion === "failure" ? " failed" : "");
      pre.textContent = job.log ? job.log : "(Log not available yet — a running job publishes its log after it finishes. Steps above are live.)";
      body.appendChild(pre);
    });
  }).catch(function (e) {
    body.innerHTML = '<div class="empty">Error loading log: ' + e.message + "</div>";
  });
}

loadRuns();
</script>
</body>
</html>`;
