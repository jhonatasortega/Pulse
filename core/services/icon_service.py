"""
Custom icons for any app or container (store, manual or one started by compose in a terminal).
Kept in /app/data/icons.json as { key: icon }, where key is a compose project name or a
container name, and icon is an http(s) URL or a small data:image/... URL from an upload.
"""
import json
import os
import re
import tempfile
import threading
from pathlib import Path

_DATA_DIR = Path(os.getenv("PULSE_DATA_DIR", "/app/data"))
_ICONS_FILE = _DATA_DIR / "icons.json"
_LOCK = threading.Lock()
_cache: dict | None = None
_cache_mtime: float = -1.0

MAX_DATA_URL_BYTES = 150 * 1024
_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
_DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$")


def _load_unlocked() -> dict:
    global _cache, _cache_mtime
    try:
        mtime = _ICONS_FILE.stat().st_mtime
    except FileNotFoundError:
        _cache, _cache_mtime = {}, -1.0
        return _cache
    if _cache is not None and mtime == _cache_mtime:
        return _cache
    try:
        data = json.loads(_ICONS_FILE.read_text(encoding="utf-8"))
        _cache = data if isinstance(data, dict) else {}
    except Exception:
        _cache = {}
    _cache_mtime = mtime
    return _cache


def get_all() -> dict:
    with _LOCK:
        return dict(_load_unlocked())


def get_icon(*keys) -> str:
    icons = get_all()
    for k in keys:
        if k and icons.get(k):
            return icons[k]
    return ""


def validate_icon(icon: str) -> str:
    icon = (icon or "").strip()
    if not icon:
        return ""
    if icon.startswith("data:"):
        if len(icon) > MAX_DATA_URL_BYTES:
            raise ValueError("Imagem grande demais (máximo de ~100 KB)")
        if not _DATA_URL_RE.match(icon):
            raise ValueError("Formato de imagem não suportado (use PNG, JPG, GIF, WEBP ou SVG)")
        return icon
    if not re.match(r"^https?://", icon, re.I) or len(icon) > 2048 or any(c in icon for c in "\"'<> "):
        raise ValueError("Use um endereço http(s):// válido para o ícone")
    return icon


def set_icon(key: str, icon: str) -> dict:
    key = (key or "").strip()
    if not _KEY_RE.match(key):
        raise ValueError("Nome de app inválido")
    icon = validate_icon(icon)
    with _LOCK:
        icons = dict(_load_unlocked())
        if icon:
            icons[key] = icon
        else:
            icons.pop(key, None)
        _DATA_DIR.mkdir(parents=True, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=str(_DATA_DIR), suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(icons, f, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, _ICONS_FILE)
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise
        global _cache, _cache_mtime
        _cache, _cache_mtime = icons, _ICONS_FILE.stat().st_mtime
    return {"key": key, "icon_url": icon}


def icon_key_for_labels(name: str, labels: dict) -> str:
    """Compose apps share one icon per project; anything else is keyed by container name."""
    return (labels or {}).get("com.docker.compose.project") or name
