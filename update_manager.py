"""
update_manager.py
==================
Self-contained GitHub-release update system for the application itself.

This module is intentionally independent from app.py's existing download /
queue / yt-dlp logic — it only knows about:
  - reading the app's own current version (version.json)
  - talking to the GitHub Releases API
  - downloading a release asset with progress tracking
  - installing it (safely, preserving user data) and restarting

Nothing in here touches jobs{}, queue_manager, run_download(), build_opts(),
or any yt-dlp/ffmpeg update code already in app.py. Import the functions you
need into app.py and wire up routes there.

Configuration
-------------
Set GITHUB_REPO below to "owner/repo" before shipping. Everything else works
out of the box.
"""

import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile

# ── Configuration ──────────────────────────────────────────────────────────

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
VERSION_FILE = os.path.join(BASE_DIR, "version.json")
UPDATES_DIR = os.path.join(BASE_DIR, "updates")

# TODO: point this at your real GitHub repo, e.g. "yourname/media-tools"
GITHUB_REPO = "Pranavpatil45/Tools-Test"
GITHUB_RELEASES_LIST_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases"

# Paths that are NEVER overwritten/removed during an install, no matter what
# is (or isn't) in the update package. Add anything else user-specific here.
PRESERVE_PATHS = {
    "updates",              # in-flight/old downloaded update packages
    "youtube downloads",    # default download output folder
    "version.json",         # rewritten explicitly after a successful install
    ".git",
    "__pycache__",
    "venv",
    ".venv",
    "node_modules",
}

os.makedirs(UPDATES_DIR, exist_ok=True)

# ── Progress / state tracking (mirrors the jobs{} pattern used elsewhere) ──

_progress_lock = threading.Lock()
_progress_state = {
    "status": "idle",       # idle | downloading | downloaded | installing | done | error | cancelled
    "downloaded_bytes": 0,
    "total_bytes": 0,
    "percent": 0.0,
    "speed": "",
    "error": None,
    "version": None,
    "asset_path": None,
    "is_source_zip": False,
}
_cancel_event = threading.Event()


def _set_progress(**kwargs):
    with _progress_lock:
        _progress_state.update(kwargs)


def get_progress() -> dict:
    with _progress_lock:
        return dict(_progress_state)


def cancel_download():
    _cancel_event.set()


# ── Version helpers ──────────────────────────────────────────────────────

def get_current_version() -> str:
    """Single source of truth for the app's own version. The frontend should
    always read this via GET /api/version rather than hardcoding anything."""
    try:
        with open(VERSION_FILE) as f:
            return json.load(f).get("version", "0.0.0")
    except Exception:
        return "0.0.0"


def _write_current_version(version: str):
    try:
        with open(VERSION_FILE, "w") as f:
            json.dump({"version": version}, f)
    except Exception:
        pass


def compare_versions(current: str, candidate: str) -> bool:
    """Return True if `candidate` is a newer version than `current`.
    Handles plain dotted-numeric versions (1.2.3); falls back to a simple
    inequality check for anything else so it never raises."""
    def parts(v):
        return [int(x) for x in re.findall(r"\d+", v or "")]

    p1, p2 = parts(current), parts(candidate)
    if not p1 or not p2:
        return current != candidate and bool(candidate)

    length = max(len(p1), len(p2))
    p1 += [0] * (length - len(p1))
    p2 += [0] * (length - len(p2))
    return p2 > p1


# ── GitHub API ────────────────────────────────────────────────────────────

class UpdateCheckError(Exception):
    """Raised for any GitHub/network failure during an update check."""


def _github_get(url: str, timeout: int = 8):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "media-tools-update-check",
            "Accept": "application/vnd.github+json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise UpdateCheckError("No releases found for this repository.")
        raise UpdateCheckError(f"GitHub returned an error ({e.code}).")
    except urllib.error.URLError:
        raise UpdateCheckError("Couldn't reach GitHub. Check your internet connection.")
    except TimeoutError:
        raise UpdateCheckError("Timed out while checking for updates.")
    except json.JSONDecodeError:
        raise UpdateCheckError("Received an invalid response from GitHub.")


def get_latest_release(include_prerelease: bool = False) -> dict:
    """Fetch and normalize the newest GitHub release. Raises UpdateCheckError
    on any failure — callers should catch this and show a friendly message.

    Deliberately uses GET /releases (the full list) instead of the
    /releases/latest shortcut. The shortcut only returns whichever release
    GitHub has internally flagged as "latest" — which silently stays
    pointed at an old release if you either (a) marked your new release as
    a Pre-release, or (b) left GitHub's "Set as the latest release" toggle
    unchecked when publishing. Both are easy to do by accident, and both
    make /releases/latest return stale data with no error at all. Pulling
    the list and picking the actual highest version ourselves sidesteps
    that flag entirely — a new release is detected the moment it's
    published, regardless of how those checkboxes were left.

    Asset resolution order (for whichever release wins):
      1. A manually-attached .zip asset (if you upload one when publishing).
      2. Any other manually-attached asset.
      3. GitHub's auto-generated source-code zip for the tag (zipball_url) —
         this always exists for every tagged release, so with no assets
         attached at all, updates still work with zero manual zipping.
    """
    releases = _github_get(GITHUB_RELEASES_LIST_URL)
    if not isinstance(releases, list) or not releases:
        raise UpdateCheckError("No releases found for this repository.")

    candidates = []
    for r in releases:
        if r.get("draft"):
            continue  # never install drafts
        if r.get("prerelease") and not include_prerelease:
            continue
        tag = (r.get("tag_name") or "").lstrip("vV").strip()
        if not tag:
            continue
        candidates.append((tag, r))

    if not candidates:
        raise UpdateCheckError(
            "No published releases found "
            + ("" if include_prerelease else "(pre-releases are excluded — ")
            + "check your GitHub Releases page."
        )

    # Pick the highest version by actual value, not by list order or
    # whatever GitHub happened to flag as "latest".
    version, data = candidates[0]
    for tag, r in candidates[1:]:
        if compare_versions(version, tag):
            version, data = tag, r

    assets = data.get("assets") or []
    asset = next((a for a in assets if a.get("name", "").endswith(".zip")), None)
    if not asset and assets:
        asset = assets[0]

    is_source_zip = False
    if asset:
        download_url = asset.get("browser_download_url")
        asset_name = asset.get("name")
        size = asset.get("size")
    else:
        # No manual asset — fall back to GitHub's auto-generated source zip.
        # Always present for a tagged release; contains the full repo as of
        # that tag, wrapped in ONE top-level folder named like
        # "owner-repo-<sha>" — install_update() only unwraps that wrapper
        # when is_source_zip is True. A manually attached zip must never be
        # unwrapped this way, even if it happens to contain a single
        # top-level folder (e.g. zipping just templates/), or files land at
        # the wrong path and silently fail to update anything.
        download_url = data.get("zipball_url")
        asset_name = f"{version}-source.zip" if download_url else None
        size = None  # GitHub doesn't report a size for zipball_url upfront
        is_source_zip = bool(download_url)

    return {
        "version": version,
        "release_notes": data.get("body") or "",
        "published_at": data.get("published_at") or "",
        "download_url": download_url,
        "asset_name": asset_name,
        "size": size,
        "html_url": data.get("html_url") or "",
        "is_source_zip": is_source_zip,
    }


# ── Download ──────────────────────────────────────────────────────────────

def _fmt_speed(bytes_per_sec: float) -> str:
    if bytes_per_sec >= 1024 * 1024:
        return f"{bytes_per_sec / (1024 * 1024):.1f} MB/s"
    if bytes_per_sec >= 1024:
        return f"{bytes_per_sec / 1024:.1f} KB/s"
    return f"{bytes_per_sec:.0f} B/s"


def download_update(download_url: str, version: str, is_source_zip: bool = False):
    """Downloads a release asset into updates/, updating _progress_state as
    it goes. Meant to be run in a background thread — poll get_progress()
    from the frontend via GET /api/update-progress.

    is_source_zip: True when download_url came from GitHub's auto-generated
    zipball_url (Workflow A) rather than a manually attached asset
    (Workflow B). install_update() uses this to decide whether the zip's
    single top-level folder is GitHub's own wrapper (unwrap it) or a real
    project folder like templates/ or static/ that must be preserved
    (never unwrap it) — get this wrong and manually-zipped updates silently
    land at the wrong path instead of overwriting the intended files.
    """
    _cancel_event.clear()
    dest_name = f"update-{version}.zip"
    dest_path = os.path.join(UPDATES_DIR, dest_name)
    tmp_path = dest_path + ".part"

    _set_progress(
        status="downloading", downloaded_bytes=0, total_bytes=0, percent=0.0,
        speed="", error=None, version=version, asset_path=None,
        is_source_zip=is_source_zip,
    )

    try:
        req = urllib.request.Request(
            download_url,
            headers={"User-Agent": "media-tools-update-download"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp, open(tmp_path, "wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            chunk_size = 262144  # 256 KB
            last_tick = time.time()
            last_bytes = 0

            while True:
                if _cancel_event.is_set():
                    _set_progress(status="cancelled", error=None)
                    out.close()
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                    return

                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                out.write(chunk)
                downloaded += len(chunk)

                now = time.time()
                if now - last_tick >= 0.4:
                    speed = (downloaded - last_bytes) / max(now - last_tick, 1e-6)
                    pct = (downloaded / total * 100) if total else 0.0
                    _set_progress(
                        downloaded_bytes=downloaded,
                        total_bytes=total,
                        percent=round(min(pct, 100.0), 1),
                        speed=_fmt_speed(speed),
                    )
                    last_tick = now
                    last_bytes = downloaded

            final_pct = (downloaded / total * 100) if total else 100.0
            _set_progress(
                downloaded_bytes=downloaded,
                total_bytes=total or downloaded,
                percent=round(min(final_pct, 100.0), 1),
            )

        os.replace(tmp_path, dest_path)
        _set_progress(status="downloaded", asset_path=dest_path, speed="")

    except UpdateCheckError as e:
        _set_progress(status="error", error=str(e))
    except Exception as e:
        _set_progress(status="error", error=f"Download failed: {e}")
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


# ── Install ───────────────────────────────────────────────────────────────

class InstallError(Exception):
    pass


def _safe_extract(zf: zipfile.ZipFile, target_dir: str):
    """Extract a zip while refusing any entry that would escape target_dir
    (zip-slip protection)."""
    for member in zf.namelist():
        member_path = os.path.abspath(os.path.join(target_dir, member))
        if not member_path.startswith(os.path.abspath(target_dir) + os.sep):
            raise InstallError(f"Refusing to extract unsafe path: {member}")
    zf.extractall(target_dir)


def install_update(zip_path: str, is_source_zip: bool = False):
    """Extracts the downloaded release zip and copies its contents over the
    running application directory, skipping anything in PRESERVE_PATHS so
    user downloads/settings/local data are never touched. Raises
    InstallError on failure; caller is responsible for restarting the app
    afterward (this function does not restart anything itself).

    is_source_zip must be True ONLY when zip_path was downloaded via
    GitHub's zipball_url (get_latest_release()'s auto fallback) — that's
    the one case where the zip is guaranteed to wrap everything in a single
    "owner-repo-<sha>" folder that needs unwrapping. A manually attached
    zip (Workflow B) is copied exactly as structured, even if it happens to
    contain just one top-level folder (e.g. only `templates/`) — unwrapping
    that would silently misplace every file inside it.
    """
    if not zip_path or not os.path.exists(zip_path):
        raise InstallError("Update package not found. Please download it again.")

    _set_progress(status="installing", error=None)

    with tempfile.TemporaryDirectory() as staging:
        try:
            with zipfile.ZipFile(zip_path) as zf:
                _safe_extract(zf, staging)
        except zipfile.BadZipFile:
            _set_progress(status="error", error="The downloaded update file is corrupted.")
            raise InstallError("The downloaded update file is corrupted.")

        source_root = staging
        if is_source_zip:
            # GitHub's zipball always wraps everything in exactly one
            # top-level folder — safe to unwrap unconditionally here since
            # we only reach this branch for confirmed zipball downloads.
            entries = [e for e in os.listdir(staging) if not e.startswith("__MACOSX")]
            if len(entries) == 1 and os.path.isdir(os.path.join(staging, entries[0])):
                source_root = os.path.join(staging, entries[0])

        try:
            for root, dirs, files in os.walk(source_root):
                rel_root = os.path.relpath(root, source_root)
                rel_root = "" if rel_root == "." else rel_root

                # Don't descend into preserved directories at all.
                dirs[:] = [
                    d for d in dirs
                    if os.path.normpath(os.path.join(rel_root, d)) not in PRESERVE_PATHS
                ]

                dest_dir = os.path.join(BASE_DIR, rel_root)
                os.makedirs(dest_dir, exist_ok=True)

                for fname in files:
                    rel_file = os.path.normpath(os.path.join(rel_root, fname))
                    if rel_file in PRESERVE_PATHS:
                        continue
                    shutil.copy2(os.path.join(root, fname), os.path.join(dest_dir, fname))

        except Exception as e:
            _set_progress(status="error", error=f"Install failed: {e}")
            raise InstallError(f"Install failed while copying files: {e}")

    # Success — record the new version as current, clean up the package.
    # (get_latest_release() was already called before download, so the
    # caller passes the intended version in separately if needed; here we
    # just trust the filename convention update-<version>.zip.)
    try:
        base = os.path.basename(zip_path)
        m = re.match(r"update-(.+)\.zip$", base)
        if m:
            _write_current_version(m.group(1))
    except Exception:
        pass

    try:
        os.remove(zip_path)
    except OSError:
        pass

    _set_progress(status="done", error=None)