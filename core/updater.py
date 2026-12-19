"""
Pulse self-update helper.

Runs in a short-lived container started by Pulse ("pulse_updater"), from the NEW Pulse image,
with the Docker socket and Pulse's data folder mounted. It swaps the Pulse container for one
on the new image and keeps everything else as it was: volumes, ports, networks (with their
aliases), environment, labels, restart policy, privileges.

If the new Pulse does not answer /api/health in time, it removes it and brings the old
container back, so Pulse is never left down. Progress goes to <data>/update/status.json,
which the new (or the restored) Pulse shows in the "Sobre" panel.

Usage: python updater.py --container pulse_backend --image ghcr.io/owner/pulse:1.3.0 --version 1.3.0
"""
import argparse
import json
import os
import sys
import tempfile
import time
from datetime import datetime, timezone

import docker

DATA_DIR = os.getenv("PULSE_DATA_DIR", "/app/data")
STATUS_FILE = os.path.join(DATA_DIR, "update", "status.json")
HEALTH_TIMEOUT = 180  # seconds for the new Pulse to answer /api/health

# Config keys that, when equal to the OLD image's defaults, must come from the NEW image instead
_IMAGE_DEFAULT_KEYS = ("Cmd", "Entrypoint", "WorkingDir", "User", "ExposedPorts", "Volumes",
                       "Healthcheck", "StopSignal", "Shell", "OnBuild", "ArgsEscaped")

_HEALTH_PROBE = (
    "import urllib.request,sys;"
    "r=urllib.request.urlopen('http://127.0.0.1:3000/api/health',timeout=3);"
    "sys.exit(0 if r.status==200 else 1)"
)


def write_status(**fields):
    os.makedirs(os.path.dirname(STATUS_FILE), exist_ok=True)
    try:
        with open(STATUS_FILE, encoding="utf-8") as f:
            status = json.load(f)
    except Exception:
        status = {}
    status.update(fields)
    status["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(STATUS_FILE), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(status, f, indent=2)
    os.replace(tmp, STATUS_FILE)
    print(f"[updater] {status.get('state')}: {status.get('message', '')}", flush=True)


def _image_config(client, ref) -> dict:
    try:
        return client.images.get(ref).attrs.get("Config") or {}
    except Exception:
        return {}


def build_create_config(attrs: dict, new_image: str, old_image_cfg: dict):
    """Container config for the new image, plus the networks to connect after create."""
    cfg = dict(attrs.get("Config") or {})
    cfg["Image"] = new_image

    for key in _IMAGE_DEFAULT_KEYS:
        if key in cfg and cfg[key] == old_image_cfg.get(key):
            cfg.pop(key)

    old_env = set(old_image_cfg.get("Env") or [])
    cfg["Env"] = [e for e in (cfg.get("Env") or []) if e not in old_env]

    old_labels = old_image_cfg.get("Labels") or {}
    cfg["Labels"] = {k: v for k, v in (cfg.get("Labels") or {}).items() if old_labels.get(k) != v}

    cid = attrs.get("Id") or ""
    if cfg.get("Hostname") in (cid[:12], cid):
        cfg.pop("Hostname")  # Docker's generated hostname: let it make a new one

    cfg["HostConfig"] = attrs.get("HostConfig") or {}

    own = {cid, cid[:12]}
    networks = (attrs.get("NetworkSettings") or {}).get("Networks") or {}
    endpoints = {}
    for net, info in networks.items():
        info = info or {}
        ep = {"Aliases": [a for a in (info.get("Aliases") or []) if a and a not in own]}
        if info.get("IPAMConfig"):
            ep["IPAMConfig"] = info["IPAMConfig"]
        if info.get("DriverOpts"):
            ep["DriverOpts"] = info["DriverOpts"]
        endpoints[net] = ep

    net_mode = cfg["HostConfig"].get("NetworkMode") or ""
    primary = net_mode if net_mode in endpoints else None
    if primary is None and "bridge" in endpoints and net_mode in ("default", "bridge", ""):
        primary = "bridge"
    if primary:
        cfg["NetworkingConfig"] = {"EndpointsConfig": {primary: endpoints[primary]}}
    extra = {n: ep for n, ep in endpoints.items() if n != primary}
    if net_mode in ("host", "none") or net_mode.startswith("container:"):
        cfg.pop("NetworkingConfig", None)
        extra = {}
    return cfg, extra


def wait_healthy(container, timeout: int) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        container.reload()
        if container.status in ("exited", "dead"):
            return False
        try:
            code, _ = container.exec_run(["python", "-c", _HEALTH_PROBE])
            if code == 0:
                return True
        except Exception:
            pass
        time.sleep(3)
    return False


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--container", required=True)
    p.add_argument("--image", required=True)
    p.add_argument("--version", required=True)
    args = p.parse_args()

    client = docker.from_env()
    api = client.api
    name = args.container
    backup = f"{name}__pulse_old"

    try:
        old = client.containers.get(name)
    except Exception as e:
        write_status(state="failed", message=f"Container {name} não encontrado: {e}")
        return 1

    attrs = old.attrs
    old_image = attrs.get("Config", {}).get("Image", "")
    cfg, extra_networks = build_create_config(attrs, args.image, _image_config(client, attrs.get("Image")))
    was_running = old.status == "running"

    write_status(state="swapping", message="Trocando o container do Pulse", previous_image=old_image)
    time.sleep(2)  # let the old Pulse answer the request that started us

    new_id = None
    try:
        old.stop(timeout=20)
        old.rename(backup)
        new_id = api.create_container_from_config(cfg, name=name)["Id"]
        for net, ep in extra_networks.items():
            api.connect_container_to_network(
                new_id, net,
                aliases=ep.get("Aliases") or None,
                ipv4_address=(ep.get("IPAMConfig") or {}).get("IPv4Address") or None,
            )
        api.start(new_id)
        new = client.containers.get(new_id)
        write_status(state="checking", message="Esperando o Pulse novo responder")
        if not wait_healthy(new, HEALTH_TIMEOUT):
            raise RuntimeError("o Pulse novo não respondeu em /api/health a tempo")
    except Exception as e:
        logs = ""
        if new_id:
            try:
                logs = client.containers.get(new_id).logs(tail=40).decode("utf-8", "replace")
                client.containers.get(new_id).remove(force=True)
            except Exception:
                pass
        try:
            old.reload()
            if old.name != name:
                old.rename(name)
            if was_running:
                old.start()
            restored = "a versão anterior voltou a rodar"
        except Exception as rb:
            restored = f"e não consegui religar a versão anterior ({rb}); rode `docker start {backup}` e `docker rename {backup} {name}` no Pi"
        write_status(state="failed", message=f"Atualização desfeita: {e}; {restored}.", logs=logs[-4000:])
        return 1

    try:
        old.remove(force=True)
    except Exception as e:
        print(f"[updater] could not remove the old container: {e}", flush=True)
    write_status(state="done", message=f"Pulse atualizado para v{args.version}", version=args.version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
