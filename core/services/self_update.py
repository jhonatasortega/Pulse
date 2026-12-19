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


def _run_update(version: str, container_name: str) -> None:
    global _running
    image = f"{IMAGE_REPO}:{version}"
    client = docker_service.get_client()
    try:
        try:
            client.images.pull(IMAGE_REPO, tag=version)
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
            labels={"pulse.core": "true", "pulse.updater": "true", "pulse.managed": "false"},
            detach=True,
            auto_remove=True,
        )
        # From here the helper owns the status file; this Pulse is about to be stopped.
    except Exception as e:
        _write_status(state="failed", target=version, message=f"Não consegui iniciar a troca: {e}")
    finally:
        with _lock:
            _running = False
