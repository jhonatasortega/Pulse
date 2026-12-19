"""
Store service — unified multi-store fetcher.
Coordinates the TMC GitHub store and any zip-based stores from the registry.
Caps worker concurrency to protect low-RAM Raspberry Pi devices from OOM.
"""
import json
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Optional

from services import store_cache, store_registry, zip_store_service


def _parse_compose_ports(text: str) -> list[str]:
    ports = []
    for m in re.finditer(r'-\s*["\']?(?:[\d.]+:)?(\d+):(\d+)(?:/(tcp|udp))?["\']?', text):
        sfx = f"/{m.group(3)}" if m.group(3) and m.group(3) != "tcp" else ""
        ports.append(f"{m.group(1)}:{m.group(2)}{sfx}")
    if not ports:
        m = re.search(r"WEBUI_PORT[^:]*:\s*(\d+)", text)
        if m:
            p = m.group(1)
            ports.append(f"{p}:{p}")
    return ports


def _parse_compose_image(text: str) -> Optional[str]:
    m = re.search(r"image:\s*([^\s\n\"']+)", text)
    return m.group(1).strip() if m else None


def _parse_compose_env(text: str) -> list:
    return [e.strip() for e in re.findall(r"-\s*([\w.-]+=[^\n]+)", text) if "=" in e]


TMC_ZIP_URL = "https://github.com/mariosemes/CasaOS-TMCstore/archive/refs/heads/main.zip"


def _parse_tmc_zip(zf) -> list:
    apps = []
    app_dirs = {
        n.rsplit("/", 1)[0]
        for n in zf.namelist()
        if "/Apps/" in n and n.endswith("/app.json")
    }

    for d in app_dirs:
        app_id = d.split("/")[-1]
        try:
            meta = json.loads(zf.read(f"{d}/app.json").decode("utf-8"))
        except Exception:
            continue

        compose_text = ""
        try:
            compose_text = zf.read(f"{d}/docker-compose.yml").decode("utf-8", errors="replace")
        except Exception:
            pass

        image = str(meta.get("image") or "").strip()
        tag = str(meta.get("tag") or "latest").strip() or "latest"
        if image:
            last_slash = image.rfind("/")
            if ":" not in image[last_slash + 1 :]:
                image = f"{image}:{tag}"
        elif compose_text:
            image = _parse_compose_image(compose_text) or ""
        if not image:
            continue

        ports = _parse_compose_ports(compose_text) if compose_text else []
        webui_port = ports[0].split(":")[0] if ports else ""
        icon_url = f"https://cdn.jsdelivr.net/gh/mariosemes/CasaOS-TMCstore@main/Apps/{app_id}/icon.png"
        apps.append({
            "id":          f"store-{app_id}",
            "name":        meta.get("app") or app_id,
            "description": meta.get("description", ""),
            "version":     tag,
            "category":    "tmc",
            "source":      "tmc",
            "store_name":  "TMC Store",
            "icon_url":    icon_url,
            "app_url":     meta.get("app_url", ""),
            "webui_port":  webui_port,
            "docker": {
                "image":   image,
                "ports":   ports,
                "env":     _parse_compose_env(compose_text) if compose_text else [],
                "volumes": [],
                "restart": "unless-stopped",
            },
        })
    return apps


def _fetch_tmc_store(force: bool = False) -> list:
    return store_cache.cached_fetch("tmc", TMC_ZIP_URL, _parse_tmc_zip, force=force, label="TMC Store")


def _fetch_one_store(store: dict, force: bool) -> list:
    sid   = store["id"]
    sname = store["name"]
    stype = store.get("type", "zip")
    url   = store.get("url", "")

    if stype == "github_tmc":
        return _fetch_tmc_store(force)
    if stype == "zip":
        return zip_store_service.fetch_zip_store(sid, sname, url, force)
    return []


def fetch_store_apps(force: bool = False) -> list:
    """Fetch apps from all enabled stores with bounded concurrency (max 2 workers for Pi RAM safety)."""
    stores = store_registry.get_enabled_stores()
    if not stores:
        return []

    all_apps = []
    workers = min(2, len(stores))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futures = {ex.submit(_fetch_one_store, s, force): s["id"] for s in stores}
        for f in as_completed(futures):
            try:
                all_apps.extend(f.result())
            except Exception as e:
                print(f"[StoreService] Error fetching store: {e}")

    seen = set()
    deduped = []
    for app in all_apps:
        if app["id"] not in seen:
            seen.add(app["id"])
            deduped.append(app)

    return deduped


def refresh_store(store_id: Optional[str] = None) -> int:
    """Force-refresh one or all enabled stores while keeping existing cache if network fails."""
    if store_id:
        stores = [s for s in store_registry.list_stores() if s["id"] == store_id]
    else:
        stores = store_registry.get_enabled_stores()

    if not stores:
        return 0

    apps = []
    workers = min(2, len(stores))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futures = {ex.submit(_fetch_one_store, s, True): s["id"] for s in stores}
        for f in as_completed(futures):
            try:
                apps.extend(f.result())
            except Exception:
                pass
    return len(apps)
