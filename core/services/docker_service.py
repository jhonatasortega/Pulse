import docker
import os
import posixpath
import re
import socket
import threading
from typing import Optional

_client: docker.DockerClient | None = None
_client_lock = threading.Lock()
_host_data_dir: str | None = None


def get_client() -> docker.DockerClient:
    global _client
    with _client_lock:
        if _client is None:
            _client = docker.DockerClient(base_url=os.getenv("DOCKER_HOST", "unix:///var/run/docker.sock"))
        return _client


def _reset_client() -> docker.DockerClient:
    global _client
    with _client_lock:
        if _client is not None:
            try:
                _client.close()
            except Exception:
                pass
        _client = docker.DockerClient(base_url=os.getenv("DOCKER_HOST", "unix:///var/run/docker.sock"))
        return _client


def get_host_data_dir(container_data_dir: str = "/app/data") -> str:
    """Resolve the host filesystem path corresponding to /app/data inside pulse_backend."""
    global _host_data_dir
    if _host_data_dir:
        return _host_data_dir

    env_override = os.getenv("PULSE_HOST_DATA_DIR")
    if env_override:
        _host_data_dir = env_override.rstrip("/")
        return _host_data_dir

    try:
        client = get_client()
        candidates = [os.getenv("HOSTNAME", ""), socket.gethostname(), "pulse_backend"]
        for cand in candidates:
            if not cand:
                continue
            try:
                c = client.containers.get(cand)
                for m in c.attrs.get("Mounts", []):
                    dest = (m.get("Destination") or "").rstrip("/")
                    src = (m.get("Source") or "").rstrip("/")
                    if dest == container_data_dir.rstrip("/") and src:
                        _host_data_dir = src
                        return _host_data_dir
            except Exception:
                continue
    except Exception:
        pass

    _host_data_dir = container_data_dir.rstrip("/")
    return _host_data_dir


def _is_core_container(c) -> bool:
    labels = c.labels or {}
    return labels.get("pulse.core") == "true" or c.name == "pulse_backend"


def serialize_container(c) -> dict:
    ports = {}
    raw_ports = c.ports or (c.attrs.get("NetworkSettings", {}).get("Ports") or {})
    if raw_ports:
        for container_port, bindings in raw_ports.items():
            if bindings:
                ports[container_port] = [b["HostPort"] for b in bindings if b.get("HostPort")]

    image_name = c.attrs.get("Config", {}).get("Image", "unknown")

    return {
        "id": c.short_id,
        "full_id": c.id,
        "name": c.name,
        "image": image_name,
        "status": c.status,
        "state": c.attrs.get("State", {}),
        "ports": ports,
        "created": c.attrs.get("Created", ""),
        "labels": c.labels or {},
    }


def list_containers(all: bool = True) -> list:
    try:
        client = get_client()
        containers = client.containers.list(all=all)
    except Exception:
        client = _reset_client()
        containers = client.containers.list(all=all)

    result = []
    for c in containers:
        try:
            result.append(serialize_container(c))
        except Exception as e:
            print(f"[DockerService] Skipping container {c.name}: {e}")
    return result


def get_container(name_or_id: str):
    try:
        return get_client().containers.get(name_or_id)
    except docker.errors.NotFound:
        raise
    except Exception:
        return _reset_client().containers.get(name_or_id)


def start_container(name_or_id: str) -> dict:
    c = get_container(name_or_id)
    c.start()
    c.reload()
    return serialize_container(c)


def stop_container(name_or_id: str) -> dict:
    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot stop Pulse core container")
    c.stop()
    c.reload()
    return serialize_container(c)


def restart_container(name_or_id: str) -> dict:
    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot restart Pulse core container from dashboard")
    c.restart()
    c.reload()
    return serialize_container(c)


def remove_container(name_or_id: str, force: bool = False) -> dict:
    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot remove Pulse core container")
    name = c.name
    c.remove(force=force)
    return {"removed": name}


def get_logs(name_or_id: str, tail: int = 100) -> str:
    c = get_container(name_or_id)
    return c.logs(tail=tail, timestamps=True).decode("utf-8", errors="replace")


_VOLUME_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
_MOUNT_MODE_TOKENS = {
    "rw", "ro", "z", "Z", "nocopy",
    "shared", "rshared", "slave", "rslave", "private", "rprivate",
}


def volumes_from_attrs(attrs: dict) -> list:
    """
    List a container's bind mounts and Docker volumes (named or anonymous) as
    [{type, source, target, mode}]. Reads Mounts rather than HostConfig.Binds so that
    volumes created by compose (HostConfig.Mounts) or by an image VOLUME are included.
    """
    host_cfg = attrs.get("HostConfig") or {}
    bind_modes = {}
    for b in host_cfg.get("Binds") or []:
        parts = b.split(":")
        if len(parts) >= 2:
            bind_modes[parts[1]] = parts[2] if len(parts) > 2 and parts[2] else "rw"

    result = []
    for m in attrs.get("Mounts") or []:
        mtype = m.get("Type")
        target = m.get("Destination") or ""
        if mtype == "bind":
            source = m.get("Source") or ""
        elif mtype == "volume":
            source = m.get("Name") or ""
        else:
            continue  # tmpfs is preserved separately via HostConfig.Tmpfs
        if not source or not target:
            continue
        mode = bind_modes.get(target)
        if not mode:
            mode = "rw" if m.get("RW", True) else "ro"
            propagation = m.get("Propagation") or ""
            if mtype == "bind" and propagation and propagation != "rprivate":
                mode += f",{propagation}"
        result.append({"type": mtype, "source": source, "target": target, "mode": mode})
    return result


def normalize_volume_specs(specs: list) -> list:
    """
    Validate [{source, target, mode}] and return docker-py volume strings
    ("source:target:mode"). source is an absolute host path (bind mount) or a Docker
    volume name; target is an absolute path inside the container.
    """
    volumes = []
    targets = set()
    for spec in specs or []:
        source = str(spec.get("source") or "").strip()
        target = str(spec.get("target") or "").strip()
        mode = str(spec.get("mode") or "rw").strip() or "rw"

        if not source or not target:
            raise ValueError("Cada volume precisa de uma origem e de um destino")

        if not target.startswith("/") or ":" in target or "," in target:
            raise ValueError(f"Destino inválido: '{target}' (use um caminho absoluto, ex.: /data)")
        target = posixpath.normpath(target)
        if target == "/":
            raise ValueError("O destino não pode ser a raiz '/' do container")
        if target in targets:
            raise ValueError(f"Destino repetido: '{target}'")

        if source.startswith("/"):
            if ":" in source or "," in source:
                raise ValueError(f"Origem inválida: '{source}'")
            source = posixpath.normpath(source)
        elif not _VOLUME_NAME_RE.match(source):
            raise ValueError(
                f"Origem inválida: '{source}' (use um caminho absoluto do Raspberry ou o nome de um volume Docker)"
            )

        tokens = [t.strip() for t in mode.split(",") if t.strip()]
        if not tokens or any(t not in _MOUNT_MODE_TOKENS for t in tokens) or ("rw" in tokens and "ro" in tokens):
            raise ValueError(f"Modo inválido para '{target}': '{mode}'")

        targets.add(target)
        volumes.append(f"{source}:{target}:{','.join(tokens)}")
    return volumes


def get_container_config(name_or_id: str) -> dict:
    c = get_container(name_or_id)
    attrs = c.attrs

    raw_env = attrs.get("Config", {}).get("Env") or []
    env = {}
    for e in raw_env:
        if "=" in e:
            k, v = e.split("=", 1)
            env[k] = v

    port_bindings = attrs.get("HostConfig", {}).get("PortBindings") or {}
    ports = {}
    for container_port, bindings in port_bindings.items():
        if bindings:
            ports[container_port] = bindings[0].get("HostPort", "")

    restart = attrs.get("HostConfig", {}).get("RestartPolicy", {}) or {}
    restart_name = restart.get("Name") or "no"
    binds = attrs.get("HostConfig", {}).get("Binds") or []

    return {
        "id": c.short_id,
        "name": c.name,
        "image": attrs.get("Config", {}).get("Image", ""),
        "env": env,
        "ports": ports,
        "restart_policy": restart_name,
        "binds": binds,
        "volumes": volumes_from_attrs(attrs),
    }


def recreate_container(
    name_or_id: str,
    new_env: dict,
    new_restart: str = None,
    new_volumes: Optional[list] = None,
) -> dict:
    """
    Safely recreate a container with updated env/restart while preserving network, mounts, cmd, and labels.
    new_volumes ([{source, target, mode}]) replaces the container's volumes; None keeps the current ones.
    """
    volume_specs = normalize_volume_specs(new_volumes) if new_volumes is not None else None

    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot recreate Pulse core container")

    attrs = c.attrs
    cfg = attrs.get("Config", {}) or {}
    host_cfg = attrs.get("HostConfig", {}) or {}

    image = cfg.get("Image", "")
    name = c.name
    was_running = c.status == "running"

    port_bindings = host_cfg.get("PortBindings") or {}
    ports = {}
    for container_port, bindings in port_bindings.items():
        if bindings:
            b = bindings[0]
            host_ip = b.get("HostIp", "")
            host_port = b.get("HostPort", "")
            if host_port:
                try:
                    hp = int(host_port)
                    ports[container_port] = (host_ip, hp) if host_ip and host_ip != "0.0.0.0" else hp
                except ValueError:
                    pass

    if volume_specs is None:
        # Keep every current mount as-is: bind mounts, named volumes and anonymous image volumes
        volume_specs = [f"{v['source']}:{v['target']}:{v['mode']}" for v in volumes_from_attrs(attrs)]

    orig_restart = host_cfg.get("RestartPolicy") or {}
    restart_name = new_restart if new_restart is not None else (orig_restart.get("Name") or "unless-stopped")
    restart_policy = {"Name": restart_name}
    if restart_name == "on-failure":
        restart_policy["MaximumRetryCount"] = orig_restart.get("MaximumRetryCount", 5)

    labels = dict(c.labels or {})

    run_kwargs = {
        "image": image,
        "name": name,
        "detach": True,
        "restart_policy": restart_policy,
        "environment": new_env,
        "labels": labels,
    }
    if ports:
        run_kwargs["ports"] = ports
    if volume_specs:
        run_kwargs["volumes"] = volume_specs
    if host_cfg.get("Tmpfs"):
        run_kwargs["tmpfs"] = host_cfg["Tmpfs"]
    if cfg.get("Hostname"):
        run_kwargs["hostname"] = cfg["Hostname"]
    if cfg.get("Cmd"):
        run_kwargs["command"] = cfg["Cmd"]
    if cfg.get("Entrypoint"):
        run_kwargs["entrypoint"] = cfg["Entrypoint"]
    if cfg.get("WorkingDir"):
        run_kwargs["working_dir"] = cfg["WorkingDir"]
    if cfg.get("User"):
        run_kwargs["user"] = cfg["User"]
    if cfg.get("Healthcheck"):
        run_kwargs["healthcheck"] = cfg["Healthcheck"]
    if host_cfg.get("Privileged"):
        run_kwargs["privileged"] = True
    if host_cfg.get("CapAdd"):
        run_kwargs["cap_add"] = host_cfg["CapAdd"]
    if host_cfg.get("Devices"):
        run_kwargs["devices"] = [
            f"{d['PathOnHost']}:{d['PathInContainer']}:{d.get('CgroupPermissions', 'rwm')}"
            for d in host_cfg["Devices"]
            if d.get("PathOnHost") and d.get("PathInContainer")
        ]

    net_mode = host_cfg.get("NetworkMode")
    if net_mode and net_mode not in ("default", "bridge"):
        run_kwargs["network_mode"] = net_mode

    backup_name = f"{name}__pulse_old"
    if was_running:
        c.stop(timeout=10)
    c.rename(backup_name)

    client = get_client()
    try:
        container = client.containers.run(**run_kwargs)
    except Exception:
        # Rollback original container if creation fails
        try:
            c.rename(name)
            if was_running:
                c.start()
        except Exception as rb_err:
            print(f"[DockerService] Rollback failed for {name}: {rb_err}")
        raise

    try:
        c.remove(force=True)
    except Exception:
        pass

    container.reload()
    serialized = serialize_container(container)

    # Keep Pulse installed app state in sync if managed
    app_id = labels.get("pulse.app")
    if app_id:
        try:
            from . import app_service
            state = app_service.get_installed_app(app_id)
            if state:
                state["container_id"] = serialized["full_id"]
                state["container_name"] = serialized["name"]
                state["status"] = serialized["status"]
                state["env_overrides"] = new_env
                if "config" in state and isinstance(state["config"], dict):
                    state["config"]["environment"] = new_env
                    state["config"]["restart"] = restart_name
                    state["config"]["volumes"] = volume_specs
                app_service.save_app_state(app_id, state)
        except Exception as sync_err:
            print(f"[DockerService] App state sync warning: {sync_err}")

    return serialized


def pull_image(image: str) -> dict:
    client = get_client()
    try:
        img = client.images.pull(image)
        return {"pulled": image, "id": img.short_id}
    except docker.errors.APIError as pull_err:
        # Image built on the Pi itself (docker build) is in no registry: use the local one if present
        try:
            img = client.images.get(image)
        except docker.errors.ImageNotFound:
            raise pull_err
        print(f"[DockerService] Pull failed for {image}, using local image")
        return {"pulled": None, "local": image, "id": img.short_id}


def run_container(config: dict) -> dict:
    client = get_client()

    restart_name = config.get("restart") or "unless-stopped"
    restart_policy = {"Name": restart_name}
    if restart_name == "on-failure":
        restart_policy["MaximumRetryCount"] = 5

    run_kwargs = {
        "image": config["image"],
        "name": config.get("name"),
        "detach": True,
        "restart_policy": restart_policy,
    }

    if config.get("ports") and config.get("network") != "host":
        run_kwargs["ports"] = config["ports"]

    if config.get("volumes"):
        run_kwargs["volumes"] = config["volumes"]

    if config.get("environment"):
        run_kwargs["environment"] = config["environment"]

    if config.get("network"):
        if config["network"] in ("host", "none"):
            run_kwargs["network_mode"] = config["network"]
        elif config["network"] != "bridge":
            run_kwargs["network"] = config["network"]

    if config.get("labels"):
        run_kwargs["labels"] = config["labels"]

    if config.get("hostname") and config.get("network") != "host":
        run_kwargs["hostname"] = config["hostname"]

    if config.get("healthcheck"):
        run_kwargs["healthcheck"] = config["healthcheck"]

    container = client.containers.run(**run_kwargs)
    container.reload()
    return serialize_container(container)
