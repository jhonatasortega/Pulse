"""
Store registry — manages the list of app stores in /app/data/stores.json.
Each store entry: { id, name, type, url, enabled }
"""
import json
import os
import platform
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlparse

_DATA_DIR = Path(os.getenv("PULSE_DATA_DIR", "/app/data"))
_STORES_FILE = _DATA_DIR / "stores.json"
_LOCK = threading.Lock()

_IS_ARM = platform.machine().lower() in ("aarch64", "arm64", "armv7l", "armv8l")

DEFAULT_STORES = [
    {
        "id":      "tmc",
        "name":    "TMC Store",
        "type":    "github_tmc",
        "url":     "https://github.com/mariosemes/CasaOS-TMCstore",
        "enabled": True,
    },
    {
        "id":      "cp0204-play",
        "name":    "Play Store (x86)",
        "type":    "zip",
        "url":     "https://play.cuse.eu.org/Cp0204-AppStore-Play.zip",
        "enabled": not _IS_ARM,
    },
    {
        "id":      "cp0204-play-arm",
        "name":    "Play Store (ARM)",
        "type":    "zip",
        "url":     "https://play.cuse.eu.org/Cp0204-AppStore-Play-arm.zip",
        "enabled": True,
    },
    {
        "id":      "home-automation",
        "name":    "Home Automation Store",
        "type":    "zip",
        "url":     "https://github.com/mr-manuel/CasaOS-HomeAutomation-AppStore/archive/refs/tags/latest.zip",
        "enabled": True,
    },
    {
        "id":      "big-bear",
        "name":    "Big Bear Store",
        "type":    "zip",
        "url":     "https://github.com/bigbeartechworld/big-bear-casaos/archive/refs/heads/master.zip",
        "enabled": True,
    },
    {
        "id":      "pentest",
        "name":    "Pentest Tools",
        "type":    "zip",
        "url":     "https://github.com/arch3rPro/Pentest-Docker/archive/refs/heads/master.zip",
        "enabled": False,
    },
]


def _validate_url(url: str) -> str:
    clean = (url or "").strip()
    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Store URL must start with http:// or https://")
    return clean


def _load() -> list:
    try:
        if _STORES_FILE.exists():
            data = json.loads(_STORES_FILE.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
    except Exception:
        pass
    return [dict(s) for s in DEFAULT_STORES]


def _save_unlocked(stores: list) -> None:
    _DATA_DIR.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(_DATA_DIR), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(stores, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, _STORES_FILE)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def list_stores() -> list:
    with _LOCK:
        return _load()


def add_store(store_id: str, name: str, url: str, store_type: str = "zip") -> dict:
    clean_id = (store_id or "").strip()
    clean_name = (name or "").strip()
    if not clean_id or not clean_name:
        raise ValueError("Store ID and name are required")
    clean_url = _validate_url(url)

    with _LOCK:
        stores = _load()
        if any(s["id"] == clean_id for s in stores):
            raise ValueError(f"Store '{clean_id}' already exists")
        entry = {"id": clean_id, "name": clean_name, "type": store_type, "url": clean_url, "enabled": True}
        stores.append(entry)
        _save_unlocked(stores)
        return entry


def remove_store(store_id: str) -> None:
    with _LOCK:
        stores = _load()
        stores = [s for s in stores if s["id"] != store_id]
        _save_unlocked(stores)


def toggle_store(store_id: str, enabled: bool) -> dict:
    with _LOCK:
        stores = _load()
        for s in stores:
            if s["id"] == store_id:
                s["enabled"] = enabled
                _save_unlocked(stores)
                return s
    raise ValueError(f"Store '{store_id}' not found")


def get_enabled_stores() -> list:
    with _LOCK:
        if not _STORES_FILE.exists():
            return [dict(s) for s in DEFAULT_STORES if s.get("enabled", True)]
        stores = _load()
        return [s for s in stores if s.get("enabled", True)]
