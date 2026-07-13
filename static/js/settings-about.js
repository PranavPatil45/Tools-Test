// ============================================================
// Settings — About
// Fetches live app/environment info from GET /api/system-info and
// renders the About panel. Fully self-contained: does not touch
// theme.js, settings.js, or any other panel/section.
// ============================================================

(function () {
  const FEATURES = [
    "YouTube Downloader",
    "Playlist Downloader",
    "Audio Downloader",
    "Live Preview",
    "Download Queue",
    "Download History",
    "Theme Customization",
    "Progress Tracking",
    "Modern Settings",
  ];

  const TECH_STACK = [
    {
      name: "Python",
      short: "Py",
      desc: "Core application language and runtime.",
    },
    {
      name: "Flask",
      short: "Fl",
      desc: "Lightweight web framework powering the backend.",
    },
    {
      name: "HTML5",
      short: "H5",
      desc: "Semantic markup for every page in the app.",
    },
    { name: "CSS3", short: "C3", desc: "Theming, layout and animation." },
    {
      name: "JavaScript",
      short: "JS",
      desc: "Client-side interactivity and live updates.",
    },
    {
      name: "yt-dlp",
      short: "YT",
      desc: "Media extraction and download engine.",
    },
    {
      name: "FFmpeg",
      short: "FF",
      desc: "Audio/video conversion and merging.",
    },
    {
      name: "Git",
      short: "Gi",
      desc: "Version control for the project source.",
    },
    { name: "GitHub", short: "Hb", desc: "Source hosting and collaboration." },
  ];

  const CREDITS = [
    "yt-dlp",
    "FFmpeg",
    "Flask",
    "Python",
    "Open Source Community",
  ];

  function escHtml(s) {
    return (s ?? "")
      .toString()
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function checkIconSvg() {
    return `<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  }

  function logoSvg() {
    return `
      <svg viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 15C3 17.8284 3 19.2426 3.87868 20.1213C4.75736 21 6.17157 21 9 21H15C17.8284 21 19.2426 21 20.1213 20.1213C21 19.2426 21 17.8284 21 15" />
        <path d="M12 3V16M12 16L16 11.625M12 16L8 11.625" />
      </svg>`;
  }

  function sectionIcon(name) {
    const icons = {
      overview: `<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="11"/><line x1="12" y1="8" x2="12.01" y2="8"/>`,
      features: `<polyline points="20 6 9 17 4 12"></polyline>`,
      tech: `<polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline>`,
      system: `<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/>`,
      developer: `<circle cx="12" cy="7" r="4"/><path d="M5.5 21a6.5 6.5 0 0 1 13 0"/>`,
      credits: `<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>`,
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name] || ""}</svg>`;
  }

  function renderSkeleton() {
    const root = document.getElementById("about-root");
    if (!root) return;
    root.innerHTML = `
      <div class="about-skeleton" id="about-skeleton">
        <div class="about-card about-overview-card">
          <div class="skeleton about-skel-logo"></div>
          <div class="about-skel-lines">
            <div class="skeleton" style="height:16px;width:40%;"></div>
            <div class="skeleton" style="height:11px;width:65%;margin-top:10px;"></div>
            <div class="skeleton" style="height:11px;width:55%;margin-top:8px;"></div>
          </div>
        </div>
        <div class="about-card">
          <div class="skeleton" style="height:12px;width:30%;"></div>
          <div class="about-skel-grid">
            <div class="skeleton" style="height:34px;"></div>
            <div class="skeleton" style="height:34px;"></div>
            <div class="skeleton" style="height:34px;"></div>
            <div class="skeleton" style="height:34px;"></div>
          </div>
        </div>
      </div>`;
  }

  function renderError() {
    const root = document.getElementById("about-root");
    if (!root) return;
    root.innerHTML = `
      <div class="about-error-card">
        <div class="about-error-icon">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>
        <div class="about-error-text">Unable to load application information.</div>
        <button type="button" class="about-retry-btn" id="about-retry-btn">Retry</button>
      </div>`;

    const btn = document.getElementById("about-retry-btn");
    if (btn) btn.addEventListener("click", loadAboutInfo);
  }

  function renderAbout(info) {
    const root = document.getElementById("about-root");
    if (!root) return;

    const featureChips = FEATURES.map(
      (f) => `
        <div class="about-feature-chip">
          <span class="about-check">${checkIconSvg()}</span>
          <span>${escHtml(f)}</span>
        </div>`,
    ).join("");

    const techCards = TECH_STACK.map(
      (t) => `
        <div class="about-tech-card">
          <div class="about-tech-icon">${escHtml(t.short)}</div>
          <div>
            <div class="about-tech-name">${escHtml(t.name)}</div>
            <div class="about-tech-desc">${escHtml(t.desc)}</div>
          </div>
        </div>`,
    ).join("");

    const infoRows = [
      ["Application Version", info.version],
      ["Build Number", info.build],
      ["Release Channel", info.release_channel],
      ["Python Version", info.python_version],
      ["Flask Version", info.flask_version],
      ["yt-dlp Version", info.yt_dlp_version],
      ["FFmpeg Version", info.ffmpeg_version],
      ["Operating System", info.platform],
    ]
      .map(
        ([label, value]) => `
        <div class="about-info-row">
          <span class="about-info-label">${escHtml(label)}</span>
          <span class="about-info-value">${escHtml(value ?? "—")}</span>
        </div>`,
      )
      .join("");

    const creditChips = CREDITS.map(
      (c) => `<div class="about-credit-chip">${escHtml(c)}</div>`,
    ).join("");

    const devInitial = (info.developer || "?").trim().charAt(0).toUpperCase();

    root.innerHTML = `
      <!-- Application Overview -->
      <div class="about-card about-overview-card">
        <div class="about-logo">${logoSvg()}</div>
        <div class="about-overview-body">
          <div class="about-overview-head">
            <span class="about-app-name">${escHtml(info.app_name)}</span>
            <span class="about-version-pill">v${escHtml(info.version)}</span>
            <span class="about-channel-pill">${escHtml(info.release_channel)}</span>
          </div>
          <div class="about-build-line">Build ${escHtml(info.build)}</div>
          <p class="about-description">
            ${escHtml(info.app_name)} is a modern desktop-inspired application designed to
            simplify downloading and managing online media. It combines a clean user
            experience with powerful open-source technologies to provide fast, reliable
            and efficient media downloading.
          </p>
        </div>
      </div>

      <!-- Features -->
      <div class="about-card">
        <div class="about-card-title">${sectionIcon("features")}Features</div>
        <div class="about-feature-grid">${featureChips}</div>
      </div>

      <!-- Technology Stack -->
      <div class="about-card">
        <div class="about-card-title">${sectionIcon("tech")}Technology Stack</div>
        <div class="about-tech-grid">${techCards}</div>
      </div>

      <!-- System Information -->
      <div class="about-card">
        <div class="about-card-title">${sectionIcon("system")}System Information</div>
        <div class="about-info-rows">${infoRows}</div>
      </div>

      <!-- Developer -->
      <div class="about-card about-dev-card">
        <div class="about-dev-avatar">${escHtml(devInitial)}</div>
        <div class="about-dev-body">
          <div class="about-dev-name">${escHtml(info.developer)}</div>
          <div class="about-dev-role">Developer</div>
          <p class="about-dev-desc">
            Built as a personal project focused on creating a clean, modern and
            efficient media downloading experience while exploring Flask,
            JavaScript and desktop-inspired UI design.
          </p>
          
        </div>
      </div>

      <!-- Open Source Credits -->
      <div class="about-card">
        <div class="about-card-title">${sectionIcon("credits")}Open Source Credits</div>
        <p class="about-credits-intro">
          ${escHtml(info.app_name)} is powered by these amazing open-source projects.
          A huge thanks to the maintainers and contributors who make tools like this
          possible.
        </p>
        <div class="about-credits-grid">${creditChips}</div>
      </div>

      <!-- Footer -->
      <div class="about-footer">
        Made with ❤️ using Flask, yt-dlp and FFmpeg.<br />
        &copy; ${escHtml(info.app_name)}
      </div>`;
  }

  async function loadAboutInfo() {
    renderSkeleton();
    try {
      const res = await fetch("/api/system-info");
      const data = await res.json();
      if (!res.ok || data.error) {
        renderError();
        return;
      }
      renderAbout(data);
    } catch (e) {
      renderError();
    }
  }

  function wireAboutTabTrigger() {
    // Load lazily the first time the About tab is opened, so the request
    // never fires on page load if the user never visits this section.
    const nav = document.getElementById("settings-nav");
    if (!nav) return;
    let loaded = false;
    nav.querySelectorAll(".settings-nav-item").forEach((item) => {
      if (item.dataset.section !== "about") return;
      item.addEventListener("click", () => {
        if (loaded) return;
        loaded = true;
        loadAboutInfo();
      });
    });

    // If the About panel is already active on load (e.g. deep link), load
    // immediately instead of waiting for a click.
    const panel = document.getElementById("settings-panel-about");
    if (panel && panel.classList.contains("active") && !loaded) {
      loaded = true;
      loadAboutInfo();
    }
  }

  document.addEventListener("DOMContentLoaded", wireAboutTabTrigger);
})();
