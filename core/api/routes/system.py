import json
import platform
import threading
import time
import urllib.request
import docker
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from api.auth import require_admin
from services import docker_service, icon_service, self_update
from version import GITHUB_REPO, REPO_URL, get_version, local_releases, version_key

router = APIRouter()

# Notas de versão vindas das releases do GitHub, com cache em memória.
# Sem internet, o Pulse mostra as notas do CHANGELOG.md que vem na imagem.
_RELEASES_TTL_OK = 3600
_RELEASES_TTL_FAIL = 300
_releases_cache = {"at": 0.0, "ok": False, "data": None, "error": None}
_releases_lock = threading.Lock()


def _fetch_github_releases() -> list[dict]:
    req = urllib.request.Request(
        f"https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=30",
        headers={"Accept": "application/vnd.github+json", "User-Agent": "Pulse"},
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        data = json.load(resp)
    return [
        {
            "tag": r.get("tag_name") or "",
            "name": r.get("name") or r.get("tag_name") or "",
            "date": (r.get("published_at") or "")[:10],
            "notes": (r.get("body") or "").strip(),
            "url": r.get("html_url") or f"{REPO_URL}/releases",
            "prerelease": bool(r.get("prerelease")),
        }
        for r in data
        if not r.get("draft") and r.get("tag_name")
    ]


def _github_releases(refresh: bool):
    with _releases_lock:
        c = _releases_cache
        ttl = _RELEASES_TTL_OK if c["ok"] else _RELEASES_TTL_FAIL
        if refresh or c["at"] == 0 or time.time() - c["at"] > ttl:
            try:
                c.update(data=_fetch_github_releases(), ok=True, error=None)
            except Exception as e:  # sem internet, limite da API, etc.
                c.update(ok=False, error=str(e))
            c["at"] = time.time()
        return (c["data"] if c["ok"] else None), c["error"]


@router.get("/about")
def about(refresh: bool = False):
    version = get_version()
    current_tag = f"v{version}"

    remote, error = _github_releases(refresh)
    by_tag = {r["tag"]: r for r in local_releases()}
    if remote:
        by_tag.update({r["tag"]: r for r in remote})
    releases = sorted(by_tag.values(), key=lambda r: version_key(r["tag"]), reverse=True)

    stable = [r for r in releases if not r["prerelease"]]
    latest = stable[0] if stable else None
    update_available = bool(
        remote and latest and version_key(latest["tag"]) > version_key(current_tag)
    )

    return {
        "version": version,
        "current_tag": current_tag,
        "repo_url": REPO_URL,
        "releases_url": f"{REPO_URL}/releases",
        "source": "github" if remote else "local",
        "error": None if remote else error,
        "latest_tag": latest["tag"] if latest else None,
        "update_available": update_available,
        "releases": releases,
    }


@router.get("/info")
def system_info():
    try:
        client = docker_service.get_client()
        info = client.info()
        return {
            "docker": {
                "version": info.get("ServerVersion"),
                "containers": info.get("Containers"),
                "containers_running": info.get("ContainersRunning"),
                "containers_paused": info.get("ContainersPaused"),
                "containers_stopped": info.get("ContainersStopped"),
                "images": info.get("Images"),
                "os": info.get("OperatingSystem"),
                "architecture": info.get("Architecture"),
                "memory": info.get("MemTotal"),
            },
            "host": {
                "platform": platform.system(),
                "machine": platform.machine(),
                "python": platform.python_version(),
            },
        }
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/networks")
def list_networks():
    try:
        client = docker_service.get_client()
        networks = client.networks.list()
        return [
            {
                "id": n.short_id,
                "name": n.name,
                "driver": n.attrs.get("Driver"),
                "scope": n.attrs.get("Scope"),
            }
            for n in networks
        ]
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/images")
def list_images():
    try:
        client = docker_service.get_client()
        images = client.images.list()
        return [
            {
                "id": img.short_id,
                "tags": img.tags,
                "size": img.attrs.get("Size", 0),
                "created": img.attrs.get("Created", ""),
            }
            for img in images
        ]
    except Exception as e:
        raise HTTPException(500, str(e))


class UpdateRequest(BaseModel):
    version: str  # e.g. "1.3.0" (the release tag without the v)


@router.get("/update")
def update_status():
    """Installed version and progress of an update started from the app."""
    return self_update.get_status()


@router.post("/update", dependencies=[Depends(require_admin)])
def start_update(req: UpdateRequest):
    """Pull ghcr.io/<repo>:<version> and swap the Pulse container (rolls back if it fails)."""
    try:
        return self_update.start_update(req.version)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


class IconRequest(BaseModel):
    icon_url: str = ""  # http(s) URL or data:image/... from an upload; empty removes the custom icon


@router.get("/icons")
def list_icons():
    return icon_service.get_all()


@router.put("/icons/{key}")
def set_icon(key: str, req: IconRequest):
    """Set the icon of any app: key is the compose project name or the container name."""
    try:
        result = icon_service.set_icon(key, req.icon_url)
    except ValueError as e:
        raise HTTPException(400, str(e))
    # Keep a Pulse-installed app's own record in step, so the installing/error tile matches
    try:
        from services import app_service
        for app in app_service.get_installed_apps():
            if key in (app.get("container_name"), app.get("id")):
                if result["icon_url"]:
                    app.setdefault("default_icon_url", app.get("icon_url", ""))
                    app["icon_url"] = result["icon_url"]
                else:
                    app["icon_url"] = app.pop("default_icon_url", app.get("icon_url", ""))
                app_service.save_app_state(app["id"], app)
    except Exception as e:
        print(f"[System] icon sync warning: {e}")
    return result
