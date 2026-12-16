"""
Zip store fetcher — downloads a zip from a URL to a spooled temp file (low RAM footprint for Raspberry Pi)
and parses CasaOS-compatible docker-compose.yml files from each app directory.
"""
import re
import tempfile
import threading
import time
import urllib.request
import zipfile
from typing import Optional
from urllib.parse import urlparse

import yaml

_CACHE: dict = {}         # store_id → { apps, fetched_at }
_LOCKS: dict = {}
_GLOBAL_LOCK = threading.Lock()
CACHE_TTL = 3600          # 1 hour
MAX_ZIP_BYTES = 80 * 1024 * 1024  # 80 MB safety cap


def _store_lock(store_id: str) -> threading.Lock:
    with _GLOBAL_LOCK:
        if store_id not in _LOCKS:
            _LOCKS[store_id] = threading.Lock()
        return _LOCKS[store_id]


def _download_to_temp(url: str):
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return None
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Pulse/1.0"})
        tmp = tempfile.SpooledTemporaryFile(max_size=2 * 1024 * 1024)
        total = 0
        with urllib.request.urlopen(req, timeout=30) as r:
            while True:
                chunk = r.read(64 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_ZIP_BYTES:
                    tmp.close()
                    print(f"[ZipStore] Zip exceeded size limit for {url}")
                    return None
                tmp.write(chunk)
        tmp.seek(0)
        return tmp
    except Exception as e:
        print(f"[ZipStore] fetch error {url}: {e}")
        return None


def _parse_casaos_ext(meta: dict) -> dict:
    result = {}

    title = meta.get("title", {})
    if isinstance(title, dict):
        result["name"] = title.get("en_us") or next(iter(title.values()), "")
    elif isinstance(title, str):
        result["name"] = title

    desc = meta.get("description", {})
    if isinstance(desc, dict):
        result["description"] = desc.get("en_us") or next(iter(desc.values()), "")
    elif isinstance(desc, str):
        result["description"] = desc

    tagline = meta.get("tagline", {})
    if isinstance(tagline, dict):
        result["tagline"] = tagline.get("en_us") or next(iter(tagline.values()), "")
    elif isinstance(tagline, str):
        result["tagline"] = tagline

    result["icon_url"]  = meta.get("icon") or meta.get("thumbnail") or ""
    result["port_map"]  = str(meta.get("port_map") or "").strip()
    result["index"]     = str(meta.get("index") or "/").strip() or "/"
    result["app_url"]   = meta.get("project_url") or meta.get("app_url") or ""
    result["main_svc"]  = meta.get("main") or ""
    return result


def _clean_casaos_vars(val: str, app_slug: str) -> str:
    return (
        val.replace("$AppID", app_slug)
        .replace("${AppID}", app_slug)
        .replace("/DATA/AppData/", "./data/")
        .replace("$PUID", "1000")
        .replace("${PUID}", "1000")
        .replace("$PGID", "1000")
        .replace("${PGID}", "1000")
        .replace("$TZ", "America/Sao_Paulo")
        .replace("${TZ}", "America/Sao_Paulo")
    )


def _parse_compose(compose_text: str, app_dir: str, store_id: str, store_name: str) -> Optional[dict]:
    try:
        doc = yaml.safe_load(compose_text)
    except Exception:
        return None

    if not isinstance(doc, dict):
        return None

    services = doc.get("services", {})
    if not services or not isinstance(services, dict):
        return None

    casaos_meta = doc.get("x-casaos", {}) or {}
    parsed_meta = _parse_casaos_ext(casaos_meta) if isinstance(casaos_meta, dict) else {}

    main_svc_name = parsed_meta.get("main_svc") or next(iter(services))
    svc = services.get(main_svc_name) or next(iter(services.values()))
    if not isinstance(svc, dict):
        return None

    image = str(svc.get("image") or "").strip()
    if not image:
        return None

    raw_name = parsed_meta.get("name") or app_dir.replace("-", " ").replace("_", " ").title()
    slug = re.sub(r"[^a-z0-9]+", "-", app_dir.lower()).strip("-") or "app"
    app_id = f"{store_id}-{slug}"

    ports_raw = svc.get("ports", []) or []
    ports = []
    for p in ports_raw:
        if isinstance(p, dict):
            pub = p.get("published")
            tgt = p.get("target")
            proto = p.get("protocol", "tcp")
            if pub and tgt:
                ports.append(f"{pub}:{tgt}/{proto}" if proto != "tcp" else f"{pub}:{tgt}")
        else:
            ps = _clean_casaos_vars(str(p).strip().strip("\"'"), slug)
            m = re.match(r"^(?:[\d.]+:)?(\d+):(\d+)(?:/(tcp|udp))?$", ps)
            if m:
                proto_sfx = f"/{m.group(3)}" if m.group(3) and m.group(3) != "tcp" else ""
                ports.append(f"{m.group(1)}:{m.group(2)}{proto_sfx}")

    vols_raw = svc.get("volumes", []) or []
    volumes = []
    for v in vols_raw:
        if isinstance(v, str) and ":" in v:
            volumes.append(_clean_casaos_vars(v, slug))
        elif isinstance(v, dict) and v.get("source") and v.get("target"):
            src = _clean_casaos_vars(str(v["source"]), slug)
            ro = ":ro" if v.get("read_only") else ""
            volumes.append(f"{src}:{v['target']}{ro}")

    env_raw = svc.get("environment", []) or []
    env = []
    if isinstance(env_raw, list):
        for e in env_raw:
            if isinstance(e, str) and "=" in e:
                env.append(_clean_casaos_vars(e, slug))
    elif isinstance(env_raw, dict):
        for k, v in env_raw.items():
            val = "" if v is None else _clean_casaos_vars(str(v), slug)
            env.append(f"{k}={val}")

    webui_port = parsed_meta.get("port_map") or ""
    if not webui_port and ports:
        m = re.match(r"(\d+):", ports[0])
        if m:
            webui_port = m.group(1)

    icon_url = parsed_meta.get("icon_url") or ""
    if not icon_url:
        labels = svc.get("labels", {}) or {}
        if isinstance(labels, dict):
            icon_url = labels.get("icon") or labels.get("net.unraid.docker.icon") or ""
        elif isinstance(labels, list):
            for lbl in labels:
                if isinstance(lbl, str) and lbl.startswith("icon="):
                    icon_url = lbl.split("=", 1)[1]
                    break

    description = parsed_meta.get("description") or parsed_meta.get("tagline") or ""
    restart = str(svc.get("restart") or "unless-stopped").strip()

    return {
        "id":          app_id,
        "name":        raw_name,
        "description": description,
        "version":     "latest",
        "category":    store_id,
        "source":      store_id,
        "store_name":  store_name,
        "icon_url":    icon_url,
        "app_url":     parsed_meta.get("app_url") or "",
        "webui_port":  webui_port,
        "webui_path":  parsed_meta.get("index") or "/",
        "docker": {
            "image":   image,
            "ports":   ports,
            "env":     env,
            "volumes": volumes,
            "restart": restart,
        },
    }


def fetch_zip_store(store_id: str, store_name: str, url: str, force: bool = False) -> list:
    """Download and parse a zip-based app store with per-store lock and spooled temp storage."""
    lock = _store_lock(store_id)
    with lock:
        now = time.time()
        cached = _CACHE.get(store_id)
        if not force and cached and (now - cached["fetched_at"]) < CACHE_TTL:
            return cached["apps"]

        print(f"[ZipStore] Fetching {store_name} from {url}")
        tmp = _download_to_temp(url)
        if tmp is None:
            return cached["apps"] if cached else []

        apps = []
        try:
            with zipfile.ZipFile(tmp) as zf:
                compose_files = [n for n in zf.namelist() if n.endswith("docker-compose.yml")]
                for compose_path in compose_files:
                    parts = compose_path.rstrip("/").split("/")
                    if len(parts) < 2:
                        continue
                    app_dir = parts[-2]
                    if app_dir.lower() in ("", "apps", "templates", "docs", ".github", "scripts"):
                        continue
                    try:
                        compose_text = zf.read(compose_path).decode("utf-8", errors="replace")
                    except Exception:
                        continue
                    app = _parse_compose(compose_text, app_dir, store_id, store_name)
                    if app:
                        apps.append(app)
        except Exception as e:
            print(f"[ZipStore] Error parsing {url}: {e}")
            return cached["apps"] if cached else []
        finally:
            try:
                tmp.close()
            except Exception:
                pass

        apps.sort(key=lambda a: (a.get("name") or "").lower())
        _CACHE[store_id] = {"apps": apps, "fetched_at": time.time()}
        print(f"[ZipStore] {store_name}: loaded {len(apps)} apps")
        return apps


def bust(store_id: str):
    _CACHE.pop(store_id, None)


def bust_all():
    _CACHE.clear()
