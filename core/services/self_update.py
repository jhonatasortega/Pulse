"""
Update Pulse itself from the app ("Atualizar" in the Sobre panel).

Each GitHub Release publishes a multi-arch image to ghcr.io (see .github/workflows/release.yml).
Here Pulse pulls that image while it keeps running, then starts a short-lived helper container
("pulse_updater", from the new image, running updater.py) that swaps the Pulse container and
rolls back if the new one does not come up. Pulse cannot replace its own container from inside
it without dying halfway, which is why the swap happens in the helper.
"""
import json
import os
import re
import socket
import threading
import time
from datetime import datetime, timezone

from version import get_version

from . import docker_service

IMAGE_REPO = os.getenv("PULSE_IMAGE_REPO", "ghcr.io/jhonatasortega/pulse").lower()
_DATA_DIR = os.getenv("PULSE_DATA_DIR", "/app/data").rstrip("/")
STATUS_FILE = os.path.join(_DATA_DIR, "update", "status.json")
HELPER_NAME = "pulse_updater"
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
_lock = threading.Lock()
_running = False

_BUSY_STATES = ("pulling", "starting", "swapping", "checking")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def read_status() -> dict:
    try:
        with open(STATUS_FILE, encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_status(**fields) -> None:
    os.makedirs(os.path.dirname(STATUS_FILE), exist_ok=True)
    data = {**fields, "updated_at": _now()}
    tmp = STATUS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, STATUS_FILE)


def _self_container():
    """The container this Pulse runs in."""
    client = docker_service.get_client()
    for cand in (os.getenv("HOSTNAME", ""), socket.gethostname(), "pulse_backend"):
        if not cand:
            continue
        try:
            return client.containers.get(cand)
        except Exception:
            continue
    raise RuntimeError("Não achei o container do Pulse (ele roda fora do Docker?)")


def get_status() -> dict:
    status = read_status()
    current = get_version()
    state = status.get("state")
    # The helper is gone once the swap ends; a "busy" state from a finished swap means it died
    if state in _BUSY_STATES and not _running and status.get("target") == current:
        state = "done"
    return {
        "current_version": current,
        "image_repo": IMAGE_REPO,
        "state": state,
        "target": status.get("target"),
        "message": status.get("message"),
        "logs": status.get("logs"),
        "updated_at": status.get("updated_at"),
        "running": _running,
        # Image download, only while state is "pulling": 0-100, plus the bytes behind it
        "progress": status.get("progress"),
        "downloaded_bytes": status.get("downloaded_bytes"),
        "total_bytes": status.get("total_bytes"),
    }


def start_update(version: str) -> dict:
    global _running
    version = (version or "").strip().lstrip("v")
    if not _VERSION_RE.match(version):
        raise ValueError("Versão inválida (use algo como 1.3.0)")
    if version == get_version():
        raise ValueError(f"O Pulse já está na v{version}")
    with _lock:
        if _running:
            raise ValueError("Já tem uma atualização em andamento")
        _running = True
    container = None
    try:
        container = _self_container()
    except Exception:
        with _lock:
            _running = False
        raise
    _write_status(state="pulling", target=version, message=f"Baixando a imagem {IMAGE_REPO}:{version}")
    threading.Thread(target=_run_update, args=(version, container.name), daemon=True,
                     name="pulse-self-update").start()
    return get_status()


class _PullProgress:
    """
    Follows `docker pull` events layer by layer. For each layer, downloading counts for 80%
    and unpacking for the last 20%, so the bar keeps moving after the bytes arrive. Layers the
    Pi already has ("Already exists") count as done. Newer Docker engines send "Download
    complete" with no byte counts and time-based "Extracting" events, so a layer with no known
    size counts by its stage, and bytes are only shown for what the engine reports.
    """

    DOWNLOAD_SHARE = 0.8

    def __init__(self):
        self.layers = {}  # id -> {"total", "down", "extract", "downloaded", "done"}
        self.started = False  # Docker lists every layer first; only count once data moves
        self.best = 0  # layers found late can lower the math; the bar never goes back

    def feed(self, event: dict) -> None:
        layer_id = event.get("id")
        status = (event.get("status") or "").lower()
        if not layer_id or status.startswith("pulling from"):  # the "<tag>: Pulling from ..." line
            return
        layer = self.layers.setdefault(
            layer_id, {"total": 0, "down": 0, "extract": 0, "downloaded": False, "done": False})
        detail = event.get("progressDetail") or {}
        in_bytes = not detail.get("units")  # "units": "s" means seconds, not bytes
        current, total = (detail.get("current") or 0, detail.get("total") or 0) if in_bytes else (0, 0)
        if status.startswith(("downloading", "download complete", "verifying", "extracting", "pull complete")):
            self.started = True
        if status.startswith("downloading"):
            if total:
                layer["total"] = total
            layer["down"] = current
        elif status.startswith("download complete") or status.startswith("verifying"):
            layer["downloaded"] = True
        elif status.startswith("extracting"):
            layer["downloaded"] = True
            if total:
                layer["total"] = layer["total"] or total
                layer["extract"] = current
        elif status.startswith("pull complete") or status.startswith("already exists"):
            layer["downloaded"] = layer["done"] = True

    @classmethod
    def _layer_fraction(cls, l: dict) -> float:
        if l["done"]:
            return 1.0
        if l["downloaded"]:
            down = 1.0
        else:
            down = min(1.0, l["down"] / l["total"]) if l["total"] else 0.0
        extract = min(1.0, l["extract"] / l["total"]) if l["total"] else 0.0
        return cls.DOWNLOAD_SHARE * down + (1 - cls.DOWNLOAD_SHARE) * extract

    def snapshot(self) -> dict:
        layers = list(self.layers.values())
        total = sum(l["total"] for l in layers)
        down = sum(l["total"] if (l["downloaded"] or l["done"]) else min(l["down"], l["total"]) for l in layers)
        if layers and self.started:
            # A layer whose size Docker never sent weighs as much as an average sized one
            sizes = [l["total"] for l in layers if l["total"]]
            fallback = (sum(sizes) / len(sizes)) if sizes else 1
            weights = [l["total"] or fallback for l in layers]
            frac = sum(w * self._layer_fraction(l) for w, l in zip(weights, layers)) / sum(weights)
            # 100 only once the pull has really ended (written by _pull_with_progress)
            self.best = max(self.best, min(99, int(frac * 100)))
        return {"progress": self.best, "downloaded_bytes": down, "total_bytes": total}


def _pull_with_progress(client, version: str) -> None:
    """Pull IMAGE_REPO:version, writing the download progress into the status file about once a second."""
    tracker = _PullProgress()
    last_write = 0.0
    for event in client.api.pull(IMAGE_REPO, tag=version, stream=True, decode=True):
        if event.get("error"):
            raise RuntimeError(event.get("error"))
        tracker.feed(event)
        now = time.monotonic()
        if now - last_write >= 1.0:
            last_write = now
            _write_status(state="pulling", target=version,
                          message=f"Baixando a imagem {IMAGE_REPO}:{version}", **tracker.snapshot())
    client.images.get(f"{IMAGE_REPO}:{version}")  # raises if the pull did not leave the image behind
    _write_status(state="pulling", target=version, message=f"Imagem {IMAGE_REPO}:{version} baixada",
                  progress=100, **{k: v for k, v in tracker.snapshot().items() if k != "progress"})


def _run_update(version: str, container_name: str) -> None:
    global _running
    image = f"{IMAGE_REPO}:{version}"
    client = docker_service.get_client()
    try:
        try:
            _pull_with_progress(client, version)
        except Exception as e:
            _write_status(
                state="failed", target=version,
                message=(f"Não consegui baixar {image}: {e}. Confira se a release publicou a imagem "
                         "e se o pacote no GitHub está público."),
            )
            return

        try:
            old = client.containers.get(HELPER_NAME)
            old.remove(force=True)
        except Exception:
            pass

        host_data = docker_service.get_host_data_dir(_DATA_DIR)
        _write_status(state="starting", target=version, message="Imagem baixada; trocando o container")
        client.containers.run(
            image,
            name=HELPER_NAME,
            entrypoint=["python", "/app/updater.py"],
            command=["--container", container_name, "--image", image, "--version", version],
            volumes={
                "/var/run/docker.sock": {"bind": "/var/run/docker.sock", "mode": "rw"},
                host_data: {"bind": "/app/data", "mode": "rw"},
            },
            environment={"PULSE_DATA_DIR": "/app/data"},
            labels={"pulse.core": "true", "pulse.updater": "true", "pulse.managed": "false",
                    "pulse.icon": "/logo-update.svg", "pulse.display_name": "Atualizador do Pulse"},
            detach=True,
            auto_remove=True,
        )
        # From here the helper owns the status file; this Pulse is about to be stopped.
    except Exception as e:
        _write_status(state="failed", target=version, message=f"Não consegui iniciar a troca: {e}")
    finally:
        with _lock:
            _running = False
