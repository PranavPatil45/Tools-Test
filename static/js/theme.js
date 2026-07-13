// ============================================================
// Shared theme system — include this on EVERY page (before any
// stylesheet-dependent content is meaningful) so the theme and
// accent color picked on Settings > Appearance apply everywhere.
//
// Usage on a page that only needs to *apply* the saved theme
// (i.e. every page except Settings itself):
//
//   <script src="{{ url_for('static', filename='js/theme.js') }}"></script>
//
// theme.js applies the saved theme/accent immediately on load.
// Settings.js additionally uses window.ThemeSystem to render the
// picker UI and persist new choices.
// ============================================================

(function () {
  const THEME_STORAGE_KEY = "app_theme";
  const ACCENT_STORAGE_KEY = "app_accent";

  const THEMES = {
    dark: {
      label: "Dark",
      emoji: "🌑",
      isDefault: true,
      vars: {
        bg: "#030c15",
        surface: "#0b0e17",
        surface2: "#07090e",
        border: "#161b26",
        text: "#e8e8e8",
        muted: "#5a5a5a",
      },
    },
    slate: {
      label: "Slate",
      emoji: "🩶",
      vars: {
        bg: "#181e29",
        surface: "#232a38",
        surface2: "#171c26",
        border: "#2d3748",
        text: "#f7fafc",
        muted: "#a0aec0",
      },
    },
    batman: {
      label: "Batman",
      emoji: "🦇",
      vars: {
        bg: "#000000",
        surface: "#111111",
        surface2: "#0a0a0a",
        border: "#2c2c2c",
        text: "#f2f2f2",
        muted: "#6e6e6e",
      },
    },
    "ocean-blue": {
      label: "Ocean Blue",
      emoji: "🌊",
      vars: {
        bg: "#03131f",
        surface: "#0b2739",
        surface2: "#081d2b",
        border: "#164760",
        text: "#eaf6ff",
        muted: "#6f9db3",
      },
    },
    "github-dark": {
      label: "GitHub Dark",
      emoji: "🐙",
      vars: {
        bg: "#0d1117",
        surface: "#161B22",
        surface2: "#21262D",
        border: "#30363d",
        text: "#c9d1d9",
        muted: "#8b949e",
      },
    },
  };

  const ACCENT_PRESETS = [
    {
      label: "Default",
      emoji: "🟣",
      hex: "#6343ef",
      isDefault: true,
    },
    { label: "Blue", emoji: "🔵", hex: "#3b82f6" },
    { label: "Green", emoji: "🟢", hex: "#22c55e" },
    { label: "Red", emoji: "🔴", hex: "#ef4444" },
    { label: "Orange", emoji: "🟠", hex: "#f97316" },
    { label: "Yellow", emoji: "🟡", hex: "#eab308" },
    { label: "Pink", emoji: "🩷", hex: "#ec4899" },
    { label: "Cyan", emoji: "🩵", hex: "#06b6d4" },
    { label: "Gray", emoji: "⚫", hex: "#6b7280" },
  ];

  const DEFAULT_THEME = Object.keys(THEMES).find((k) => THEMES[k].isDefault);
  const DEFAULT_ACCENT = ACCENT_PRESETS.find((p) => p.isDefault).hex;

  function hexToRgb(hex) {
    const clean = hex.replace("#", "");
    const full =
      clean.length === 3
        ? clean
            .split("")
            .map((c) => c + c)
            .join("")
        : clean;
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return "124, 58, 237";
    return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
  }

  function isValidHex(hex) {
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex);
  }

  const state = { theme: DEFAULT_THEME, accent: DEFAULT_ACCENT };

  function readPersisted() {
    try {
      const t = localStorage.getItem(THEME_STORAGE_KEY);
      const a = localStorage.getItem(ACCENT_STORAGE_KEY);
      if (t && THEMES[t]) state.theme = t;
      if (a && isValidHex(a)) state.accent = a;
    } catch (e) {
      /* localStorage unavailable — fall back to defaults for this load */
    }
  }

  function persist() {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, state.theme);
      localStorage.setItem(ACCENT_STORAGE_KEY, state.accent);
    } catch (e) {
      /* theme still applies for this session even if it can't be saved */
    }
  }

  function applyTheme(themeKey, opts) {
    opts = opts || {};
    const theme = THEMES[themeKey] || THEMES[DEFAULT_THEME];
    const root = document.documentElement;
    Object.entries(theme.vars).forEach(([k, v]) => {
      root.style.setProperty(`--${k}`, v);
    });
    state.theme = themeKey;
    if (!opts.silent) persist();
    document.dispatchEvent(
      new CustomEvent("themechange", { detail: { ...state } }),
    );
  }

  function applyAccent(hex, opts) {
    opts = opts || {};
    if (!isValidHex(hex)) return;
    const root = document.documentElement;
    root.style.setProperty("--accent-color", hex);
    root.style.setProperty("--accent-rgb", hexToRgb(hex));
    state.accent = hex;
    if (!opts.silent) persist();
    document.dispatchEvent(
      new CustomEvent("themechange", { detail: { ...state } }),
    );
  }

  // Apply immediately (synchronously, as soon as this script tag runs)
  // so there's no flash of the default theme on pages other than Settings.
  readPersisted();
  applyTheme(state.theme, { silent: true });
  applyAccent(state.accent, { silent: true });

  window.ThemeSystem = {
    THEMES,
    ACCENT_PRESETS,
    DEFAULT_THEME,
    DEFAULT_ACCENT,
    state,
    hexToRgb,
    isValidHex,
    applyTheme,
    applyAccent,
  };
})();
