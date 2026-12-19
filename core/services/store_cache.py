"""
Shared cache for app stores (zip downloads), built for a Raspberry Pi:

- The parsed app list of each store is kept in memory and on disk
  (/app/data/store_cache/<store>.json), so a restart does not mean downloading again.
- Stale-while-revalidate: once a store has a cache, opening the store answers at once with it
  and, when it is older than CACHE_TTL, refreshes it in a background thread. Only the very first
  load (no cache at all) or an explicit refresh waits for the download.
- One lock per store, at most MAX_PARALLEL_DOWNLOADS downloads at a time, zip streamed in chunks
  to a spooled temp file, and conditional requests (ETag / Last-Modified): a 304 skips the download.
"""
import json
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import urlparse

CACHE_TTL = 3600                  # refresh in background after 1 hour
MAX_ZIP_BYTES = 80 * 1024 * 1024  # 80 MB safety cap
MAX_PARALLEL_DOWNLOADS = 2

_CACHE_DIR = Path(os.getenv("PULSE_DATA_DIR", "/app/data")) / "store_cache"
_MEM: dict = {}                   # store_id -> {url, apps, fetched_at, etag, last_modified}
_LOCKS: dict = {}
_GLOBAL_LOCK = threading.Lock()
_BG_RUNNING: set = set()
_DOWNLOAD_SLOTS = threading.BoundedSemaphore(MAX_PARALLEL_DOWNLOADS)
_SAFE_ID = re.compile(r"[^A-Za-z0-9_.-]+")


def _lock_for(store_id: str) -> threading.Lock:
    with _GLOBAL_LOCK:
        if store_id not in _LOCKS:
            _LOCKS[store_id] = threading.Lock()
        return _LOCKS[store_id]


def _disk_path(store_id: str) -> Path:
    return _CACHE_DIR / f"{_SAFE_ID.sub('_', store_id) or 'store'}.json"


def _read_disk(store_id: str) -> Optional[dict]:
    try:
        data = json.loads(_disk_path(store_id).read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("apps"), list):
            return data
    except FileNotFoundError:
        pass
    except Exception as e:
        print(f"[StoreCache] Ignoring unreadable cache for {store_id}: {e}")
    return None


def _write_disk(store_id: str, entry: dict) -> None:
    try:
        _CACHE_DIR.mkdir(parents=True, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=str(_CACHE_DIR), suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(entry, f)
            os.replace(tmp_path, _disk_path(store_id))
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise
    except Exception as e:
        print(f"[StoreCache] Could not save cache for {store_id}: {e}")


def _get_cached(store_id: str, url: str) -> Optional[dict]:
    entry = _MEM.get(store_id)
    if entry is None:
        entry = _read_disk(store_id)
        if entry is not None:
            _MEM[store_id] = entry
    if entry is not None and entry.get("url") != url:
        return None  # store URL changed: the old list is not this store anymore
    return entry


def _download(url: str, etag: str = "", last_modified: str = ""):
    """Returns ("ok", tmpfile, headers) | ("not_modified", None, headers) | ("error", None, {})."""
    if urlparse(url).scheme not in ("http", "https"):
        return "error", None, {}
    headers = {"User-Agent": "Pulse/1.0"}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    with _DOWNLOAD_SLOTS:
        tmp = tempfile.SpooledTemporaryFile(max_size=2 * 1024 * 1024)
        try:
            req = urllib.request.Request(url, headers=headers)
            total = 0
            with urllib.request.urlopen(req, timeout=30) as r:
                resp_headers = {"etag": r.headers.get("ETag", ""), "last_modified": r.headers.get("Last-Modified", "")}
                while True:
                    chunk = r.read(64 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_ZIP_BYTES:
                        print(f"[StoreCache] Zip exceeded size limit for {url}")
                        tmp.close()
                        return "error", None, {}
                    tmp.write(chunk)
            tmp.seek(0)
            return "ok", tmp, resp_headers
        except urllib.error.HTTPError as e:
            tmp.close()
            if e.code == 304:
                return "not_modified", None, {}
            print(f"[StoreCache] fetch error {url}: HTTP {e.code}")
            return "error", None, {}
        except Exception as e:
            tmp.close()
            print(f"[StoreCache] fetch error {url}: {e}")
            return "error", None, {}


def _fetch_now(store_id: str, url: str, parse: Callable[[zipfile.ZipFile], list], label: str) -> list:
    """Download (if changed) and parse under the store's lock. Keeps the old list on any failure."""
    with _lock_for(store_id):
        cached = _get_cached(store_id, url)
        # Someone else refreshed while we waited for the lock
        if cached and time.time() - cached.get("fetched_at", 0) < 5:
            return cached["apps"]

        print(f"[StoreCache] Fetching {label} from {url}")
        status, tmp, headers = _download(
            url,
            (cached or {}).get("etag", ""),
            (cached or {}).get("last_modified", ""),
        )
        if status == "not_modified" and cached:
            cached["fetched_at"] = time.time()
            _MEM[store_id] = cached
            _write_disk(store_id, cached)
            print(f"[StoreCache] {label}: not modified")
            return cached["apps"]
        if status != "ok":
            return cached["apps"] if cached else []

        try:
            with zipfile.ZipFile(tmp) as zf:
                apps = parse(zf)
        except Exception as e:
            print(f"[StoreCache] Error parsing {label}: {e}")
            return cached["apps"] if cached else []
        finally:
            try:
                tmp.close()
            except Exception:
                pass

        apps.sort(key=lambda a: (a.get("name") or "").lower())
        entry = {
            "url": url,
            "apps": apps,
            "fetched_at": time.time(),
            "etag": headers.get("etag", ""),
            "last_modified": headers.get("last_modified", ""),
        }
        _MEM[store_id] = entry
        _write_disk(store_id, entry)
        print(f"[StoreCache] {label}: loaded {len(apps)} apps")
        return apps


def _refresh_in_background(store_id: str, url: str, parse, label: str) -> None:
    with _GLOBAL_LOCK:
        if store_id in _BG_RUNNING:
            return
        _BG_RUNNING.add(store_id)

    def run():
        try:
            _fetch_now(store_id, url, parse, label)
        except Exception as e:
            print(f"[StoreCache] Background refresh failed for {label}: {e}")
        finally:
            with _GLOBAL_LOCK:
                _BG_RUNNING.discard(store_id)

    threading.Thread(target=run, name=f"store-refresh-{store_id}", daemon=True).start()


def cached_fetch(store_id: str, url: str, parse: Callable[[zipfile.ZipFile], list],
                 force: bool = False, label: str = "") -> list:
    label = label or store_id
    if not force:
        cached = _get_cached(store_id, url)
        if cached is not None:
            if time.time() - cached.get("fetched_at", 0) >= CACHE_TTL:
                _refresh_in_background(store_id, url, parse, label)
            return cached["apps"]
    return _fetch_now(store_id, url, parse, label)


def bust(store_id: str, delete_disk: bool = True) -> None:
    _MEM.pop(store_id, None)
    if delete_disk:
        try:
            _disk_path(store_id).unlink()
        except FileNotFoundError:
            pass
        except Exception:
            pass


def bust_all() -> None:
    for sid in list(_MEM.keys()):
        bust(sid)
