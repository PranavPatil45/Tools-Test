// ============================================================
// Settings — Updates
// Fetches live version/update info from GET /api/system-info and
// GET /api/check-updates, and drives POST /api/update/{component}.
// Fully self-contained: does not touch theme.js, settings.js,
// settings-about.js, or any download/queue/preview logic.
// ============================================================

(function () {
  const TOGGLE_KEYS = {
    autoCheck: "ytdl_upd_auto_check",
    notifyAvailable: "ytdl_upd_notify_available",
    autoUpdateYtDlp: "ytdl_upd_auto_yt_dlp",
    autoUpdateFfmpeg: "ytdl_upd_auto_ffmpeg",
    betaReleases: "ytdl_upd_beta_releases",
  };

  const TOGGLE_DEFS = [
    {
      key: "autoCheck",
      label: "Automatically check for updates",
      desc: "Check for new versions each time you open this page.",
      default: true,
    },
    {
      key: "notifyAvailable",
      label: "Notify when updates are available",
      desc: "Show a toast when a newer version is found.",
      default: true,
    },
    {
      key: "autoUpdateYtDlp",
      label: "Automatically update yt-dlp",
      desc: "Keep yt-dlp current without asking.",
      default: false,
    },
    {
      key: "autoUpdateFfmpeg",
      label: "Automatically update FFmpeg",
      desc: "Not yet supported — reserved for a future release.",
      default: false,
    },
    {
      key: "betaReleases",
      label: "Check for beta releases",
      desc: "Include pre-release versions when checking for updates.",
      default: false,
    },
  ];

  const RELEASE_NOTES = [
    {
      version: "1.0.0",
      date: "2026-07-11",
      summary: [
        "Added Appearance settings with theme and accent customization",
        "Added a live About panel with system information",
        "Added the Updates panel with yt-dlp update checking",
        "Improved download queue reliability",
      ],
    },
    {
      version: "0.9.0",
      date: "2026-06-02",
      summary: [
        "Introduced the background download queue and history",
        "Added playlist preview with thumbnail strip",
        "Fixed intermittent progress-bar stalls on large playlists",
      ],
    },
    {
      version: "0.8.0",
      date: "2026-04-18",
      summary: [
        "Added live download preview before starting a job",
        "Improved audio format handling and bitrate selection",
      ],
    },
  ];

  let latestFetchedInfo = null; // { systemInfo, checkUpdates }
  let checkInFlight = false;

  function escHtml(s) {
    return (s ?? "")
      .toString()
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function iconSvg(name) {
    const icons = {
      check: `<polyline points="20 6 9 17 4 12"></polyline>`,
      warn: `<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>`,
      error: `<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16" x2="12.01" y2="16"/>`,
      refresh: `<polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />`,
      components: `<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>`,
      bolt: `<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />`,
      notes: `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/>`,
      toggles: `<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>`,
      history: `<circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 16 14" />`,
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name] || ""}</svg>`;
  }

  // ── localStorage toggle state ─────────────────────────────
  function getToggleValue(def) {
    try {
      const raw = localStorage.getItem(TOGGLE_KEYS[def.key]);
      if (raw === null) return def.default;
      return raw === "true";
    } catch (e) {
      return def.default;
    }
  }

  function setToggleValue(key, value) {
    try {
      localStorage.setItem(TOGGLE_KEYS[key], String(value));
    } catch (e) {
      /* localStorage unavailable */
    }
  }

  // ── Toasts ──────────────────────────────────────────────────
  function ensureToastStack() {
    let stack = document.querySelector(".upd-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.className = "upd-toast-stack";
      document.body.appendChild(stack);
    }
    return stack;
  }

  function showToast(message, status) {
    const stack = ensureToastStack();
    const toast = document.createElement("div");
    toast.className = `upd-toast${status ? " status-" + status : ""}`;
    toast.textContent = message;
    stack.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 220);
    }, 3600);
  }

  // ── Rendering ───────────────────────────────────────────────
  function renderSkeleton() {
    const root = document.getElementById("updates-root");
    if (!root) return;
    root.innerHTML = `
      <div class="upd-skeleton" id="updates-skeleton">
        <div class="upd-card">
          <div class="skeleton" style="height:14px;width:35%;"></div>
          <div class="skeleton" style="height:11px;width:55%;margin-top:14px;"></div>
          <div class="skeleton" style="height:11px;width:45%;margin-top:8px;"></div>
        </div>
        <div class="upd-skel-grid">
          <div class="skeleton" style="height:70px;"></div>
          <div class="skeleton" style="height:70px;"></div>
          <div class="skeleton" style="height:70px;"></div>
        </div>
      </div>`;
  }

  function renderErrorCard() {
    const root = document.getElementById("updates-root");
    if (!root) return;
    root.innerHTML = `
      <div class="upd-error-card">
        <div class="upd-error-icon">${iconSvg("error")}</div>
        <div class="upd-error-text">Unable to retrieve update information.</div>
        <button type="button" class="upd-retry-btn" id="updates-retry-btn">Retry</button>
      </div>`;
    const btn = document.getElementById("updates-retry-btn");
    if (btn) btn.addEventListener("click", () => loadUpdatesPanel(true));
  }

  function statusClassFor(componentUpdateAvailable, checked) {
    if (!checked) return "unsupported";
    return componentUpdateAvailable ? "warn" : "ok";
  }

  function miniBadge(text, cls) {
    return `<span class="upd-mini-badge status-${cls}">${escHtml(text)}</span>`;
  }

  function componentCard({
    shortIcon,
    name,
    installed,
    latest,
    checked,
    updateAvailable,
    unsupported,
  }) {
    let badgeText = "Latest";
    let badgeCls = "ok";
    if (unsupported) {
      badgeText = "Unsupported";
      badgeCls = "unsupported";
    } else if (!checked) {
      badgeText = "Checking…";
      badgeCls = "checking";
    } else if (updateAvailable) {
      badgeText = "Update Available";
      badgeCls = "warn";
    }

    return `
      <div class="upd-component-card">
        <div class="upd-component-icon">${escHtml(shortIcon)}</div>
        <div class="upd-component-body">
          <div class="upd-component-name">${escHtml(name)}</div>
          <div class="upd-component-versions">
            <span>Installed: <b>${escHtml(installed || "—")}</b></span>
            ${!unsupported ? `<span>Latest: <b>${escHtml(latest || "—")}</b></span>` : ""}
          </div>
          ${miniBadge(badgeText, badgeCls)}
        </div>
      </div>`;
  }

  function renderUpdates(systemInfo, checkUpdates, historyList) {
    const root = document.getElementById("updates-root");
    if (!root) return;

    const anyUpdateAvailable =
      checkUpdates.app_update.update_available ||
      checkUpdates.yt_dlp.update_available;

    const heroStatus = anyUpdateAvailable ? "warn" : "ok";
    const heroIconName = anyUpdateAvailable ? "warn" : "check";
    const heroTitle = anyUpdateAvailable
      ? "⚠ Updates available"
      : "✓ Everything is up to date";
    const heroBadgeText = anyUpdateAvailable
      ? "Update Available"
      : "Up to Date";

    const components = [
      componentCard({
        shortIcon: "MT",
        name: "Media Tools",
        installed: checkUpdates.app_update.installed,
        latest: checkUpdates.app_update.latest,
        checked: checkUpdates.app_update.checked,
        updateAvailable: checkUpdates.app_update.update_available,
      }),
      componentCard({
        shortIcon: "Py",
        name: "Python",
        installed: systemInfo.python_version,
        checked: false,
        unsupported: true,
      }),
      componentCard({
        shortIcon: "Fl",
        name: "Flask",
        installed: systemInfo.flask_version,
        checked: false,
        unsupported: true,
      }),
      componentCard({
        shortIcon: "YT",
        name: "yt-dlp",
        installed: checkUpdates.yt_dlp.installed,
        latest: checkUpdates.yt_dlp.latest,
        checked: checkUpdates.yt_dlp.checked,
        updateAvailable: checkUpdates.yt_dlp.update_available,
      }),
      componentCard({
        shortIcon: "FF",
        name: "FFmpeg",
        installed: checkUpdates.ffmpeg.installed,
        checked: false,
        unsupported: true,
      }),
    ].join("");

    const updateRows = [
      {
        id: "yt-dlp",
        name: "yt-dlp",
        installed: checkUpdates.yt_dlp.installed,
        latest: checkUpdates.yt_dlp.latest,
        disabled: !checkUpdates.yt_dlp.update_available,
      },
      {
        id: "ffmpeg",
        name: "FFmpeg",
        installed: checkUpdates.ffmpeg.installed,
        latest: checkUpdates.ffmpeg.installed,
        disabled: false,
      },
      {
        id: "application",
        name: "Media Tools",
        installed: checkUpdates.app_update.installed,
        latest: checkUpdates.app_update.latest,
        disabled: !checkUpdates.app_update.update_available,
      },
    ]
      .map(
        (c) => `
        <div class="upd-update-row" data-component="${c.id}">
          <div class="upd-update-row-info">
            <div class="upd-update-row-name">${escHtml(c.name)}</div>
            <div class="upd-update-row-versions">${escHtml(c.installed || "—")} → ${escHtml(c.latest || "—")}</div>
          </div>
          <button type="button" class="upd-btn secondary upd-update-btn" data-component="${c.id}">
            Update ${escHtml(c.name)}
          </button>
        </div>`,
      )
      .join("");

    const releaseEntries = RELEASE_NOTES.map(
      (r) => `
        <div class="upd-release-entry">
          <div class="upd-release-head">
            <span class="upd-release-version">Version ${escHtml(r.version)}</span>
            <span class="upd-release-date">${escHtml(r.date)}</span>
          </div>
          <ul class="upd-release-summary">
            ${r.summary.map((line) => `<li>${escHtml(line)}</li>`).join("")}
          </ul>
        </div>`,
    ).join("");

    const toggleRows = TOGGLE_DEFS.map((def) => {
      const on = getToggleValue(def);
      return `
        <div class="upd-toggle-row">
          <div>
            <div class="upd-toggle-label">${escHtml(def.label)}</div>
            <div class="upd-toggle-desc">${escHtml(def.desc)}</div>
          </div>
          <button
            type="button"
            class="upd-toggle${on ? " on" : ""}"
            data-toggle-key="${def.key}"
            role="switch"
            aria-checked="${on}"
            aria-label="${escHtml(def.label)}"
          ></button>
        </div>`;
    }).join("");

    const historyRows =
      historyList && historyList.length
        ? historyList
            .map(
              (h) => `
        <div class="upd-history-row">
          <span class="upd-history-date">${escHtml(h.date)}</span>
          <span class="upd-history-detail"><b>${escHtml(h.component)}</b> — ${escHtml(h.status)}</span>
          <span class="upd-history-versions">${escHtml(h.previous_version)} → ${escHtml(h.updated_version)}</span>
        </div>`,
            )
            .join("")
        : `<div class="upd-history-empty">No updates have been applied yet.</div>`;

    root.innerHTML = `
      <!-- 1. Update Status hero -->
      <div class="upd-card upd-hero" id="upd-hero-card">
        <div class="upd-hero-left">
          <div class="upd-hero-icon status-${heroStatus}">${iconSvg(heroIconName)}</div>
          <div>
            <div class="upd-hero-title">${heroTitle}</div>
            <div class="upd-hero-meta">
              <span>Last checked: ${escHtml(checkUpdates.last_checked)}</span>
              <span>Current version: ${escHtml(checkUpdates.app_update.installed)}</span>
              ${anyUpdateAvailable ? `<span>Available: ${escHtml(checkUpdates.yt_dlp.update_available ? checkUpdates.yt_dlp.latest : checkUpdates.app_update.latest)}</span>` : ""}
            </div>
          </div>
        </div>
        <span class="upd-status-badge status-${heroStatus}"><span class="dot"></span>${heroBadgeText}</span>
      </div>

      <!-- 2. Installed Components -->
      <div class="upd-card">
        <div class="upd-card-title">${iconSvg("components")}Installed Components</div>
        <div class="upd-component-grid">${components}</div>
      </div>

      <!-- 3. Check for Updates -->
      <div class="upd-card upd-action-card">
        <div class="upd-action-text">
          Check PyPI for the latest yt-dlp release and re-evaluate every
          component's status.
        </div>
        <button type="button" class="upd-btn" id="upd-check-btn">
          ${iconSvg("refresh")}
          <span>Check for Updates</span>
        </button>
      </div>

      <!-- 4. Update Components -->
      <div class="upd-card">
        <div class="upd-card-title">${iconSvg("bolt")}Update Components</div>
        <div class="upd-update-list">${updateRows}</div>
      </div>

      <!-- 5. Release Notes -->
      <div class="upd-card">
        <div class="upd-card-title">${iconSvg("notes")}Release Notes</div>
        <div class="upd-release-scroll">${releaseEntries}</div>
      </div>

      <!-- 6. Automatic Update Settings -->
      <div class="upd-card">
        <div class="upd-card-title">${iconSvg("toggles")}Automatic Update Settings</div>
        <div class="upd-toggle-list">${toggleRows}</div>
      </div>

      <!-- 7. Update History -->
      <div class="upd-card">
        <div class="upd-card-title">${iconSvg("history")}Update History</div>
        <div class="upd-history-list" id="upd-history-list">${historyRows}</div>
      </div>`;

    wireInteractions();
  }

  function wireInteractions() {
    const checkBtn = document.getElementById("upd-check-btn");
    if (checkBtn)
      checkBtn.addEventListener("click", () => runCheckForUpdates());

    document.querySelectorAll(".upd-update-btn").forEach((btn) => {
      btn.addEventListener("click", () =>
        runComponentUpdate(btn.dataset.component, btn),
      );
    });

    document.querySelectorAll(".upd-toggle").forEach((toggle) => {
      toggle.addEventListener("click", () => {
        const key = toggle.dataset.toggleKey;
        const next = !toggle.classList.contains("on");
        toggle.classList.toggle("on", next);
        toggle.setAttribute("aria-checked", String(next));
        setToggleValue(key, next);
      });
    });
  }

  function setButtonLoading(btn, loadingLabel) {
    if (!btn) return;
    btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="upd-spinner"></span><span>${escHtml(loadingLabel)}</span>`;
  }

  function restoreButton(btn) {
    if (!btn) return;
    btn.disabled = false;
    if (btn.dataset.originalHtml) btn.innerHTML = btn.dataset.originalHtml;
  }

  async function fetchHistory() {
    try {
      const res = await fetch("/api/update-history");
      const data = await res.json();
      return data.history || [];
    } catch (e) {
      return [];
    }
  }

  async function runCheckForUpdates() {
    if (checkInFlight) return;
    checkInFlight = true;
    const btn = document.getElementById("upd-check-btn");
    setButtonLoading(btn, "Checking…");
    showToast("Checking for updates…");

    try {
      const [sysRes, updRes] = await Promise.all([
        fetch("/api/system-info"),
        fetch("/api/check-updates"),
      ]);
      const systemInfo = await sysRes.json();
      const checkUpdates = await updRes.json();

      if (!sysRes.ok || !updRes.ok || systemInfo.error) {
        showToast("Unable to check for updates.", "error");
        return;
      }

      latestFetchedInfo = { systemInfo, checkUpdates };
      const history = await fetchHistory();
      renderUpdates(systemInfo, checkUpdates, history);

      const anyUpdateAvailable =
        checkUpdates.app_update.update_available ||
        checkUpdates.yt_dlp.update_available;
      showToast(
        anyUpdateAvailable
          ? "Updates are available."
          : "Everything is up to date.",
        anyUpdateAvailable ? "warn" : "ok",
      );
    } catch (e) {
      showToast("Unable to check for updates.", "error");
    } finally {
      checkInFlight = false;
    }
  }

  async function runComponentUpdate(componentId, btn) {
    if (!componentId) return;
    setButtonLoading(btn, "Updating…");
    document.querySelectorAll(".upd-update-btn").forEach((b) => {
      if (b !== btn) b.disabled = true;
    });

    try {
      const res = await fetch(`/api/update/${componentId}`, { method: "POST" });
      const data = await res.json();
      showToast(
        data.message || "Update finished.",
        data.success ? "ok" : "warn",
      );
    } catch (e) {
      showToast(`Failed to update ${componentId}.`, "error");
    } finally {
      // Re-check status afterward so cards/badges reflect reality.
      await runCheckForUpdates();
      document
        .querySelectorAll(".upd-update-btn")
        .forEach((b) => (b.disabled = false));
    }
  }

  async function loadUpdatesPanel(forceReload) {
    if (latestFetchedInfo && !forceReload) {
      const history = await fetchHistory();
      renderUpdates(
        latestFetchedInfo.systemInfo,
        latestFetchedInfo.checkUpdates,
        history,
      );
      return;
    }

    renderSkeleton();
    try {
      const [sysRes, updRes] = await Promise.all([
        fetch("/api/system-info"),
        fetch("/api/check-updates"),
      ]);
      const systemInfo = await sysRes.json();
      const checkUpdates = await updRes.json();

      if (!sysRes.ok || !updRes.ok || systemInfo.error) {
        renderErrorCard();
        return;
      }

      latestFetchedInfo = { systemInfo, checkUpdates };
      const history = await fetchHistory();
      renderUpdates(systemInfo, checkUpdates, history);
    } catch (e) {
      renderErrorCard();
    }
  }

  function wireUpdatesTabTrigger() {
    // Load lazily the first time the Updates tab is opened, so the
    // request never fires on page load if the user never visits it.
    const nav = document.getElementById("settings-nav");
    if (!nav) return;
    let loaded = false;
    nav.querySelectorAll(".settings-nav-item").forEach((item) => {
      if (item.dataset.section !== "updates") return;
      item.addEventListener("click", () => {
        if (loaded) return;
        loaded = true;
        loadUpdatesPanel(false);
      });
    });

    const panel = document.getElementById("settings-panel-updates");
    if (panel && panel.classList.contains("active") && !loaded) {
      loaded = true;
      loadUpdatesPanel(false);
    }
  }

  document.addEventListener("DOMContentLoaded", wireUpdatesTabTrigger);
})();
