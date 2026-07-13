import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import urllib.error
import uuid
import flask
from flask import Flask, render_template, request, jsonify
import yt_dlp

import update_manager  # GitHub-based app update system — see update_manager.py

app = Flask(__name__)

# { job_id: {...structured job state...} }
jobs: dict[str, dict] = {}
jobs_lock = threading.Lock()


# ── App metadata (for the Settings → About panel) ─────────────────────────────
# Static identity fields for the app itself. Everything that can vary by
# machine/install (library versions, ffmpeg, OS) is resolved at request time
# in /api/system-info instead of being hardcoded here.
APP_NAME = "Media Tools"
APP_VERSION = update_manager.get_current_version()  # reads version.json — see update_manager.py
APP_BUILD = "2026.07.11"
APP_RELEASE_CHANNEL = "Stable"
APP_DEVELOPER = "Pranav Patil"
APP_LICENSE = "MIT"


def _detect_ffmpeg_version() -> str:
    """Best-effort ffmpeg version lookup. Never raises — falls back to a
    friendly 'Not found' string so the About panel can render either way."""
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        return "Not found"
    try:
        result = subprocess.run(
            [ffmpeg_path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        first_line = (result.stdout or "").splitlines()[0] if result.stdout else ""
        # Typical first line: "ffmpeg version 6.1.1-...  Copyright ..."
        m = re.search(r"ffmpeg version (\S+)", first_line)
        return m.group(1) if m else (first_line.strip() or "Unknown")
    except Exception:
        return "Unknown"


# ── Update checking / applying (Settings → Updates panel) ─────────────────────
# Everything below is new and additive: it never touches build_opts,
# run_download, the QueueManager, or any download/preview route. It only
# reads package metadata (PyPI) and, when explicitly asked via POST, runs
# `pip install --upgrade` for the one package (yt-dlp) that can safely be
# self-updated this way. FFmpeg and the app itself are not auto-updatable
# from here, and the endpoints say so honestly rather than pretending to.

updates_lock = threading.Lock()
update_history: list[dict] = []  # most recent first, in-memory only


def _get_latest_pypi_version(package: str) -> str | None:
    """Query PyPI's JSON API for a package's latest published version.
    Returns None (never raises) if the lookup fails for any reason."""
    try:
        req = urllib.request.Request(
            f"https://pypi.org/pypi/{package}/json",
            headers={"User-Agent": "media-tools-update-check"},
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data.get("info", {}).get("version")
    except Exception:
        return None


def _get_installed_pypi_version(package: str) -> str | None:
    """Ask pip for the currently installed version of a package. Used after
    an upgrade to report the new version without needing a process restart
    to pick up an updated __version__ attribute."""
    try:
        result = subprocess.run(
            [sys.executable, "-m", "pip", "show", package],
            capture_output=True,
            text=True,
            timeout=15,
        )
        for line in (result.stdout or "").splitlines():
            if line.lower().startswith("version:"):
                return line.split(":", 1)[1].strip()
    except Exception:
        pass
    return None


def _record_update_history(component: str, previous: str, updated: str, status: str):
    with updates_lock:
        update_history.insert(0, {
            "date": time.strftime("%Y-%m-%d %H:%M"),
            "component": component,
            "previous_version": previous or "—",
            "updated_version": updated or "—",
            "status": status,
        })
        del update_history[50:]


# ── Format helpers ────────────────────────────────────────────────────────────
# UNCHANGED — byte-for-byte identical to the original file.

AUDIO_CODEC_MAP = {
    "mp3": "mp3", "m4a": "m4a", "aac": "aac",
    "flac": "flac", "wav": "wav", "opus": "libopus",
}

VIDEO_HEIGHT_MAP = {
    "1080p": 1080, "720p": 720, "480p": 480,
    "360p": 360, "240p": 240, "144p": 144,
}

VALID_AUDIO_BITRATES = {"best", "320", "192", "128", "96", "64"}


def resolve_video_format(quality: str, fmt: str) -> str:
    codec = "vcodec^=avc1"
    h = VIDEO_HEIGHT_MAP.get(quality) if quality != "best" else None
    height_filter = f"[height<={h}]" if h else ""
    ext_filter = f"[ext={fmt}]" if fmt != "best" else ""

    return (
        f"bestvideo{height_filter}{ext_filter}[{codec}]+bestaudio[ext=m4a]"
        f"/bestvideo{height_filter}[{codec}]+bestaudio"
        f"/bestvideo{height_filter}{ext_filter}+bestaudio"
        f"/best{height_filter}{ext_filter}"
        f"/best{height_filter}"
        f"/best"
    )


def build_audio_pp(quality: str, fmt: str) -> dict:
    codec = AUDIO_CODEC_MAP.get(fmt, "mp3")
    pp = {"key": "FFmpegExtractAudio", "preferredcodec": codec}
    if quality != "best" and quality in VALID_AUDIO_BITRATES:
        pp["preferredquality"] = quality
    return pp


def build_opts(mode, media_type, quality, fmt, output_dir, progress_hook, pp_hook=None) -> dict:
    os.makedirs(output_dir, exist_ok=True)

    if mode == "playlist":
        outtmpl = os.path.join(
            output_dir,
            "%(playlist_title)s",
            "%(playlist_index)s - %(title)s.%(ext)s",
        )
    else:
        outtmpl = os.path.join(output_dir, "%(title)s.%(ext)s")

    base = {
        "noplaylist":   mode == "single",
        "yes_playlist": mode == "playlist",
        "ignoreerrors": True,
        "outtmpl":      outtmpl,
        "quiet":        True,
        "no_warnings":  True,
        "progress_hooks": [progress_hook],
    }
    if pp_hook:
        base["postprocessor_hooks"] = [pp_hook]

    if media_type == "video":
        base["format"] = resolve_video_format(quality, fmt)
        base["merge_output_format"] = fmt if fmt != "best" else "mp4"
        if fmt != "best":
            base["postprocessors"] = [{"key": "FFmpegVideoConvertor", "preferedformat": fmt}]
    else:
        base["format"] = "bestaudio/best"
        if fmt != "best":
            base["postprocessors"] = [build_audio_pp(quality, fmt)]

    return base


def _best_thumbnail(info: dict, video_id: str | None = None) -> str | None:
    thumb = info.get("thumbnail")
    if not thumb and info.get("thumbnails"):
        candidates = [t for t in info["thumbnails"] if t.get("url")]
        if candidates:
            thumb = candidates[-1]["url"]
    if not thumb and video_id:
        thumb = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    return thumb


def fetch_single_preview(url: str) -> dict:
    opts = {
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)

    if info.get("_type") == "playlist" and info.get("entries"):
        info = next((e for e in info["entries"] if e), info)

    duration = info.get("duration")
    is_live = bool(info.get("is_live") or info.get("was_live"))
    is_shorts = bool(duration and duration <= 60 and "/shorts/" in url)
    width, height = info.get("width"), info.get("height")
    resolution = info.get("resolution") or (f"{width}x{height}" if width and height else None)

    return {
        "type": "single",
        "title": info.get("title") or "Untitled",
        "thumbnail": _best_thumbnail(info, info.get("id")),
        "channel": info.get("uploader") or info.get("channel") or "Unknown",
        "duration": duration,
        "upload_date": info.get("upload_date"),
        "view_count": info.get("view_count"),
        "description": (info.get("description") or "").strip()[:280],
        "resolution": resolution,
        "filesize": info.get("filesize") or info.get("filesize_approx"),
        "is_live": is_live,
        "is_shorts": is_shorts,
    }


def fetch_playlist_preview(url: str) -> dict:
    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": "in_playlist",
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)

    entries = [e for e in (info.get("entries") or []) if e]
    total = len(entries)

    total_duration = 0
    have_all_durations = total > 0
    for e in entries:
        d = e.get("duration")
        if d:
            total_duration += d
        else:
            have_all_durations = False

    first_five = []
    for e in entries[:5]:
        vid = e.get("id")
        first_five.append({
            "title": e.get("title") or "Untitled",
            "duration": e.get("duration"),
            "thumbnail": _best_thumbnail(e, vid),
        })

    pl_thumb = _best_thumbnail(info)
    if not pl_thumb and first_five:
        pl_thumb = first_five[0]["thumbnail"]

    return {
        "type": "playlist",
        "title": info.get("title") or "Untitled playlist",
        "channel": info.get("uploader") or info.get("channel") or "Unknown",
        "thumbnail": pl_thumb,
        "video_count": total,
        "total_duration": total_duration if have_all_durations else None,
        "videos": first_five,
        "more_count": max(0, total - 5),
    }


def run_download(job_id, url, mode, media_type, quality, fmt, output_dir):
    current = {"n": 0, "total": 0}

    def log(msg):
        with jobs_lock:
            jobs[job_id]["log"].append(msg)

    def set_job(**kw):
        with jobs_lock:
            jobs[job_id].update(kw)

    ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")

    def clean(s):
        return ANSI_RE.sub("", s or "").strip()

    def progress_hook(d):
        status = d.get("status")
        if status == "downloading":
            pct_str = clean(d.get("_percent_str"))
            speed_str = clean(d.get("_speed_str"))
            eta_str = clean(d.get("_eta_str"))
            fname = os.path.basename(d.get("filename", ""))
            downloaded = d.get("downloaded_bytes") or 0
            total_bytes = d.get("total_bytes") or d.get("total_bytes_estimate") or 0

            if total_bytes:
                pct = downloaded / total_bytes * 100
            elif d.get("fragment_index") and d.get("fragment_count"):
                pct = d["fragment_index"] / d["fragment_count"] * 100
            else:
                m = re.search(r"([\d.]+)\s*%", pct_str)
                pct = float(m.group(1)) if m else 0.0
            pct = max(0.0, min(100.0, pct))

            n, total = current["n"], current["total"]
            prefix = f"[{n}/{total}] " if total > 1 else ""
            msg = f"[downloading] {prefix}{fname}  {pct_str}  speed: {speed_str}  eta: {eta_str}"
            with jobs_lock:
                logs = jobs[job_id]["log"]
                if logs and logs[-1].startswith("[downloading]"):
                    logs[-1] = msg
                else:
                    logs.append(msg)

            playlist_pct = pct
            if total > 1:
                playlist_pct = ((n - 1) + pct / 100) / total * 100
            playlist_pct = max(0.0, min(100.0, playlist_pct))

            set_job(
                phase="downloading",
                current_filename=fname,
                speed=speed_str,
                eta=eta_str,
                downloaded_bytes=downloaded,
                total_bytes=total_bytes,
                percent=round(pct, 1),
                playlist_percent=round(playlist_pct, 1),
                playlist_index=n,
                playlist_total=total,
            )
        elif status == "finished":
            fname = os.path.basename(d.get("filename", ""))
            if current["total"] > 1:
                current["n"] = min(current["n"] + 1, current["total"])
            log(f"[finished]    {fname} – processing…")
            set_job(phase="converting")
        elif status == "error":
            log(f"[error]       {d.get('filename', '')}")
            set_job(phase="error")

    def pp_hook(d):
        status = d.get("status")
        name = d.get("postprocessor", "")
        if status == "started":
            phase = "merging" if "Merg" in name else "converting"
            set_job(phase=phase)

    try:
        set_job(phase="preparing")
        log(f"Starting {mode} {media_type} download…")
        log(f"URL     : {url}")
        log(f"Quality : {quality}   Format : {fmt.upper()}")
        log("─" * 52)

        opts = build_opts(mode, media_type, quality, fmt, output_dir, progress_hook, pp_hook)

        with yt_dlp.YoutubeDL(opts) as ydl:
            playlist_entries = []
            try:
                info = ydl.extract_info(url, download=False, process=False)

                if mode == "playlist" and (info.get("_type") == "playlist" or "entries" in info):
                    entries = list(info.get("entries") or [])
                    playlist_entries = [e for e in entries if e]
                    total   = len(playlist_entries)
                    title   = info.get("title") or info.get("playlist_title") or "Unknown playlist"

                    current["total"] = total
                    current["n"]     = 1

                    pl_thumb = _best_thumbnail(info)
                    if not pl_thumb and playlist_entries:
                        pl_thumb = _best_thumbnail(playlist_entries[0], playlist_entries[0].get("id"))

                    set_job(
                        title=title,
                        playlist_title=title,
                        thumbnail=pl_thumb,
                        channel=info.get("uploader") or info.get("channel") or "",
                        playlist_total=total,
                        playlist_index=1,
                        is_playlist=True,
                    )

                    log(f"Playlist: {title}")
                    log(f"Videos  : {total} items")
                    log("─" * 52)
                    for i, entry in enumerate(playlist_entries, 1):
                        vtitle = entry.get("title") or f"Video {i}"
                        log(f"  {i:>3}. {vtitle}")
                    log("─" * 52)
                else:
                    title = info.get("title") or "Unknown"
                    current["total"] = 1
                    current["n"]     = 1
                    thumb = _best_thumbnail(info, info.get("id"))
                    set_job(
                        title=title,
                        thumbnail=thumb,
                        channel=info.get("uploader") or info.get("channel") or "",
                        current_title=title,
                        current_thumbnail=thumb,
                        playlist_total=1,
                        playlist_index=1,
                        is_playlist=False,
                    )
                    log(f"Title   : {title}")
                    log("─" * 52)
            except Exception as e:
                log(f"[warning] Metadata extraction partial/failed: {e}")

            if mode == "playlist" and playlist_entries:
                ret = 0
                for idx, entry in enumerate(playlist_entries, 1):
                    video_url = entry.get("url") or entry.get("webpage_url") or entry.get("id")
                    if video_url:
                        if not video_url.startswith("http"):
                            video_url = f"https://www.youtube.com/watch?v={video_url}"

                        set_job(
                            current_title=entry.get("title") or f"Video {idx}",
                            current_thumbnail=_best_thumbnail(entry, entry.get("id")),
                            playlist_index=idx,
                            phase="downloading",
                        )

                        item_ret = ydl.download([video_url])
                        if item_ret != 0:
                            ret = item_ret
            else:
                ret = ydl.download([url])

        if ret == 0:
            log("─" * 52)
            log("✓ Download complete.")
            set_job(status="done", phase="finished", percent=100, playlist_percent=100)
        else:
            log("─" * 52)
            log("⚠ Finished with some errors.")
            set_job(status="error", phase="error")

    except Exception as exc:
        log(f"✗ Fatal error: {exc}")
        set_job(status="error", phase="error")


class QueueManager:
    def __init__(self):
        self.cond = threading.Condition()
        self.pending: list[str] = []
        self.current_id: str | None = None
        self.history: list[dict] = []
        self._worker_started = False

    def _ensure_worker(self):
        if not self._worker_started:
            self._worker_started = True
            threading.Thread(target=self._worker_loop, daemon=True).start()

    def _worker_loop(self):
        while True:
            with self.cond:
                while not self.pending:
                    self.cond.wait()
                job_id = self.pending.pop(0)
                self.current_id = job_id

            with jobs_lock:
                job = jobs.get(job_id)

            if job is None:
                with self.cond:
                    self.current_id = None
                    self.cond.notify_all()
                continue

            run_download(
                job_id,
                job["url"], job["mode"], job["media_type"],
                job["quality"], job["format"], job["output_dir"],
            )

            with jobs_lock:
                snap = self._snapshot(job_id)

            with self.cond:
                self.current_id = None
                if snap:
                    self.history.insert(0, snap)
                    self.history = self.history[:20]
                self.cond.notify_all()

    def add(self, job_id, front=False):
        self._ensure_worker()
        with self.cond:
            if front:
                self.pending.insert(0, job_id)
            else:
                self.pending.append(job_id)
            self.cond.notify_all()

    def remove(self, job_id):
        with self.cond:
            if job_id in self.pending:
                self.pending.remove(job_id)
                return True
            return False

    def reorder(self, job_id, direction):
        with self.cond:
            if job_id not in self.pending:
                return False
            i = self.pending.index(job_id)
            j = i - 1 if direction == "up" else i + 1
            if 0 <= j < len(self.pending):
                self.pending[i], self.pending[j] = self.pending[j], self.pending[i]
                return True
            return False

    def start_now(self, job_id):
        with self.cond:
            if job_id not in self.pending:
                return False
            self.pending.remove(job_id)
            self.pending.insert(0, job_id)
            self.cond.notify_all()
            return True

    def get_history(self):
        with self.cond:
            return list(self.history)

    def snapshot_state(self):
        with self.cond:
            pending_ids = list(self.pending)
            current_id = self.current_id
            history = list(self.history)
        with jobs_lock:
            queue_list = [s for s in (self._snapshot(jid) for jid in pending_ids) if s]
            current = self._snapshot(current_id) if current_id else None
        return {"queue": queue_list, "current": current, "history": history}

    def _snapshot(self, job_id):
        job = jobs.get(job_id)
        if not job:
            return None
        return {
            "job_id": job_id,
            "url": job.get("url"),
            "output_dir": job.get("output_dir"),
            "title": job.get("title"),
            "thumbnail": job.get("thumbnail"),
            "channel": job.get("channel"),
            "mode": job.get("mode"),
            "media_type": job.get("media_type"),
            "quality": job.get("quality"),
            "format": job.get("format"),
            "status": job.get("status"),
            "phase": job.get("phase"),
            "badge": self._badge(job),
            "timestamp": job.get("timestamp"),
        }

    @staticmethod
    def _badge(job):
        status = job.get("status")
        phase = job.get("phase")
        if status == "done":
            return "Completed"
        if status == "error":
            return "Failed"
        if phase == "preparing":
            return "Preparing"
        if phase == "downloading":
            return "Downloading"
        if phase in ("merging", "converting"):
            return "Processing"
        return "Queued"


queue_manager = QueueManager()


def create_job(data: dict):
    url        = (data.get("url") or "").strip()
    mode       = data.get("mode", "single")
    media_type = data.get("media_type", "video")
    quality    = data.get("quality", "best")
    fmt        = data.get("format", "best")
    output_dir = (data.get("output_dir") or "youtube downloads").strip()

    if not url:
        return None, ("URL is required", 400)

    job_id = str(uuid.uuid4())
    with jobs_lock:
        jobs[job_id] = {
            "url": url,
            "mode": mode,
            "output_dir": output_dir,
            "timestamp": time.time(),
            "status": "running",
            "phase": None,
            "log": [],
            "title": (data.get("title") or "").strip(),
            "channel": (data.get("channel") or "").strip(),
            "thumbnail": data.get("thumbnail") or "",
            "is_playlist": mode == "playlist",
            "playlist_title": "",
            "playlist_index": 0,
            "playlist_total": 0,
            "current_title": "",
            "current_thumbnail": "",
            "current_filename": "",
            "speed": "",
            "eta": "",
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "percent": 0.0,
            "playlist_percent": 0.0,
            "quality": quality,
            "format": fmt,
            "media_type": media_type,
        }
    return job_id, None


def _copy_job_as_new(job_id):
    with jobs_lock:
        src = jobs.get(job_id)
        if not src:
            return None, ("Job not found", 404)
        payload = {
            "url": src.get("url"),
            "mode": src.get("mode"),
            "media_type": src.get("media_type"),
            "quality": src.get("quality"),
            "format": src.get("format"),
            "output_dir": src.get("output_dir"),
            "title": src.get("title"),
            "thumbnail": src.get("thumbnail"),
            "channel": src.get("channel"),
        }
    return create_job(payload)


# ── Routes ────────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/preview", methods=["POST"])
def preview():
    data = request.json or {}
    url  = (data.get("url") or "").strip()
    mode = data.get("mode", "single")

    if not url:
        return jsonify({"error": "URL is required"}), 400

    try:
        if mode == "playlist":
            result = fetch_playlist_preview(url)
        else:
            result = fetch_single_preview(url)
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/download", methods=["POST"])
def download():
    data = request.json or {}
    job_id, err = create_job(data)
    if err:
        message, code = err
        return jsonify({"error": message}), code

    queue_manager.add(job_id, front=True)
    return jsonify({"job_id": job_id})


@app.route("/queue/add", methods=["POST"])
def queue_add():
    data = request.json or {}
    job_id, err = create_job(data)
    if err:
        message, code = err
        return jsonify({"error": message}), code

    queue_manager.add(job_id, front=False)
    return jsonify({"job_id": job_id})


@app.route("/queue", methods=["GET"])
def queue_state():
    return jsonify(queue_manager.snapshot_state())


@app.route("/queue/remove", methods=["POST"])
def queue_remove():
    data = request.json or {}
    job_id = data.get("job_id")
    ok = queue_manager.remove(job_id)
    return jsonify({"ok": ok})


@app.route("/queue/reorder", methods=["POST"])
def queue_reorder():
    data = request.json or {}
    job_id = data.get("job_id")
    direction = data.get("direction")
    ok = queue_manager.reorder(job_id, direction)
    return jsonify({"ok": ok})


@app.route("/queue/start", methods=["POST"])
def queue_start():
    data = request.json or {}
    job_id = data.get("job_id")
    ok = queue_manager.start_now(job_id)
    return jsonify({"ok": ok})


@app.route("/queue/duplicate", methods=["POST"])
def queue_duplicate():
    data = request.json or {}
    new_id, err = _copy_job_as_new(data.get("job_id"))
    if err:
        message, code = err
        return jsonify({"error": message}), code
    queue_manager.add(new_id, front=False)
    return jsonify({"job_id": new_id})


@app.route("/queue/retry", methods=["POST"])
def queue_retry():
    data = request.json or {}
    new_id, err = _copy_job_as_new(data.get("job_id"))
    if err:
        message, code = err
        return jsonify({"error": message}), code
    queue_manager.add(new_id, front=False)
    return jsonify({"job_id": new_id})


@app.route("/status/<job_id>")
def status(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    return jsonify(job)

@app.route('/settings')
def settings():
    return render_template('settings.html')


@app.route("/api/system-info")
def api_system_info():
    try:
        info = {
            "app_name": APP_NAME,
            "version": APP_VERSION,
            "build": APP_BUILD,
            "release_channel": APP_RELEASE_CHANNEL,
            "developer": APP_DEVELOPER,
            "python_version": platform.python_version(),
            "flask_version": getattr(flask, "__version__", "Unknown"),
            "yt_dlp_version": getattr(yt_dlp, "__version__", "Unknown"),
            "ffmpeg_version": _detect_ffmpeg_version(),
            "license": APP_LICENSE,
            "platform": f"{platform.system()} {platform.release()}".strip(),
        }
        return jsonify(info)
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/check-updates")
def api_check_updates():
    """Powers the Settings → Updates panel's yt-dlp/ffmpeg/app component
    cards (PyPI-based). Distinct from GET /api/check-update (singular),
    which is the new GitHub-release-based check for the app itself."""
    installed_yt_dlp = getattr(yt_dlp, "__version__", "Unknown")
    latest_yt_dlp = _get_latest_pypi_version("yt-dlp")

    yt_dlp_info = {
        "installed": installed_yt_dlp,
        "latest": latest_yt_dlp or installed_yt_dlp,
        "update_available": bool(latest_yt_dlp) and latest_yt_dlp != installed_yt_dlp,
        "checked": latest_yt_dlp is not None,
    }

    ffmpeg_installed = _detect_ffmpeg_version()
    ffmpeg_info = {
        "installed": ffmpeg_installed,
        "latest": ffmpeg_installed,
        "update_available": False,
        "checked": False,
    }

    app_info = {
        "installed": APP_VERSION,
        "latest": APP_VERSION,
        "update_available": False,
        "checked": True,
    }

    return jsonify({
        "app_update": app_info,
        "yt_dlp": yt_dlp_info,
        "ffmpeg": ffmpeg_info,
        "last_checked": time.strftime("%Y-%m-%d %H:%M"),
    })


@app.route("/api/update/yt-dlp", methods=["POST"])
def api_update_yt_dlp():
    old_version = getattr(yt_dlp, "__version__", "Unknown")
    try:
        result = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--upgrade",
             "--break-system-packages", "yt-dlp"],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode != 0:
            _record_update_history("yt-dlp", old_version, old_version, "Failed")
            return jsonify({
                "success": False,
                "message": "yt-dlp update failed.",
                "details": (result.stderr or result.stdout or "")[-2000:],
                "old_version": old_version,
                "new_version": old_version,
            }), 500

        new_version = _get_installed_pypi_version("yt-dlp") or old_version
        already_latest = new_version == old_version
        _record_update_history(
            "yt-dlp", old_version, new_version,
            "Successful" if not already_latest else "Already up to date",
        )
        return jsonify({
            "success": True,
            "already_latest": already_latest,
            "message": (
                "yt-dlp is already up to date."
                if already_latest else
                "yt-dlp updated successfully. Restart the app to use the new version."
            ),
            "old_version": old_version,
            "new_version": new_version,
        })
    except subprocess.TimeoutExpired:
        _record_update_history("yt-dlp", old_version, old_version, "Failed")
        return jsonify({
            "success": False,
            "message": "yt-dlp update timed out.",
            "old_version": old_version,
            "new_version": old_version,
        }), 504
    except Exception as e:
        _record_update_history("yt-dlp", old_version, old_version, "Failed")
        return jsonify({
            "success": False,
            "message": f"yt-dlp update failed: {e}",
            "old_version": old_version,
            "new_version": old_version,
        }), 500


@app.route("/api/update/ffmpeg", methods=["POST"])
def api_update_ffmpeg():
    version = _detect_ffmpeg_version()
    _record_update_history("FFmpeg", version, version, "Unsupported")
    return jsonify({
        "success": False,
        "unsupported": True,
        "message": "Automatic FFmpeg updates aren't supported. Please update FFmpeg using your operating system's package manager.",
        "old_version": version,
        "new_version": version,
    }), 200


@app.route("/api/update/application", methods=["POST"])
def api_update_application():
    """Now backed by the real GitHub update flow in update_manager.py:
    downloads the latest release synchronously and installs it. For a
    progress bar during download, use POST /api/download-update +
    GET /api/update-progress instead — this route stays for the existing
    'Update Components' button and just does it all in one blocking call."""
    old_version = update_manager.get_current_version()
    try:
        release = update_manager.get_latest_release()
    except update_manager.UpdateCheckError as e:
        _record_update_history("Media Tools", old_version, old_version, "Failed")
        return jsonify({"success": False, "message": str(e)}), 502

    if not update_manager.compare_versions(old_version, release["version"]):
        return jsonify({
            "success": True,
            "already_latest": True,
            "message": "Media Tools is already up to date.",
            "old_version": old_version,
            "new_version": old_version,
        })

    if not release.get("download_url"):
        return jsonify({
            "success": False,
            "message": "No downloadable release asset was found on GitHub.",
        }), 502

    update_manager.download_update(
        release["download_url"], release["version"], release.get("is_source_zip", False)
    )
    progress = update_manager.get_progress()
    if progress["status"] != "downloaded":
        _record_update_history("Media Tools", old_version, old_version, "Failed")
        return jsonify({
            "success": False,
            "message": progress.get("error") or "Download failed.",
        }), 502

    try:
        update_manager.install_update(progress["asset_path"], progress.get("is_source_zip", False))
    except update_manager.InstallError as e:
        _record_update_history("Media Tools", old_version, old_version, "Failed")
        return jsonify({"success": False, "message": str(e)}), 500

    new_version = update_manager.get_current_version()
    _record_update_history("Media Tools", old_version, new_version, "Successful")
    threading.Thread(target=_delayed_restart, daemon=True).start()
    return jsonify({
        "success": True,
        "message": "Media Tools updated successfully. Restarting…",
        "old_version": old_version,
        "new_version": new_version,
    })


@app.route("/api/update-history")
def api_update_history():
    with updates_lock:
        return jsonify({"history": list(update_history)})


# ── GitHub-based application update system ─────────────────────────────────
# New in this revision. Uses update_manager.py exclusively (imported at the
# top of this file) — no changes to any of the download/queue/preview/
# yt-dlp logic above. See update_manager.py for get_current_version /
# get_latest_release / compare_versions / download_update / install_update.

@app.route("/api/version")
def api_version():
    """Frontend should always read the running app's version from here
    instead of hardcoding it anywhere in JS/HTML."""
    return jsonify({"version": update_manager.get_current_version()})


@app.route("/api/check-update")
def api_check_update():
    """GitHub-release-based check for the application itself. Distinct from
    GET /api/check-updates (plural), which checks yt-dlp/ffmpeg/app via PyPI
    for the existing Updates panel component cards."""
    current = update_manager.get_current_version()
    try:
        release = update_manager.get_latest_release()
    except update_manager.UpdateCheckError as e:
        return jsonify({"error": str(e)}), 502

    if not update_manager.compare_versions(current, release["version"]):
        return jsonify({"update_available": False, "current_version": current})

    return jsonify({
        "update_available": True,
        "current_version": current,
        "latest_version": release["version"],
        "release_notes": release["release_notes"],
        "download_url": release["download_url"],
        "published_at": release["published_at"],
        "size": release["size"],
        "mandatory": False,
    })


@app.route("/api/release-notes")
def api_release_notes():
    try:
        release = update_manager.get_latest_release()
    except update_manager.UpdateCheckError as e:
        return jsonify({"error": str(e)}), 502
    return jsonify({
        "version": release["version"],
        "published_at": release["published_at"],
        "release_notes": release["release_notes"],
    })


@app.route("/api/download-update", methods=["POST"])
def api_download_update():
    """Starts a background download of the latest release asset. Poll
    GET /api/update-progress for status/percent/speed."""
    try:
        release = update_manager.get_latest_release()
    except update_manager.UpdateCheckError as e:
        return jsonify({"error": str(e)}), 502

    if not release.get("download_url"):
        return jsonify({"error": "No downloadable asset found on the latest release."}), 502

    threading.Thread(
        target=update_manager.download_update,
        args=(release["download_url"], release["version"], release.get("is_source_zip", False)),
        daemon=True,
    ).start()
    return jsonify({"status": "started", "version": release["version"]})


@app.route("/api/update-progress")
def api_update_progress():
    return jsonify(update_manager.get_progress())


@app.route("/api/cancel-update", methods=["POST"])
def api_cancel_update():
    update_manager.cancel_download()
    return jsonify({"status": "cancelled"})


@app.route("/api/install-update", methods=["POST"])
def api_install_update():
    """Installs a previously-downloaded update package (status must be
    'downloaded') and restarts the app process in place so the new code
    takes effect. Never deletes/overwrites anything in
    update_manager.PRESERVE_PATHS (downloads, settings, updates/ itself)."""
    progress = update_manager.get_progress()
    if progress.get("status") != "downloaded":
        return jsonify({"error": "No downloaded update is ready to install."}), 400

    try:
        update_manager.install_update(progress["asset_path"], progress.get("is_source_zip", False))
    except update_manager.InstallError as e:
        return jsonify({"error": str(e)}), 500

    threading.Thread(target=_delayed_restart, daemon=True).start()
    return jsonify({"status": "installing", "message": "Update installed. Restarting the app…"})


def _delayed_restart():
    """Gives the HTTP response a moment to flush to the client, then
    replaces the current process image in place — works whether the app is
    run directly (`python app.py`) or under a process manager."""
    time.sleep(1.2)
    os.execv(sys.executable, [sys.executable] + sys.argv)


if __name__ == "__main__":
    app.run(debug=True, port=5000)