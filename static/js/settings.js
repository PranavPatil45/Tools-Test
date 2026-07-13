// ============================================================
// Settings — Appearance
// Renders the theme tiles / accent controls / live preview.
// All actual state, persistence and CSS-variable application is
// handled by the shared static/js/theme.js (loaded before this
// file) via window.ThemeSystem, so every other page that includes
// theme.js stays in sync automatically.
// ============================================================

(function () {
  const { THEMES, ACCENT_PRESETS, state, isValidHex, applyTheme, applyAccent } =
    window.ThemeSystem;

  function buildThemePreviewMarkup(vars) {
    return `
      <div class="theme-preview" style="background:${vars.bg}">
        <div class="theme-preview-bg">
          <div class="theme-preview-card" style="background:${vars.surface}; border:1px solid ${vars.border}">
            <div class="theme-preview-line" style="background:${vars.text}; opacity:.85;"></div>
            <div class="theme-preview-line short" style="background:${vars.muted};"></div>
            <div class="theme-preview-row">
              <div class="theme-preview-btn" style="background:var(--accent-color)"></div>
              <div class="theme-preview-dot" style="background:${vars.muted}"></div>
              <div class="theme-preview-dot" style="background:${vars.muted}"></div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderThemeGrid() {
    const grid = document.getElementById("theme-grid");
    grid.innerHTML = Object.entries(THEMES)
      .map(([key, theme]) => {
        return `
          <button
            type="button"
            class="theme-tile"
            data-theme="${key}"
            role="option"
            aria-selected="false"
          >
            <div class="theme-tile-name">
              <span>${theme.emoji} ${theme.label}${theme.isDefault ? " (Default)" : ""}</span>
              <span class="theme-tile-check">
                <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>
              </span>
            </div>
            ${buildThemePreviewMarkup(theme.vars)}
          </button>`;
      })
      .join("");

    grid.querySelectorAll(".theme-tile").forEach((tile) => {
      tile.addEventListener("click", () => applyTheme(tile.dataset.theme));
    });

    updateThemeTileSelection();
  }

  function updateThemeTileSelection() {
    document.querySelectorAll(".theme-tile").forEach((tile) => {
      const isSelected = tile.dataset.theme === state.theme;
      tile.classList.toggle("selected", isSelected);
      tile.setAttribute("aria-selected", String(isSelected));
    });
  }

  function renderAccentSwatches() {
    const row = document.getElementById("accent-swatch-row");
    row.innerHTML = ACCENT_PRESETS.map(
      (p) => `
        <button
          type="button"
          class="accent-swatch"
          data-hex="${p.hex}"
          style="background:${p.hex}"
          title="${p.emoji} ${p.label}"
          aria-label="${p.label}"
        ></button>`,
    ).join("");

    row.querySelectorAll(".accent-swatch").forEach((sw) => {
      sw.addEventListener("click", () => applyAccent(sw.dataset.hex));
    });

    syncAccentControls();
  }

  function syncAccentControls() {
    const picker = document.getElementById("accent-color-input");
    const hexField = document.getElementById("accent-hex-input");
    if (picker) picker.value = state.accent;
    if (hexField && document.activeElement !== hexField) {
      hexField.value = state.accent;
    }
    document.querySelectorAll(".accent-swatch").forEach((sw) => {
      sw.classList.toggle(
        "selected",
        sw.dataset.hex.toLowerCase() === state.accent.toLowerCase(),
      );
    });
  }

  function wireAccentInputs() {
    const picker = document.getElementById("accent-color-input");
    const hexField = document.getElementById("accent-hex-input");

    picker.addEventListener("input", (e) => applyAccent(e.target.value));

    hexField.addEventListener("input", (e) => {
      let v = e.target.value.trim();
      if (v && !v.startsWith("#")) v = "#" + v;
      if (isValidHex(v)) applyAccent(v);
    });
    hexField.addEventListener("blur", () => syncAccentControls());
  }

  function wireSettingsNav() {
    const nav = document.getElementById("settings-nav");
    if (!nav) return;

    nav.querySelectorAll(".settings-nav-item").forEach((item) => {
      item.addEventListener("click", () => {
        const section = item.dataset.section;

        nav
          .querySelectorAll(".settings-nav-item")
          .forEach((el) => el.classList.toggle("active", el === item));

        document.querySelectorAll(".settings-panel").forEach((panel) => {
          panel.classList.toggle(
            "active",
            panel.id === `settings-panel-${section}`,
          );
        });
      });
    });
  }

  function init() {
    renderThemeGrid();
    renderAccentSwatches();
    wireAccentInputs();
    wireSettingsNav();

    // theme.js already applied the saved theme/accent synchronously before
    // this script ran. Turn on the animated transition only now, so the
    // very first paint isn't itself animated.
    requestAnimationFrame(() => {
      document.body.classList.add("themed-transition");
    });

    // Keep the tile/swatch selection in sync if the theme changes from
    // anywhere else (e.g. another tab writing to localStorage).
    document.addEventListener("themechange", () => {
      updateThemeTileSelection();
      syncAccentControls();
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
