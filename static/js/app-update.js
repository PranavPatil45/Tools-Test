// ============================================================
// app-update.js
// GitHub-release update system for the application itself.
//
// Talks to:  /api/version, /api/check-update, /api/release-notes,
//            /api/download-update, /api/update-progress,
//            /api/cancel-update, /api/install-update
// (all new — see update_manager.py / app.py)
//
// Fully additive: does not read/write anything settings-updates.js,
// notifications.js, or theme.js already own. Uses window.notify if
// present, but works fine without it.
//
// Include this file + app-update.css on every page (index.html AND
// settings.html) so the startup check / "What's New" modal fire
// regardless of which page the user lands on first.
// ============================================================

(function () {
  "use strict";

  const LAST_SEEN_KEY = "mediaTools.lastSeenVersion";
  const AUTO_CHECK_KEY = "ytdl_upd_auto_check"; // same key settings-updates.js already writes to

  let pollTimer = null;

  // ── small helpers ──────────────────────────────────────────────
  function escHtml(s) {
    return (s ?? "")
      .toString()
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function fmtBytes(n) {
    if (!n) return "—";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    n = Number(n);
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return n.toFixed(1) + " " + units[i];
  }

  function getAutoCheckEnabled() {
    try {
      const raw = localStorage.getItem(AUTO_CHECK_KEY);
      return raw === null ? true : raw === "true"; // default ON
    } catch (e) {
      return true;
    }
  }

  // Renders GitHub-flavored-ish markdown release notes as safe plain text
  // paragraphs/bullets — no HTML injection, no external markdown lib needed.
  function renderReleaseNotes(raw) {
    const lines = (raw || "No release notes provided.").split("\n");
    return lines
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return "";
        if (/^[-*]\s+/.test(trimmed)) {
          return `<li>${escHtml(trimmed.replace(/^[-*]\s+/, ""))}</li>`;
        }
        if (/^#{1,3}\s+/.test(trimmed)) {
          return `<div class="aup-notes-heading">${escHtml(trimmed.replace(/^#{1,3}\s+/, ""))}</div>`;
        }
        return `<p>${escHtml(trimmed)}</p>`;
      })
      .join("");
  }

  // ── modal shell (shared by "What's New" and "Release Notes") ────
  function openModal({ title, bodyHtml, footerHtml, onClose }) {
    const overlay = document.createElement("div");
    overlay.className = "aup-modal-overlay";
    overlay.innerHTML = `
      <div class="aup-modal" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
        <div class="aup-modal-head">
          <div class="aup-modal-title">${escHtml(title)}</div>
          <button type="button" class="aup-modal-close" aria-label="Close">
            <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        <div class="aup-modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="aup-modal-foot">${footerHtml}</div>` : ""}
      </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add("open"));

    function close() {
      overlay.classList.remove("open");
      setTimeout(() => overlay.remove(), 180);
      document.removeEventListener("keydown", onKey);
      if (onClose) onClose();
    }
    function onKey(e) {
      if (e.key === "Escape") close();
    }
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
    overlay.querySelector(".aup-modal-close").addEventListener("click", close);
    document.addEventListener("keydown", onKey);

    return { el: overlay, close };
  }

  // ── "What's New" modal (shown once per version) ──────────────────
  async function maybeShowWhatsNew() {
    let versionData;
    try {
      const res = await fetch("/api/version");
      versionData = await res.json();
    } catch (e) {
      return;
    }
    const currentVersion = versionData.version;
    if (!currentVersion) return;

    let lastSeen = null;
    try {
      lastSeen = localStorage.getItem(LAST_SEEN_KEY);
    } catch (e) {}

    // First-ever run: just record the version silently, nothing to show.
    if (lastSeen === null) {
      try {
        localStorage.setItem(LAST_SEEN_KEY, currentVersion);
      } catch (e) {}
      return;
    }
    if (lastSeen === currentVersion) return;

    let notes = {
      version: currentVersion,
      published_at: "",
      release_notes: "",
    };
    try {
      const res = await fetch("/api/release-notes");
      if (res.ok) {
        const data = await res.json();
        if (!data.error) notes = data;
      }
    } catch (e) {
      /* if we can't fetch notes, still show the modal with just the version */
    }

    const body = `
      <div class="aup-whatsnew-version">Version ${escHtml(currentVersion)}</div>
      ${notes.published_at ? `<div class="aup-whatsnew-date">Released ${escHtml(new Date(notes.published_at).toLocaleDateString())}</div>` : ""}
      <div class="aup-notes-scroll">${renderReleaseNotes(notes.release_notes)}</div>`;

    const { close } = openModal({
      title: "What's New",
      bodyHtml: body,
      footerHtml: `<button type="button" class="aup-btn primary" id="aup-whatsnew-continue">Continue</button>`,
    });

    document
      .getElementById("aup-whatsnew-continue")
      .addEventListener("click", () => {
        try {
          localStorage.setItem(LAST_SEEN_KEY, currentVersion);
        } catch (e) {}
        close();
      });
  }

  // ── nav badge + toast on startup check ────────────────────────────
  function setNavBadge(on) {
    document.querySelectorAll(".nav-item").forEach((item) => {
      const label = item.textContent.trim();
      if (label !== "Settings") return;
      let badge = item.querySelector(".aup-nav-dot");
      if (on && !badge) {
        badge = document.createElement("span");
        badge.className = "aup-nav-dot";
        item.appendChild(badge);
      } else if (!on && badge) {
        badge.remove();
      }
    });
  }

  async function runStartupCheck() {
    if (!getAutoCheckEnabled()) return;
    try {
      const res = await fetch("/api/check-update");
      const data = await res.json();
      if (data.error) return; // fail silently on startup — don't nag about network errors
      if (data.update_available) {
        setNavBadge(true);
        window.notify?.info?.(
          "New version available!",
          `Version ${data.latest_version} is ready to download.`,
        );
      }
    } catch (e) {
      /* offline / GitHub unreachable — stay silent on startup */
    }
  }

  // ── Release notes modal (manual "View Release Notes" trigger) ────
  async function showReleaseNotesModal() {
    const body = document.createElement("div");
    body.innerHTML = `<div class="aup-notes-scroll"><p>Loading release notes…</p></div>`;
    const { el } = openModal({
      title: "Release Notes",
      bodyHtml: body.innerHTML,
    });

    try {
      const res = await fetch("/api/release-notes");
      const data = await res.json();
      const target = el.querySelector(".aup-notes-scroll");
      if (data.error) {
        target.innerHTML = `<p class="aup-error-text">${escHtml(data.error)}</p>`;
        return;
      }
      target.innerHTML = `
        <div class="aup-whatsnew-version">Version ${escHtml(data.version)}</div>
        ${data.published_at ? `<div class="aup-whatsnew-date">Released ${escHtml(new Date(data.published_at).toLocaleDateString())}</div>` : ""}
        ${renderReleaseNotes(data.release_notes)}`;
    } catch (e) {
      el.querySelector(".aup-notes-scroll").innerHTML =
        `<p class="aup-error-text">Couldn't load release notes. Check your connection.</p>`;
    }
  }

  // ── Application Update card (Settings → Updates panel) ────────────
  // Renders into #app-update-card if present on the page (settings.html).
  // Independent from settings-updates.js's yt-dlp/ffmpeg component cards.

  let cardState = { checked: false, data: null };

  function cardRoot() {
    return document.getElementById("app-update-card");
  }

  function renderCardIdle(message) {
    const root = cardRoot();
    if (!root) return;
    root.innerHTML = `
      <div class="upd-card aup-card">
        <div class="upd-card-title">Application Update (GitHub)</div>
        <div class="aup-row">
          <div class="aup-row-text">
            <div class="aup-row-title">${escHtml(message || "Checking for the latest release…")}</div>
          </div>
          <button type="button" class="upd-btn" id="aup-check-btn">Check for Updates</button>
        </div>
      </div>`;
    document
      .getElementById("aup-check-btn")
      ?.addEventListener("click", checkAndRenderCard);
  }

  function renderCardError(message) {
    const root = cardRoot();
    if (!root) return;
    root.innerHTML = `
      <div class="upd-card aup-card">
        <div class="upd-card-title">Application Update (GitHub)</div>
        <div class="aup-error-box">
          <span class="aup-error-text">${escHtml(message)}</span>
          <button type="button" class="upd-btn secondary" id="aup-retry-btn">Retry</button>
        </div>
      </div>`;
    document
      .getElementById("aup-retry-btn")
      ?.addEventListener("click", checkAndRenderCard);
  }

  function renderCardUpToDate(currentVersion) {
    const root = cardRoot();
    if (!root) return;
    root.innerHTML = `
      <div class="upd-card aup-card">
        <div class="upd-card-title">Application Update (GitHub)</div>
        <div class="aup-row">
          <div class="aup-row-text">
            <div class="aup-row-title">You're up to date</div>
            <div class="aup-row-sub">Current version: v${escHtml(currentVersion)}</div>
          </div>
          <span class="upd-mini-badge status-ok">Up to Date</span>
        </div>
        <div class="aup-actions">
          <button type="button" class="upd-btn secondary" id="aup-check-btn">Check for Updates</button>
          <button type="button" class="upd-btn secondary" id="aup-notes-btn">View Release Notes</button>
        </div>
      </div>`;
    document
      .getElementById("aup-check-btn")
      ?.addEventListener("click", checkAndRenderCard);
    document
      .getElementById("aup-notes-btn")
      ?.addEventListener("click", showReleaseNotesModal);
  }

  function renderCardUpdateAvailable(data) {
    const root = cardRoot();
    if (!root) return;
    root.innerHTML = `
      <div class="upd-card aup-card">
        <div class="upd-card-title">Application Update (GitHub)</div>
        <div class="aup-row">
          <div class="aup-row-text">
            <div class="aup-row-title">New update available</div>
            <div class="aup-row-sub">
              v${escHtml(data.current_version)} → v${escHtml(data.latest_version)}
              ${data.size ? ` • ${fmtBytes(data.size)}` : ""}
            </div>
          </div>
          <span class="upd-mini-badge status-warn">Update Available</span>
        </div>
        <div class="aup-actions">
          <button type="button" class="upd-btn" id="aup-download-btn">Download Update</button>
          <button type="button" class="upd-btn secondary" id="aup-notes-btn">View Release Notes</button>
        </div>
        <div class="aup-progress-wrap" id="aup-progress-wrap" hidden></div>
      </div>`;
    document
      .getElementById("aup-download-btn")
      ?.addEventListener("click", () => startDownload(data));
    document
      .getElementById("aup-notes-btn")
      ?.addEventListener("click", showReleaseNotesModal);
  }

  async function checkAndRenderCard() {
    if (!cardRoot()) return;
    renderCardIdle("Checking for the latest release…");
    try {
      const res = await fetch("/api/check-update");
      const data = await res.json();
      if (data.error) {
        renderCardError(data.error);
        return;
      }
      cardState = { checked: true, data };
      if (data.update_available) {
        renderCardUpdateAvailable(data);
        setNavBadge(true);
      } else {
        renderCardUpToDate(data.current_version);
        setNavBadge(false);
      }
    } catch (e) {
      renderCardError(
        "Couldn't reach the update server. Check your connection.",
      );
    }
  }

  function renderProgressBar(pct, extra) {
    const wrap = document.getElementById("aup-progress-wrap");
    if (!wrap) return;
    wrap.hidden = false;
    wrap.innerHTML = `
      <div class="aup-progress-track"><div class="aup-progress-fill" style="width:${pct}%;"></div></div>
      <div class="aup-progress-meta">
        <span>${pct.toFixed(0)}%</span>
        <span>${extra || ""}</span>
        <button type="button" class="aup-cancel-link" id="aup-cancel-btn">Cancel</button>
      </div>`;
    document
      .getElementById("aup-cancel-btn")
      ?.addEventListener("click", cancelDownload);
  }

  async function cancelDownload() {
    try {
      await fetch("/api/cancel-update", { method: "POST" });
    } catch (e) {}
    clearInterval(pollTimer);
    if (cardState.data) renderCardUpdateAvailable(cardState.data);
  }

  async function startDownload(data) {
    const btn = document.getElementById("aup-download-btn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Starting…";
    }

    try {
      const res = await fetch("/api/download-update", { method: "POST" });
      const started = await res.json();
      if (started.error) {
        window.notify?.error?.("Download Failed", started.error);
        renderCardUpdateAvailable(data);
        return;
      }
    } catch (e) {
      window.notify?.error?.("Download Failed", "Couldn't reach the server.");
      renderCardUpdateAvailable(data);
      return;
    }

    renderProgressBar(0, "Starting download…");
    clearInterval(pollTimer);
    pollTimer = setInterval(() => pollDownloadProgress(data), 600);
  }

  async function pollDownloadProgress(data) {
    let progress;
    try {
      const res = await fetch("/api/update-progress");
      progress = await res.json();
    } catch (e) {
      return;
    }

    if (progress.status === "downloading") {
      renderProgressBar(
        progress.percent || 0,
        `${fmtBytes(progress.downloaded_bytes)} / ${fmtBytes(progress.total_bytes)}  •  ${progress.speed || ""}`,
      );
    } else if (progress.status === "downloaded") {
      clearInterval(pollTimer);
      renderInstallReady(data);
    } else if (progress.status === "cancelled") {
      clearInterval(pollTimer);
      renderCardUpdateAvailable(data);
    } else if (progress.status === "error") {
      clearInterval(pollTimer);
      window.notify?.error?.(
        "Download Failed",
        progress.error || "Unknown error.",
      );
      renderCardUpdateAvailable(data);
    }
  }

  function renderInstallReady(data) {
    const root = cardRoot();
    if (!root) return;
    window.notify?.success?.(
      "Update downloaded successfully.",
      "Restart to install.",
    );
    root.innerHTML = `
      <div class="upd-card aup-card">
        <div class="upd-card-title">Application Update (GitHub)</div>
        <div class="aup-row">
          <div class="aup-row-text">
            <div class="aup-row-title">Update Ready</div>
            <div class="aup-row-sub">v${escHtml(data.latest_version)} has been downloaded and is ready to install.</div>
          </div>
          <span class="upd-mini-badge status-ok">Ready</span>
        </div>
        <div class="aup-actions">
          <button type="button" class="upd-btn" id="aup-install-btn">Restart to Install</button>
        </div>
      </div>`;
    document
      .getElementById("aup-install-btn")
      ?.addEventListener("click", () => runInstall(data));
  }

  async function runInstall(data) {
    const btn = document.getElementById("aup-install-btn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Installing…";
    }
    try {
      const res = await fetch("/api/install-update", { method: "POST" });
      const result = await res.json();
      if (result.error) {
        window.notify?.error?.("Install Failed", result.error);
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Restart to Install";
        }
        return;
      }
      const root = cardRoot();
      if (root) {
        root.innerHTML = `
          <div class="upd-card aup-card">
            <div class="upd-card-title">Application Update (GitHub)</div>
            <div class="aup-installing">
              <span class="aup-spinner"></span>
              Restarting Media Tools with v${escHtml(data.latest_version)}…
            </div>
          </div>`;
      }
      // The Flask process restarts itself in place (os.execv) — poll
      // /api/version until it's back, then reload the page.
      setTimeout(() => waitForRestart(), 2000);
    } catch (e) {
      window.notify?.error?.("Install Failed", "Couldn't reach the server.");
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Restart to Install";
      }
    }
  }

  async function waitForRestart(attempt) {
    attempt = attempt || 0;
    try {
      const res = await fetch("/api/version", { cache: "no-store" });
      if (res.ok) {
        window.location.reload();
        return;
      }
    } catch (e) {
      /* still restarting */
    }
    if (attempt < 30) setTimeout(() => waitForRestart(attempt + 1), 1000);
  }

  // ── boot ────────────────────────────────────────────────────────
  function init() {
    maybeShowWhatsNew();
    runStartupCheck();
    if (cardRoot()) checkAndRenderCard();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
