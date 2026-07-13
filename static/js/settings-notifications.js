// ============================================================
// Settings — Notifications panel
// Wires the Notification Settings UI (added to settings.html) to:
//   1. localStorage, under a single key ("mediaTools.notificationSettings")
//   2. the EXISTING, unmodified window.notify manager from notifications.js
//
// This file does not touch notifications.js, notifications.css,
// tog.js, app.py, or any other settings-*.js file. It only reads
// window.notify's already-public API (configure / desktopPermission /
// requestDesktopPermission / success / error / warning / info / system).
// ============================================================

(function () {
  "use strict";

  const STORAGE_KEY = "mediaTools.notificationSettings";

  // ── Event catalogue (drives the toggle rows in sections 5–8) ──────
  const EVENT_GROUPS = {
    downloadEvents: [
      { key: "downloadStarted", label: "Download Started" },
      { key: "downloadCompleted", label: "Download Completed" },
      { key: "downloadFailed", label: "Download Failed" },
      { key: "downloadCancelled", label: "Download Cancelled" },
      { key: "downloadPaused", label: "Download Paused" },
      { key: "downloadResumed", label: "Download Resumed" },
      { key: "metadataLoaded", label: "Metadata Loaded" },
      { key: "playlistStarted", label: "Playlist Started" },
      { key: "playlistCompleted", label: "Playlist Completed" },
    ],
    queueEvents: [
      { key: "queueStarted", label: "Queue Started" },
      { key: "queueFinished", label: "Queue Finished" },
      { key: "queuePaused", label: "Queue Paused" },
      { key: "queueResumed", label: "Queue Resumed" },
      { key: "queueEmpty", label: "Queue Empty" },
      { key: "nextDownloadStarted", label: "Next Download Started" },
    ],
    updateEvents: [
      { key: "updatesAvailable", label: "Updates Available" },
      { key: "ytDlpUpdated", label: "yt-dlp Updated" },
      { key: "ffmpegUpdated", label: "FFmpeg Updated" },
      { key: "applicationUpdated", label: "Application Updated" },
      { key: "updateFailed", label: "Update Failed" },
    ],
    errorEvents: [
      { key: "networkErrors", label: "Network Errors" },
      { key: "invalidUrls", label: "Invalid URLs" },
      { key: "storageWarnings", label: "Storage Warnings" },
      { key: "ffmpegErrors", label: "FFmpeg Errors" },
      { key: "ytDlpErrors", label: "yt-dlp Errors" },
      { key: "unexpectedErrors", label: "Unexpected Errors" },
    ],
  };

  const DURATION_STEPS = [2000, 3000, 5000, 8000, 0]; // 0 = persistent
  const DURATION_LABELS = [
    "2 seconds",
    "3 seconds",
    "5 seconds",
    "8 seconds",
    "Persistent until dismissed",
  ];

  function buildDefaults() {
    const d = {
      toastEnabled: true,
      toastPosition: "top-right",
      toastDuration: 5000,
      maxVisible: 3,
      desktopNotifications: false,
      notificationSound: true,
      soundTheme: "default",
      soundVolume: 80,
      doNotDisturb: false,
      dndStart: "22:00",
      dndEnd: "08:00",
    };
    Object.values(EVENT_GROUPS).forEach((group) => {
      group.forEach((evt) => {
        d[evt.key] = true;
      });
    });
    return d;
  }

  const DEFAULTS = buildDefaults();

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULTS };
      return { ...DEFAULTS, ...JSON.parse(raw) };
    } catch (e) {
      return { ...DEFAULTS };
    }
  }

  function saveToStorage(prefs) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      return true;
    } catch (e) {
      console.error("Could not save notification settings:", e);
      return false;
    }
  }

  let saved = loadSaved();
  let draft = { ...saved };

  // ── Apply live settings to the existing notify.js manager ─────────
  // notify.js exposes configure({position,maxVisible,defaultDuration,
  // soundEnabled,desktopEnabled}) — we never edit that file, only call
  // the API it already publishes. "toastEnabled: false" is represented
  // as maxVisible=0 (nothing ever gets a free slot to render in), which
  // keeps this file additive-only.
  function applyToNotifyManager(prefs) {
    if (!window.notify) return;
    window.notify.configure({
      position: prefs.toastPosition,
      maxVisible: prefs.toastEnabled ? prefs.maxVisible : 0,
      defaultDuration: prefs.toastDuration,
      soundEnabled: prefs.notificationSound && !prefs.doNotDisturb,
      desktopEnabled: prefs.desktopNotifications && !prefs.doNotDisturb,
    });
  }

  // ── Local test-tone helper for "Play Test Sound" ───────────────────
  // Deliberately separate from notify.js's internal chime so the sound
  // theme / volume controls on this page can be demoed without editing
  // the shared notification infrastructure.
  let testAudioCtx = null;
  const THEME_FREQS = {
    default: [880, 1175],
    soft: [520, 660],
    bell: [988, 1319, 1568],
    success: [660, 880, 1108],
    silent: [],
  };
  function playTestTone(theme, volumePct) {
    if (!theme || theme === "silent" || !volumePct) return;
    try {
      testAudioCtx =
        testAudioCtx ||
        new (window.AudioContext || window.webkitAudioContext)();
      const freqs = THEME_FREQS[theme] || THEME_FREQS.default;
      const now = testAudioCtx.currentTime;
      const peak = Math.max(0.0001, (volumePct / 100) * 0.18);
      freqs.forEach((freq, i) => {
        const osc = testAudioCtx.createOscillator();
        const gain = testAudioCtx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const start = now + i * 0.1;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(peak, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
        osc.connect(gain).connect(testAudioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.2);
      });
    } catch (e) {
      /* audio unsupported / blocked — fail silently */
    }
  }

  // ── DOM refs ────────────────────────────────────────────────────
  let els = {};
  const qs = (id) => document.getElementById(id);

  function cacheEls() {
    els = {
      chipToast: qs("chip-toast"),
      chipDesktop: qs("chip-desktop"),
      chipSound: qs("chip-sound"),

      toggleToast: qs("toggle-toast-enabled"),
      positionGrid: qs("position-tile-grid"),
      durationSlider: qs("duration-slider"),
      durationPill: qs("duration-value-pill"),
      maxVisibleSelect: qs("max-visible-select"),

      toggleDesktop: qs("toggle-desktop-enabled"),
      desktopPermChip: qs("desktop-perm-chip"),
      desktopDeniedWarning: qs("desktop-denied-warning"),
      btnTestDesktop: qs("btn-test-desktop"),

      toggleSound: qs("toggle-sound-enabled"),
      volumeSlider: qs("volume-slider"),
      volumePill: qs("volume-value-pill"),
      soundThemeGrid: qs("sound-theme-grid"),
      btnTestSound: qs("btn-test-sound"),

      downloadGrid: qs("download-events-grid"),
      queueGrid: qs("queue-events-grid"),
      updateGrid: qs("update-events-grid"),
      errorGrid: qs("error-events-grid"),

      toggleDnd: qs("toggle-dnd"),
      dndSchedule: qs("dnd-schedule"),
      dndStart: qs("dnd-start"),
      dndEnd: qs("dnd-end"),

      btnResetDefaults: qs("btn-reset-defaults"),
      btnFooterReset: qs("btn-footer-reset"),
      btnCancel: qs("btn-cancel"),
      btnSave: qs("btn-save-changes"),
      saveStatus: qs("save-status-msg"),
    };
  }

  function panelExists() {
    return !!qs("settings-panel-notifications");
  }

  // ── Rendering ───────────────────────────────────────────────────
  function renderEventGrid(gridEl, groupKey) {
    if (!gridEl) return;
    gridEl.innerHTML = EVENT_GROUPS[groupKey]
      .map(
        (evt) => `
        <div class="event-toggle-row">
          <span class="event-toggle-label">${evt.label}</span>
          <label class="toggle-switch small">
            <input type="checkbox" data-event-key="${evt.key}" ${
              draft[evt.key] ? "checked" : ""
            } />
            <span class="toggle-switch-track"></span>
          </label>
        </div>`,
      )
      .join("");

    gridEl.querySelectorAll("input[data-event-key]").forEach((input) => {
      input.addEventListener("change", () => {
        draft[input.dataset.eventKey] = input.checked;
      });
    });
  }

  function selectTile(gridEl, value) {
    if (!gridEl) return;
    gridEl.querySelectorAll(".tile-select-btn").forEach((btn) => {
      const isSel = btn.dataset.value === value;
      btn.classList.toggle("selected", isSel);
      btn.setAttribute("aria-checked", String(isSel));
    });
  }

  function durationIndexFromMs(ms) {
    const idx = DURATION_STEPS.indexOf(ms);
    return idx === -1 ? 2 : idx; // fall back to "5 seconds"
  }

  function updateHeroChips() {
    const setChip = (el, on, onLabel, offLabel) => {
      if (!el) return;
      el.dataset.on = String(on);
      const stateEl = el.querySelector(".chip-state");
      if (stateEl) stateEl.textContent = on ? onLabel : offLabel;
    };
    setChip(els.chipToast, draft.toastEnabled, "Enabled", "Disabled");
    setChip(els.chipDesktop, draft.desktopNotifications, "Enabled", "Disabled");
    setChip(els.chipSound, draft.notificationSound, "Enabled", "Disabled");
  }

  function updateDesktopPermUI() {
    const supported = "Notification" in window;
    const perm =
      supported && window.notify
        ? window.notify.desktopPermission()
        : "unsupported";
    if (els.desktopPermChip) {
      const labels = {
        granted: "Granted",
        denied: "Denied",
        default: "Not Requested",
        unsupported: "Unsupported",
      };
      els.desktopPermChip.textContent = labels[perm] || "Not Requested";
      els.desktopPermChip.dataset.state = perm;
    }
    if (els.desktopDeniedWarning) {
      els.desktopDeniedWarning.classList.toggle("visible", perm === "denied");
    }
  }

  function renderAll() {
    if (!panelExists()) return;

    if (els.toggleToast) els.toggleToast.checked = draft.toastEnabled;
    selectTile(els.positionGrid, draft.toastPosition);
    const durIdx = durationIndexFromMs(draft.toastDuration);
    if (els.durationSlider) els.durationSlider.value = durIdx;
    if (els.durationPill)
      els.durationPill.textContent = DURATION_LABELS[durIdx];
    if (els.maxVisibleSelect)
      els.maxVisibleSelect.value = String(draft.maxVisible);

    if (els.toggleDesktop)
      els.toggleDesktop.checked = draft.desktopNotifications;
    updateDesktopPermUI();

    if (els.toggleSound) els.toggleSound.checked = draft.notificationSound;
    if (els.volumeSlider) els.volumeSlider.value = draft.soundVolume;
    if (els.volumePill) els.volumePill.textContent = draft.soundVolume + "%";
    selectTile(els.soundThemeGrid, draft.soundTheme);

    renderEventGrid(els.downloadGrid, "downloadEvents");
    renderEventGrid(els.queueGrid, "queueEvents");
    renderEventGrid(els.updateGrid, "updateEvents");
    renderEventGrid(els.errorGrid, "errorEvents");

    if (els.toggleDnd) els.toggleDnd.checked = draft.doNotDisturb;
    if (els.dndSchedule)
      els.dndSchedule.classList.toggle("enabled", draft.doNotDisturb);
    if (els.dndStart) els.dndStart.value = draft.dndStart;
    if (els.dndEnd) els.dndEnd.value = draft.dndEnd;

    updateHeroChips();
  }

  function flashSaved(message) {
    if (!els.saveStatus) return;
    const textEl = els.saveStatus.querySelector(".save-status-text");
    if (textEl)
      textEl.textContent =
        message || "Notification settings saved successfully.";
    els.saveStatus.classList.add("visible");
    clearTimeout(flashSaved._t);
    flashSaved._t = setTimeout(
      () => els.saveStatus.classList.remove("visible"),
      3200,
    );
  }

  // ── Wiring ──────────────────────────────────────────────────────
  function wire() {
    els.toggleToast?.addEventListener("change", (e) => {
      draft.toastEnabled = e.target.checked;
      updateHeroChips();
      applyToNotifyManager(draft);
    });

    els.positionGrid?.querySelectorAll(".tile-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.toastPosition = btn.dataset.value;
        selectTile(els.positionGrid, draft.toastPosition);
        applyToNotifyManager(draft);
      });
    });

    els.durationSlider?.addEventListener("input", (e) => {
      const idx = Number(e.target.value);
      draft.toastDuration = DURATION_STEPS[idx];
      if (els.durationPill) els.durationPill.textContent = DURATION_LABELS[idx];
      applyToNotifyManager(draft);
    });

    els.maxVisibleSelect?.addEventListener("change", (e) => {
      draft.maxVisible = Number(e.target.value);
      applyToNotifyManager(draft);
    });

    els.toggleDesktop?.addEventListener("change", (e) => {
      const wantsOn = e.target.checked;

      if (!wantsOn) {
        draft.desktopNotifications = false;
        updateHeroChips();
        applyToNotifyManager(draft);
        return;
      }

      if (!window.notify || !("Notification" in window)) {
        e.target.checked = false;
        return;
      }

      const perm = window.notify.desktopPermission();

      if (perm === "granted") {
        draft.desktopNotifications = true;
        updateHeroChips();
        applyToNotifyManager(draft);
      } else if (perm === "denied") {
        e.target.checked = false;
        updateDesktopPermUI();
      } else {
        window.notify.requestDesktopPermission().then((result) => {
          updateDesktopPermUI();
          draft.desktopNotifications = result === "granted";
          e.target.checked = draft.desktopNotifications;
          updateHeroChips();
          applyToNotifyManager(draft);
        });
      }
    });

    els.btnTestDesktop?.addEventListener("click", () => {
      applyToNotifyManager(draft);
      window.notify?.system(
        "Media Tools",
        "This is a test desktop notification.",
      );
      updateDesktopPermUI();
    });

    els.toggleSound?.addEventListener("change", (e) => {
      draft.notificationSound = e.target.checked;
      updateHeroChips();
      applyToNotifyManager(draft);
    });

    els.volumeSlider?.addEventListener("input", (e) => {
      draft.soundVolume = Number(e.target.value);
      if (els.volumePill) els.volumePill.textContent = draft.soundVolume + "%";
    });

    els.soundThemeGrid?.querySelectorAll(".tile-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.soundTheme = btn.dataset.value;
        selectTile(els.soundThemeGrid, draft.soundTheme);
      });
    });

    els.btnTestSound?.addEventListener("click", () => {
      playTestTone(draft.soundTheme, draft.soundVolume);
    });

    els.toggleDnd?.addEventListener("change", (e) => {
      draft.doNotDisturb = e.target.checked;
      els.dndSchedule?.classList.toggle("enabled", draft.doNotDisturb);
      applyToNotifyManager(draft);
    });

    els.dndStart?.addEventListener("change", (e) => {
      draft.dndStart = e.target.value;
    });
    els.dndEnd?.addEventListener("change", (e) => {
      draft.dndEnd = e.target.value;
    });

    document.querySelectorAll(".preview-trigger-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyToNotifyManager(draft);
        const kind = btn.dataset.kind;
        const samples = {
          success: ["Download Complete", "Batman.mp4 downloaded successfully."],
          error: ["Download Failed", "Unable to download video."],
          warning: ["Queue Paused", "Downloads have been paused."],
          info: ["Checking Updates", "Looking for newer versions."],
          system: ["Media Tools", "Playlist download finished."],
        };
        const [title, message] = samples[kind] || samples.info;
        window.notify?.[kind]?.(title, message);
      });
    });

    function resetToDefaults() {
      if (
        !confirm(
          "Restore all notification settings to their defaults? This can't be undone.",
        )
      ) {
        return;
      }
      draft = { ...DEFAULTS };
      saved = { ...DEFAULTS };
      saveToStorage(saved);
      applyToNotifyManager(draft);
      renderAll();
      flashSaved("Notification settings restored to defaults.");
    }
    els.btnResetDefaults?.addEventListener("click", resetToDefaults);
    els.btnFooterReset?.addEventListener("click", resetToDefaults);

    els.btnCancel?.addEventListener("click", () => {
      draft = { ...saved };
      applyToNotifyManager(draft);
      renderAll();
    });

    els.btnSave?.addEventListener("click", () => {
      saved = { ...draft };
      saveToStorage(saved);
      applyToNotifyManager(saved);
      flashSaved("Notification settings saved successfully.");
    });
  }

  function init() {
    if (!panelExists()) return;
    cacheEls();
    renderAll();
    wire();
    applyToNotifyManager(draft);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
