// Init
const VIDEO_QUALITY = ["best", "1080p", "720p", "480p", "360p", "240p", "144p"];
const AUDIO_QUALITY = ["best", "320", "192", "128", "96", "64"];
const VIDEO_FORMAT = ["mp4", "best", "mkv", "webm", "avi", "mov"];
const AUDIO_FORMAT = ["mp3", "best", "m4a", "aac", "flac", "wav", "opus"];

const qSel = document.getElementById("qualitySelect");
const fSel = document.getElementById("formatSelect");

function switchTab(button) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.remove("active");
  });

  button.classList.add("active");
}
function clearInput() {
  const input = document.getElementById("youtubeUrl");
  input.value = "";
  showPreviewPlaceholder();
  input.focus();
}
function showPreviewPlaceholder() {
  document.getElementById("preview-content").innerHTML = `
    <div class="preview-placeholder">
      <div class="placeholder-icon">🔍</div>
      <p>Paste a YouTube link above to view video metadata and formats.</p>
    </div>`;
}

function populateSelects(isAudio) {
  const qs = isAudio ? AUDIO_QUALITY : VIDEO_QUALITY;
  const fs = isAudio ? AUDIO_FORMAT : VIDEO_FORMAT;

  qSel.innerHTML = qs
    .map(
      (v) =>
        `<option value="${v}">${v === "best" ? "Best available" : isAudio ? v + " kbps" : v}</option>`,
    )
    .join("");

  fSel.innerHTML = fs
    .map(
      (v) =>
        `<option value="${v}">${v === "best" ? "Best available (no re-encode)" : v.toUpperCase()}</option>`,
    )
    .join("");
}
populateSelects(false);

const videoBtn = document.getElementById("videoBtn");
const audioBtn = document.getElementById("audioBtn");

function setDownloadType(type) {
  videoBtn.classList.remove("active");
  audioBtn.classList.remove("active");

  if (type === "video") {
    videoBtn.classList.add("active");
    populateSelects(false);
  } else {
    audioBtn.classList.add("active");
    populateSelects(true);
  }
}
populateSelects(false);

document.querySelectorAll(".media-toggle-btn").forEach((r) => {
  r.addEventListener("click", () => {
    populateSelects(r.value === "audio");
    schedulePreview();
  });
});
document.querySelectorAll(".tab-btn").forEach((r) => {
  r.addEventListener("click", schedulePreview);
});
document
  .getElementById("youtubeUrl")
  .addEventListener("input", schedulePreview);
qSel.addEventListener("change", schedulePreview);
fSel.addEventListener("change", schedulePreview);

// ── Helpers ──────────────────────────────────────────────
function escHtml(s) {
  return (s ?? "")
    .toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtDuration(sec) {
  if (sec === null || sec === undefined) return "—";
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function fmtViews(n) {
  if (n === null || n === undefined) return "—";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B views";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M views";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K views";
  return n + " views";
}

function fmtDate(d) {
  if (!d || d.length !== 8) return "—";
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

function fmtBytes(n) {
  if (!n) return null;
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  n = Number(n);
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return n.toFixed(1) + " " + units[i];
}

// ── Preview ──────────────────────────────────────────────
let previewTimer = null;
let previewAbort = null;
let lastPreviewMeta = { title: "", thumbnail: "", channel: "" };

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(fetchPreview, 450);
}

function setPreviewOpen(open) {
  document.getElementById("preview-section").classList.toggle("open", open);
}

async function fetchPreview() {
  const url = document.getElementById("youtubeUrl").value.trim();
  const previewContent = document.getElementById("preview-content");

  if (!url) {
    showPreviewPlaceholder();
    return;
  }

  const mode = document.querySelector(".tab-btn.active").value;
  const media = document.querySelector(".media-toggle-btn.active").value;
  const quality = qSel.value;
  const fmt = fSel.value;

  setPreviewOpen(true);
  previewContent.innerHTML = renderSkeleton(mode);

  if (previewAbort) previewAbort.abort();
  previewAbort = new AbortController();

  try {
    const res = await fetch("/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url,
        mode,
        media_type: media,
        quality,
        format: fmt,
      }),
      signal: previewAbort.signal,
    });
    const data = await res.json();

    if (data.error) {
      previewContent.innerHTML = `<div class="preview-error">⚠ Unable to fetch preview</div>`;
      return;
    }

    lastPreviewMeta = {
      title: data.title || "",
      thumbnail: data.thumbnail || "",
      channel: data.channel || "",
    };

    previewContent.innerHTML =
      data.type === "playlist"
        ? renderPlaylistPreview(data, quality, fmt)
        : renderSinglePreview(data, quality, fmt, media);
  } catch (e) {
    if (e.name === "AbortError") return;
    previewContent.innerHTML = `<div class="preview-error">⚠ Unable to fetch preview</div>`;
  }
}

function renderSkeleton(mode) {
  if (mode === "playlist") {
    return `
            <div class="playlist-head">
              <div class="skeleton" style="width:120px;height:68px;flex:0 0 120px;"></div>
              <div style="flex:1;display:flex;flex-direction:column;gap:8px;justify-content:center;">
                <div class="skeleton" style="height:14px;width:60%;"></div>
                <div class="skeleton" style="height:10px;width:40%;"></div>
              </div>
            </div>
            <div class="playlist-strip">
              ${Array(5)
                .fill(
                  '<div class="skeleton" style="width:108px;height:61px;flex:0 0 108px;"></div>',
                )
                .join("")}
            </div>`;
  }
  return `
          <div class="preview-card">
            <div class="skeleton preview-thumb-wrap"></div>
            <div class="preview-info">
              <div class="skeleton" style="height:14px;width:80%;"></div>
              <div class="skeleton" style="height:10px;width:40%;margin-top:6px;"></div>
              <div class="skeleton" style="height:10px;width:30%;margin-top:6px;"></div>
            </div>
          </div>`;
}

function renderSinglePreview(data, quality, fmt, media) {
  let badge = media === "audio" ? "AUDIO" : "VIDEO";
  let badgeCls = "";
  if (data.is_live) {
    badge = "LIVE";
    badgeCls = "live";
  } else if (data.is_shorts) {
    badge = "SHORTS";
  }
  const size = fmtBytes(data.filesize);

  return `
          <div class="preview-card">
            <div class="preview-thumb-wrap">
              <img src="${data.thumbnail || ""}" onerror="this.style.display='none'" />
              <span class="badge-tag ${badgeCls}">${badge}</span>
            </div>
            <div class="preview-info">
              <div class="preview-title">${escHtml(data.title)}</div>
              <div class="preview-meta">${escHtml(data.channel)}</div>
              <div class="preview-meta">${fmtDuration(data.duration)} • ${fmtViews(data.view_count)}</div>
              <div class="preview-meta">${fmtDate(data.upload_date)}${data.resolution ? " • " + escHtml(data.resolution) : ""}</div>
              ${data.description ? `<div class="preview-desc">${escHtml(data.description)}</div>` : ""}
            </div>
          </div>
          <div class="preview-footer">
            <span>Quality: <b>${escHtml(quality)}</b></span>
            <span>Format: <b>${escHtml(fmt.toUpperCase())}</b></span>
            ${size ? `<span>Est. size: <b>${size}</b></span>` : ""}
          </div>`;
}

function renderPlaylistPreview(data, quality, fmt) {
  const strip = data.videos
    .map((v, i) => {
      if (i === 4 && data.more_count > 0) {
        return `
                <div class="strip-item">
                  <div class="strip-thumb strip-more">+${data.more_count}<br />more</div>
                </div>`;
      }
      return `
              <div class="strip-item">
                <div class="strip-thumb">
                  <img src="${v.thumbnail || ""}" onerror="this.style.display='none'" />
                  ${v.duration !== null && v.duration !== undefined ? `<span class="strip-dur">${fmtDuration(v.duration)}</span>` : ""}
                </div>
                <div class="strip-title">${escHtml(v.title)}</div>
              </div>`;
    })
    .join("");

  return `
          <div class="playlist-head">
            <div class="preview-thumb-wrap" style="flex:0 0 120px;">
              <img src="${data.thumbnail || ""}" onerror="this.style.display='none'" />
            </div>
            <div class="preview-info">
              <div class="preview-title">${escHtml(data.title)}</div>
              <div class="preview-meta">${escHtml(data.channel)}</div>
              <div class="preview-meta">${data.video_count} videos${data.total_duration ? " • " + fmtDuration(data.total_duration) : ""}</div>
            </div>
          </div>
          <div class="playlist-strip">${strip}</div>
          <div class="preview-footer">
            <span>Quality: <b>${escHtml(quality)}</b></span>
            <span>Format: <b>${escHtml(fmt.toUpperCase())}</b></span>
          </div>`;
}

// ── Form gathering / submit (Download Now / Add to Queue) ─────────
function gatherFormValues() {
  return {
    url: document.getElementById("youtubeUrl").value.trim(),
    mode: document.querySelector(".tab-btn.active").value,
    media_type: document.querySelector(".media-toggle-btn.active").value,
    quality: qSel.value,
    format: fSel.value,
    output_dir: "youtube downloads",
  };
}

async function submitJob(endpoint) {
  const vals = gatherFormValues();
  if (!vals.url) {
    alert("Please enter a YouTube URL.");
    return;
  }
  const body = { ...vals, ...lastPreviewMeta };
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (data.error) {
      notify.error("Couldn't Start Download", data.error);
      alert(data.error);
      return;
    }
  } catch (e) {
    notify.error("Connection Error", "Could not reach the server.");
    alert("Could not reach the server.");
    return;
  }
  fetchQueueState();
}

function downloadNow() {
  submitJob("/download");
}
function addToQueue() {
  submitJob("/queue/add");
}

// ── Queue / History rendering ──────────────────────────────────
function switchActivityTab(tabName) {
  document
    .querySelectorAll(".activity-tab-btn")
    .forEach((btn) => btn.classList.remove("active"));
  document
    .querySelectorAll(".activity-tab-content")
    .forEach((content) => content.classList.remove("active"));

  if (tabName === "queue") {
    document
      .querySelector('.activity-tab-btn[onclick*="queue"]')
      .classList.add("active");
    document.getElementById("activity-queue").classList.add("active");
  } else if (tabName === "history") {
    document
      .querySelector('.activity-tab-btn[onclick*="history"]')
      .classList.add("active");
    document.getElementById("activity-history").classList.add("active");
  } else if (tabName === "logs") {
    document.getElementById("log-tab-nav").classList.add("active");
    document.getElementById("activity-logs").classList.add("active");
    const el = document.getElementById("log");
    el.scrollTop = el.scrollHeight;
  }
}

const QUEUE_CACHE_KEY = "ytdl_queue_cache";

function mediaLabel(item) {
  const mt = item.media_type === "audio" ? "Audio" : "Video";
  const fmt = (item.format || "").toString().toUpperCase() || "—";
  const q = item.quality || "—";
  return `${mt} • ${fmt} • ${q}`;
}

function badgeClass(text) {
  const map = {
    Queued: "queued",
    Preparing: "preparing",
    Downloading: "downloading",
    Processing: "processing",
    Completed: "completed",
    Failed: "failed",
    Cancelled: "cancelled",
  };
  return map[text] || "queued";
}

function renderQueue(list) {
  document.getElementById("queue-badge-count").textContent = `(${list.length})`;

  const wrap = document.getElementById("queue-list");
  if (!list.length) {
    wrap.innerHTML = `<div class="queue-empty">No downloads in queue.<br />Paste a YouTube URL to begin.</div>`;
    return;
  }

  wrap.innerHTML = list
    .map(
      (item, idx) => `
          <div class="queue-card">
            <div class="queue-thumb"><img src="${item.thumbnail || ""}" onerror="this.style.display='none'" /></div>
            <div class="queue-info">
              <div class="queue-title">${escHtml(item.title || item.url || "Untitled")}</div>
              <div class="queue-sub">${escHtml(item.channel || "")}</div>
              <div class="queue-sub">${mediaLabel(item)} • ${item.mode === "playlist" ? "Playlist" : "Single"}</div>
            </div>
            <div class="queue-side">
              <span class="status-badge ${badgeClass(item.badge)}"><span class="dot"></span>${item.badge}</span>
              <div class="queue-actions">
                <button onclick="queueStartNow('${item.job_id}')" title="Start Now">▶</button>
                <button onclick="queueMove('${item.job_id}','up')" ${idx === 0 ? "disabled" : ""} title="Move Up">↑</button>
                <button onclick="queueMove('${item.job_id}','down')" ${idx === list.length - 1 ? "disabled" : ""} title="Move Down">↓</button>
                <button onclick="queueDuplicate('${item.job_id}')" title="Duplicate">⧉</button>
                <button onclick="queueRemove('${item.job_id}')" title="Remove">✕</button>
              </div>
            </div>
          </div>`,
    )
    .join("");
}

function renderHistory(list) {
  const wrap = document.getElementById("history-list");
  if (!list.length) {
    wrap.innerHTML = `<div class="history-empty">No downloads yet.</div>`;
    return;
  }

  wrap.innerHTML = list
    .map(
      (item) => `
          <div class="history-card">
            <div class="history-thumb"><img src="${item.thumbnail || ""}" onerror="this.style.display='none'" /></div>
            <div class="history-info">
              <div class="history-title">${escHtml(item.title || item.url || "Untitled")}</div>
              <div class="history-sub">${mediaLabel(item)} • ${item.mode === "playlist" ? "Playlist" : "Single"}</div>
              <div class="history-actions">
                <span class="status-badge ${badgeClass(item.badge)}"><span class="dot"></span>${item.badge}</span>
                ${
                  item.badge === "Failed"
                    ? `<button onclick="queueRetry('${item.job_id}')" title="Retry">↻</button>`
                    : `<button onclick="queueDuplicate('${item.job_id}')" title="Download again">⧉</button>`
                }
              </div>
            </div>
          </div>`,
    )
    .join("");
}

let queuePollTimer = null;
let currentPollTimer = null;
let activeCurrentJobId = null;

function startQueuePolling() {
  fetchQueueState();
  clearInterval(queuePollTimer);
  queuePollTimer = setInterval(fetchQueueState, 1500);
}

async function fetchQueueState() {
  let data;
  try {
    const res = await fetch("/queue");
    data = await res.json();
  } catch (e) {
    return;
  }

  try {
    localStorage.setItem(QUEUE_CACHE_KEY, JSON.stringify(data.queue || []));
  } catch (e) {
    /* localStorage unavailable */
  }

  renderQueue(data.queue || []);
  renderHistory(data.history || []);

  if (data.current) {
    if (data.current.job_id !== activeCurrentJobId) {
      activeCurrentJobId = data.current.job_id;
      renderDownloadCard({
        status: "running",
        phase: data.current.phase || "preparing",
        is_playlist: data.current.mode === "playlist",
        quality: data.current.quality,
        format: data.current.format,
        title: data.current.title,
        thumbnail: data.current.thumbnail,
        channel: data.current.channel,
      });
      startCurrentPolling(activeCurrentJobId);
    }
  } else {
    if (activeCurrentJobId) {
      activeCurrentJobId = null;
      clearInterval(currentPollTimer);
    }
    showDownloadPlaceholder();
  }
}

function showDownloadPlaceholder() {
  document.getElementById("download-card").innerHTML = `
    <div class="download-placeholder">
      <div class="placeholder-icon"><svg width="30px" height="30px" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" stroke="#ffffff">
        <path d="M3 15C3 17.8284 3 19.2426 3.87868 20.1213C4.75736 21 6.17157 21 9 21H15C17.8284 21 19.2426 21 20.1213 20.1213C21 19.2426 21 17.8284 21 15" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M12 3V16M12 16L16 11.625M12 16L8 11.625" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg></div>
      <p>No active download running. Trigger a download to watch progress.</p>
    </div>`;
}

function startCurrentPolling(job_id) {
  clearInterval(currentPollTimer);
  poll(job_id);
  currentPollTimer = setInterval(() => poll(job_id), 700);
}

const PHASE_LABELS = {
  preparing: "Preparing",
  downloading: "Downloading",
  merging: "Merging",
  converting: "Converting",
  finished: "Finished",
  error: "Error",
};

async function poll(job_id) {
  const res = await fetch(`/status/${job_id}`);
  const data = await res.json();

  renderLog(data.log || []);
  renderDownloadCard(data);

  if (data.status === "done" || data.status === "error") {
    clearInterval(currentPollTimer);
    activeCurrentJobId = null;

    if (data.status === "done") {
      if (data.is_playlist) {
        window.notify?.events.playlistFinished(
          data.playlist_title || data.title,
        );
      } else {
        window.notify?.events.downloadCompleted(data.title);
      }
    } else {
      window.notify?.events.downloadFailed(
        data.title ? `${data.title} could not be downloaded.` : undefined,
      );
    }

    fetchQueueState();
  }
}

function renderDownloadCard(data) {
  const wrap = document.getElementById("download-card");
  const isPlaylist = !!data.is_playlist;
  const phase =
    data.status === "done"
      ? "finished"
      : data.status === "error"
        ? "error"
        : data.phase || "preparing";
  const badgeCls =
    phase === "finished" ? "done" : phase === "error" ? "error" : "running";
  const barCls = phase === "finished" ? "done" : "";

  const overallPct = isPlaylist
    ? data.playlist_percent || 0
    : data.percent || 0;
  const videoPct = data.percent || 0;
  const downloadedSize = fmtBytes(data.downloaded_bytes) || "0 MB";
  const totalSize = fmtBytes(data.total_bytes) || "—";

  let html = `<div class="dl-card-title">Current Download</div>`;

  if (isPlaylist) {
    html += `
            <div class="playlist-overall">
              <div class="dl-head">
                <div class="dl-thumb"><img src="${data.thumbnail || ""}" onerror="this.style.display='none'" /></div>
                <div style="flex:1;min-width:0;">
                  <div class="dl-title">${escHtml(data.playlist_title || data.title || "Playlist")}</div>
                  <div class="dl-sub">${escHtml(data.channel || "")}</div>
                  <div class="dl-sub">Video ${data.playlist_index || 0} / ${data.playlist_total || 0}</div>
                </div>
              </div>
              <div class="dl-bar-wrap"><div class="dl-bar ${barCls}" style="width:${overallPct}%;"></div></div>
              <div class="dl-stats"><span>Overall progress: <b>${overallPct.toFixed(1)}%</b></span></div>
            </div>
            <div class="dl-current-label">Currently downloading</div>`;
  }

  html += `
          <div class="dl-head">
            <div class="dl-thumb"><img src="${data.current_thumbnail || data.thumbnail || ""}" onerror="this.style.display='none'" /></div>
            <div style="flex:1;min-width:0;">
              <div class="dl-title">${escHtml(data.current_title || data.title || "Fetching info…")}</div>
              <div class="dl-sub">${escHtml(data.channel || "")}</div>
            </div>
          </div>
          <div class="dl-bar-wrap"><div class="dl-bar ${barCls}" style="width:${isPlaylist ? videoPct : overallPct}%;"></div></div>
          <div class="dl-stats">
            <span><b>${(isPlaylist ? videoPct : overallPct).toFixed(1)}%</b></span>
            <span>Speed: <b>${data.speed || "—"}</b></span>
            <span>ETA: <b>${data.eta || "—"}</b></span>
            <span>${downloadedSize} / ${totalSize}</span>
            <span>Format: <b>${(data.format || "").toString().toUpperCase() || "—"}</b></span>
            <span>Quality: <b>${data.quality || "—"}</b></span>
          </div>
          <div class="status-badge ${badgeCls}" style="margin-top:12px;">
            <span class="dot"></span>
            <span>${PHASE_LABELS[phase] || phase}</span>
          </div>`;

  wrap.innerHTML = html;
}

function renderLog(lines) {
  const el = document.getElementById("log");
  if (!el) return;
  el.innerHTML = lines
    .map((line) => {
      let cls = "";
      if (line.startsWith("✓") || line.startsWith("[finished]"))
        cls = "line-done";
      else if (line.startsWith("✗") || line.startsWith("[error]"))
        cls = "line-error";
      else if (line.startsWith("⚠")) cls = "line-warn";
      else if (line.startsWith("[downloading]")) cls = "line-dl";
      else if (/^─+$/.test(line.trim())) cls = "line-sep";
      return `<div class="${cls}">${escHtml(line)}</div>`;
    })
    .join("");
  el.scrollTop = el.scrollHeight;
}

// ── Boot ───────────────────────────────────────────────────────
try {
  const cached = JSON.parse(localStorage.getItem(QUEUE_CACHE_KEY) || "[]");
  if (Array.isArray(cached) && cached.length) renderQueue(cached);
} catch (e) {}
startQueuePolling();
//ok
