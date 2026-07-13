/**
 * ============================================================
 *  Notification System — Media Tools
 * ============================================================
 *  Self-contained, dependency-free toast + desktop notification
 *  manager. Include this file (and notifications.css) on any
 *  page and a global `notify` object becomes available:
 *
 *    notify.success("Download Complete", "Batman.mp4 saved.");
 *    notify.error("Download Failed", "Unable to reach server.");
 *    notify.warning("Queue Paused", "Downloads have been paused.");
 *    notify.info("Checking Updates", "Looking for newer versions.");
 *    notify.system("Media Tools", "Playlist download finished.");
 *    notify.silent("Saved", "Preferences saved.");
 *
 *  This file does NOT touch any existing downloader, queue,
 *  preview, or Flask logic. It is purely additive.
 * ============================================================
 */

(function (window, document) {
  "use strict";

  // ── Config (safe defaults, overridable via notify.configure) ──────────
  const config = {
    position: "top-right", // top-right | top-left | bottom-right | bottom-left
    maxVisible: 5,
    defaultDuration: 5000, // ms; set to 0 / null for "sticky" (no auto-dismiss)
    soundEnabled: true,
    desktopEnabled: true, // whether notify.system() should also try a real OS notification
    appName: "Media Tools",
    appIcon: null, // resolved lazily from a <link rel="icon"> / favicon if present
    reducedMotion:
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  };

  // ── Icon set (inline SVG strings, stroke-based to inherit currentColor) ──
  const ICONS = {
    success: '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
    error:
      '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    warning:
      '<svg viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    system:
      '<svg viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
    silent:
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
  };

  // Types that get an audible chime by default when sound is enabled.
  const SOUND_ALLOWED_TYPES = new Set([
    "success",
    "error",
    "warning",
    "system",
  ]);

  // Rough tone per type — kept purely additive; no audio files required.
  const TONE_FREQ = {
    success: [880, 1175],
    error: [220, 165],
    warning: [520, 440],
    info: [660],
    system: [740, 988],
  };

  let idCounter = 0;
  const visible = []; // currently rendered toast entries {id, el, timer, ...}
  const pending = []; // queued toast payloads waiting for a free slot
  const listeners = {}; // event name -> [handlers]

  // ── DOM setup ───────────────────────────────────────────────────────────
  let container = null;
  let liveRegion = null;

  function ensureContainer() {
    if (container && document.body.contains(container)) return container;

    container = document.createElement("div");
    container.className = "notif-container";
    container.setAttribute("data-position", config.position);
    container.setAttribute("aria-live", "off");
    document.body.appendChild(container);

    liveRegion = document.createElement("div");
    liveRegion.className = "notif-sr-only";
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");
    document.body.appendChild(liveRegion);

    return container;
  }

  function resolveAppIcon() {
    if (config.appIcon) return config.appIcon;
    const link = document.querySelector(
      'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]',
    );
    return link ? link.href : undefined;
  }

  // ── Sound (WebAudio — no external audio files needed) ─────────────────
  let audioCtx = null;
  function playChime(type) {
    if (!config.soundEnabled || !SOUND_ALLOWED_TYPES.has(type)) return;
    try {
      audioCtx =
        audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const freqs = TONE_FREQ[type] || [660];
      const now = audioCtx.currentTime;
      freqs.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const start = now + i * 0.09;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.12, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.18);
      });
    } catch (e) {
      /* audio unsupported / blocked — fail silently, never break the UI */
    }
  }

  // ── Desktop (OS) notifications ─────────────────────────────────────────
  function desktopPermission() {
    if (!("Notification" in window)) return "unsupported";
    return Notification.permission; // "granted" | "denied" | "default"
  }

  function requestDesktopPermission() {
    if (!("Notification" in window)) return Promise.resolve("unsupported");
    if (Notification.permission !== "default") {
      return Promise.resolve(Notification.permission);
    }
    return Notification.requestPermission();
  }

  function fireDesktopNotification(title, message) {
    if (!config.desktopEnabled || !("Notification" in window)) return;

    const send = () => {
      try {
        new Notification(title || config.appName, {
          body: message || "",
          icon: resolveAppIcon(),
          tag: "media-tools-" + Date.now(),
        });
      } catch (e) {
        /* some browsers throw if called outside a user gesture context —
           the in-app toast has already covered the notification either way */
      }
    };

    if (Notification.permission === "granted") {
      send();
    } else if (Notification.permission === "default") {
      // Only prompt in response to something the user is actively doing;
      // silently skip rather than nagging if permission was never granted.
      requestDesktopPermission().then((perm) => {
        if (perm === "granted") send();
      });
    }
    // permission === "denied" → do nothing, toast still shown in-app.
  }

  // ── Event bus (so future features can hook in without editing this file) ──
  function emit(eventName, detail) {
    (listeners[eventName] || []).forEach((fn) => {
      try {
        fn(detail);
      } catch (e) {
        console.error("notify listener error:", e);
      }
    });
    document.dispatchEvent(new CustomEvent("notif:" + eventName, { detail }));
  }

  function on(eventName, handler) {
    (listeners[eventName] = listeners[eventName] || []).push(handler);
    return () => off(eventName, handler);
  }

  function off(eventName, handler) {
    const arr = listeners[eventName];
    if (!arr) return;
    const idx = arr.indexOf(handler);
    if (idx !== -1) arr.splice(idx, 1);
  }

  // ── Rendering ───────────────────────────────────────────────────────────
  function formatTime(date) {
    try {
      return date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (e) {
      return "";
    }
  }

  function buildToastEl(entry) {
    const { type, title, message, duration } = entry;
    const el = document.createElement("div");
    el.className = "notif-toast";
    el.setAttribute("data-type", type);
    el.setAttribute("role", type === "error" ? "alert" : "status");
    el.setAttribute("tabindex", "0");

    const icon = ICONS[type] || ICONS.info;
    const showProgress = duration && duration > 0;

    el.innerHTML = `
      <div class="notif-icon" aria-hidden="true">${icon}</div>
      <div class="notif-body">
        ${title ? `<p class="notif-title"></p>` : ""}
        ${message ? `<p class="notif-message"></p>` : ""}
        <div class="notif-time"></div>
      </div>
      <button class="notif-close" type="button" aria-label="Dismiss notification">
        <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
      ${
        showProgress
          ? `<div class="notif-progress-track"><div class="notif-progress-bar"></div></div>`
          : ""
      }
    `;

    // Set text via textContent (not innerHTML) so titles/messages can never
    // inject markup — every string arriving through the public API is
    // treated as plain text.
    if (title) el.querySelector(".notif-title").textContent = title;
    if (message) el.querySelector(".notif-message").textContent = message;
    el.querySelector(".notif-time").textContent = formatTime(new Date());

    if (showProgress) {
      const bar = el.querySelector(".notif-progress-bar");
      bar.style.animationDuration = duration + "ms";
    }

    return el;
  }

  function dismiss(id, { immediate = false } = {}) {
    const idx = visible.findIndex((v) => v.id === id);
    if (idx === -1) return;
    const entry = visible[idx];
    clearTimeout(entry.timer);

    const finish = () => {
      entry.el.remove();
      visible.splice(
        visible.findIndex((v) => v.id === id),
        1,
      );
      emit("dismissed", { id, type: entry.type });
      drainQueue();
    };

    if (immediate || config.reducedMotion) {
      finish();
      return;
    }

    entry.el.classList.remove("notif-enter");
    entry.el.classList.add("notif-exit");
    entry.el.addEventListener("transitionend", finish, { once: true });
    // Safety net in case transitionend never fires (e.g. tab backgrounded).
    setTimeout(finish, 400);
  }

  function renderEntry(payload) {
    ensureContainer();
    const id = ++idCounter;
    const el = buildToastEl({ ...payload, id });

    el.querySelector(".notif-close").addEventListener("click", () =>
      dismiss(id),
    );
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") dismiss(id);
    });

    container.appendChild(el);
    // Force layout so the enter transition actually animates.
    // eslint-disable-next-line no-unused-expressions
    el.offsetHeight;
    el.classList.add("notif-enter");

    const entry = { id, el, type: payload.type, timer: null };
    visible.push(entry);

    if (payload.duration && payload.duration > 0) {
      entry.timer = setTimeout(() => dismiss(id), payload.duration);
    }

    liveRegion.textContent =
      `${payload.title || ""} ${payload.message || ""}`.trim();

    emit("shown", {
      id,
      type: payload.type,
      title: payload.title,
      message: payload.message,
    });
    return id;
  }

  function drainQueue() {
    while (pending.length && visible.length < config.maxVisible) {
      renderEntry(pending.shift());
    }
  }

  // ── Public queueing entry point ────────────────────────────────────────
  function push(type, title, message, opts) {
    opts = opts || {};
    const duration =
      opts.duration !== undefined ? opts.duration : config.defaultDuration;

    const payload = { type, title, message, duration };

    if (opts.sound !== false) playChime(type);

    if (type === "system" && opts.desktop !== false) {
      fireDesktopNotification(title, message);
    }

    emit("queued", { type, title, message });

    if (visible.length < config.maxVisible) {
      return renderEntry(payload);
    }
    pending.push(payload);
    // Cap the backlog so a flood of events can't grow memory unbounded —
    // drop the oldest still-pending (not-yet-shown) notification.
    if (pending.length > 50) pending.shift();
    return null;
  }

  // ── Public API ──────────────────────────────────────────────────────────
  const notify = {
    success: (title, message, opts) => push("success", title, message, opts),
    error: (title, message, opts) => push("error", title, message, opts),
    warning: (title, message, opts) => push("warning", title, message, opts),
    info: (title, message, opts) => push("info", title, message, opts),
    system: (title, message, opts) => push("system", title, message, opts),
    silent: (title, message, opts) =>
      push("silent", title, message, { ...opts, sound: false, desktop: false }),

    dismiss,
    dismissAll: () => {
      [...visible].forEach((v) => dismiss(v.id, { immediate: true }));
      pending.length = 0;
    },

    configure: (opts) => Object.assign(config, opts || {}),
    getConfig: () => ({ ...config }),

    setSoundEnabled: (enabled) => {
      config.soundEnabled = !!enabled;
    },
    setDesktopEnabled: (enabled) => {
      config.desktopEnabled = !!enabled;
    },

    requestDesktopPermission,
    desktopPermission,

    on,
    off,

    // Named, semantic helpers for future wiring — each just calls the
    // primitives above, so hooking real events up later (downloader,
    // queue, updates, settings) means calling one line, not writing new
    // notification code.
    events: {
      downloadStarted: (name) =>
        notify.info(
          "Download Started",
          name ? `${name}` : "Your download has started.",
        ),
      downloadCompleted: (name) =>
        notify.success(
          "Download Complete",
          name ? `${name} downloaded successfully.` : "Download finished.",
        ),
      downloadFailed: (reason) =>
        notify.error(
          "Download Failed",
          reason || "Unable to complete the download.",
        ),
      downloadCancelled: (name) =>
        notify.warning(
          "Download Cancelled",
          name ? `${name} was cancelled.` : "Download was cancelled.",
        ),
      queueStarted: () =>
        notify.info("Queue Started", "Processing queued downloads."),
      queueFinished: () =>
        notify.success("Queue Finished", "All queued downloads are complete."),
      queuePaused: () =>
        notify.warning("Queue Paused", "Downloads have been paused."),
      playlistFinished: (name) =>
        notify.system(
          config.appName,
          name
            ? `Playlist "${name}" finished downloading.`
            : "Playlist download finished.",
        ),
      updatesAvailable: (component) =>
        notify.info(
          "Update Available",
          component
            ? `A new version of ${component} is available.`
            : "Updates are available.",
        ),
      componentUpdated: (component) =>
        notify.success(
          "Update Complete",
          component
            ? `${component} was updated successfully.`
            : "Update complete.",
        ),
      settingsSaved: () =>
        notify.silent("Settings Saved", "Your preferences were saved."),
      historyCleared: () =>
        notify.silent("History Cleared", "Download history has been cleared."),
    },
  };

  window.notify = notify;
})(window, document);
