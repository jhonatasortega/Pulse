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

    labels = dict(c.labels or {})
    try:
        from . import icon_service
        custom_icon = icon_service.get_icon(c.name, labels.get("com.docker.compose.project"))
        if custom_icon:
            labels["pulse.icon"] = custom_icon  # user's choice wins over the template's icon
        elif labels.get("pulse.updater") == "true" or c.name == "pulse_updater":
            labels["pulse.icon"] = "/logo-update.svg"  # Pulse's own update helper: Pulse logo + update badge
    except Exception:
        custom_icon = ""

    return {
        "id": c.short_id,
        "full_id": c.id,
        "name": c.name,
        "image": image_name,
        "status": c.status,
        "state": c.attrs.get("State", {}),
        "ports": ports,
        "created": c.attrs.get("Created", ""),
        "labels": labels,
        "icon_key": (c.labels or {}).get("com.docker.compose.project") or c.name,
        "custom_icon": bool(custom_icon),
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
        "port_list": ports_from_attrs(attrs),
        "network_mode": attrs.get("HostConfig", {}).get("NetworkMode", ""),
        "restart_policy": restart_name,
        "binds": binds,
        "volumes": volumes_from_attrs(attrs),
    }


_DEFAULT_NETWORKS = ("default", "bridge", "host", "none")


def _is_isolated_mode(net_mode: Optional[str]) -> bool:
    """host / none / container:<id> modes cannot join other networks."""
    return bool(net_mode) and (net_mode in ("host", "none") or net_mode.startswith("container:"))


def networks_from_attrs(attrs: dict) -> dict:
    """{network_name: [aliases]} for the networks a container is attached to (aliases exclude its own id)."""
    cid = attrs.get("Id") or ""
    own = {cid, cid[:12]} if cid else set()
    result = {}
    nets = ((attrs.get("NetworkSettings") or {}).get("Networks")) or {}
    for net_name, info in nets.items():
        aliases = [a for a in ((info or {}).get("Aliases") or []) if a and a not in own]
        result[net_name] = aliases
    return result


def _saved_app_networks(app_id: Optional[str]) -> list:
    if not app_id:
        return []
    try:
        from . import app_service
        state = app_service.get_installed_app(app_id) or {}
        return [n for n in (state.get("networks") or []) if isinstance(n, str) and n]
    except Exception:
        return []


def _connect(client, container_id: str, network: str, aliases: Optional[list] = None):
    try:
        client.api.connect_container_to_network(container_id, network, aliases=aliases or None)
    except docker.errors.APIError as e:
        # Already attached is fine
        if "already exists" in str(e).lower():
            return
        raise


def list_networks() -> list:
    """Docker networks that a container can join (skips host/none)."""
    result = []
    for n in get_client().networks.list():
        if n.name in ("host", "none"):
            continue
        result.append({
            "id": n.short_id,
            "name": n.name,
            "driver": n.attrs.get("Driver"),
            "scope": n.attrs.get("Scope"),
        })
    result.sort(key=lambda n: (n["name"] != "bridge", n["name"]))
    return result


def get_container_networks(name_or_id: str) -> dict:
    c = get_container(name_or_id)
    net_mode = (c.attrs.get("HostConfig") or {}).get("NetworkMode") or ""
    nets = networks_from_attrs(c.attrs)
    return {
        "network_mode": net_mode,
        "editable": not _is_isolated_mode(net_mode) and not _is_core_container(c),
        "networks": [{"name": n, "aliases": a} for n, a in nets.items()],
    }


def _remember_app_networks(c):
    """Save the container's current networks in its Pulse app state, so they survive a reinstall/update."""
    app_id = (c.labels or {}).get("pulse.app")
    if not app_id:
        return
    try:
        from . import app_service
        state = app_service.get_installed_app(app_id)
        if not state:
            return
        c.reload()
        state["networks"] = list(networks_from_attrs(c.attrs).keys())
        app_service.save_app_state(app_id, state)
    except Exception as e:
        print(f"[DockerService] Could not save networks for {app_id}: {e}")


def connect_network(name_or_id: str, network: str, aliases: Optional[list] = None) -> dict:
    network = (network or "").strip()
    if not network:
        raise ValueError("Informe a rede")
    if network in ("host", "none"):
        raise ValueError("Use host/none só na instalação: elas não se combinam com outras redes")
    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot change networks of the Pulse core container")
    if _is_isolated_mode((c.attrs.get("HostConfig") or {}).get("NetworkMode")):
        raise ValueError("Este container usa rede host/none e não pode entrar em outras redes")
    client = get_client()
    try:
        client.networks.get(network)
    except docker.errors.NotFound:
        raise ValueError(f"Rede '{network}' não existe")
    _connect(client, c.id, network, [a for a in (aliases or []) if a])
    _remember_app_networks(c)
    return get_container_networks(c.id)


def disconnect_network(name_or_id: str, network: str) -> dict:
    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot change networks of the Pulse core container")
    nets = networks_from_attrs(c.attrs)
    if network not in nets:
        raise ValueError(f"O container não está na rede '{network}'")
    if len(nets) <= 1:
        raise ValueError("O container precisa ficar em pelo menos uma rede")
    get_client().api.disconnect_container_from_network(c.id, network)
    _remember_app_networks(c)
    return get_container_networks(c.id)


def ports_from_attrs(attrs: dict) -> list:
    """Every published port of a container: [{host_ip, host_port, container_port, protocol}]."""
    out = []
    for key, bindings in ((attrs.get("HostConfig") or {}).get("PortBindings") or {}).items():
        cport, _, proto = key.partition("/")
        for b in bindings or []:
            hp = (b or {}).get("HostPort", "")
            if not hp:
                continue
            ip = (b or {}).get("HostIp", "") or ""
            out.append({"host_ip": "" if ip in ("0.0.0.0", "::") else ip, "host_port": hp,
                        "container_port": cport, "protocol": proto or "tcp"})
    return out


def normalize_port_specs(specs: list, strict: bool = True) -> dict:
    """
    [{host_ip, host_port, container_port, protocol}] -> docker-py `ports`. strict refuses anything
    invalid (what the user typed); non-strict skips it (what Docker already has).
    """
    if not strict:
        out = {}
        for spec in specs or []:
            try:
                for k, v in normalize_port_specs([spec]).items():
                    out.setdefault(k, []).append(v)
            except ValueError:
                continue
        return {k: (v[0] if len(v) == 1 else v) for k, v in out.items()}
    import ipaddress
    ports: dict = {}
    seen = set()
    for s in specs or []:
        s = s or {}
        proto = str(s.get("protocol") or "tcp").lower().strip()
        if proto not in ("tcp", "udp", "sctp"):
            raise ValueError(f"Protocolo inválido: {proto}")
        try:
            cport = int(str(s.get("container_port", "")).strip())
            hport = int(str(s.get("host_port", "")).strip())
        except ValueError:
            raise ValueError("As portas precisam ser números (ex.: 8080 e 80)")
        if not (1 <= cport <= 65535 and 1 <= hport <= 65535):
            raise ValueError("As portas vão de 1 a 65535")
        ip = str(s.get("host_ip") or "").strip()
        if ip:
            try:
                ipaddress.ip_address(ip)
            except ValueError:
                raise ValueError(f"IP inválido: {ip}")
        if (ip, hport, proto) in seen:
            raise ValueError(f"A porta {hport}/{proto} do Raspberry aparece duas vezes")
        seen.add((ip, hport, proto))
        binding = (ip, hport) if ip and ip != "0.0.0.0" else hport
        ports.setdefault(f"{cport}/{proto}", []).append(binding)
    return {k: (v[0] if len(v) == 1 else v) for k, v in ports.items()}


def _json_port_bindings(ports: dict) -> dict:
    """docker-py `ports` in a form that survives JSON (tuples become "ip:port" strings)."""
    def one(b):
        return f"{b[0]}:{b[1]}" if isinstance(b, tuple) else b
    return {k: ([one(b) for b in v] if isinstance(v, list) else one(v)) for k, v in ports.items()}


def ports_for_run(ports: dict) -> dict:
    """Inverse of _json_port_bindings, and fixes [ip, port] pairs that JSON made out of tuples."""
    def one(b):
        if isinstance(b, str) and ":" in b:
            ip, _, port = b.rpartition(":")
            return (ip, int(port))
        return b
    out = {}
    for k, v in (ports or {}).items():
        if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str) and not v[0].isdigit() and isinstance(v[1], int):
            out[k] = (v[0], v[1])
        elif isinstance(v, list):
            out[k] = [one(b) for b in v]
        else:
            out[k] = one(v)
    return out


def _first_host_port(binding) -> str:
    b = binding[0] if isinstance(binding, list) else binding
    return str(b[1] if isinstance(b, tuple) else b)


def _follow_webui_port(labels: dict, old_ports: dict, new_ports: dict) -> None:
    """When the port behind the app's "Abrir" link moves, move the link with it."""
    webui = str(labels.get("pulse.webui_port") or "")
    if not webui:
        return
    for key, binding in old_ports.items():
        if _first_host_port(binding) == webui:
            if key in new_ports:
                labels["pulse.webui_port"] = _first_host_port(new_ports[key])
            elif new_ports:
                labels["pulse.webui_port"] = _first_host_port(next(iter(new_ports.values())))
            return


def recreate_container(
    name_or_id: str,
    new_env: dict,
    new_restart: str = None,
    new_volumes: Optional[list] = None,
    new_ports: Optional[list] = None,
) -> dict:
    """
    Safely recreate a container with updated env/restart while preserving network, mounts, cmd, and labels.
    new_volumes ([{source, target, mode}]) replaces the container's volumes; None keeps the current ones.
    new_ports ([{host_ip, host_port, container_port, protocol}]) replaces its published ports; None keeps them.
    """
    volume_specs = normalize_volume_specs(new_volumes) if new_volumes is not None else None
    port_specs = normalize_port_specs(new_ports) if new_ports is not None else None

    c = get_container(name_or_id)
    if _is_core_container(c):
        raise ValueError("Cannot recreate Pulse core container")

    attrs = c.attrs
    cfg = attrs.get("Config", {}) or {}
    host_cfg = attrs.get("HostConfig", {}) or {}

    image = cfg.get("Image", "")
    name = c.name
    was_running = c.status == "running"

    old_ports = normalize_port_specs(ports_from_attrs(attrs), strict=False)  # every binding, not just the first
    ports = port_specs if port_specs is not None else old_ports
    if port_specs and host_cfg.get("NetworkMode") == "host":
        raise ValueError("Este container usa a rede host: ele já usa as portas do próprio Raspberry, não há portas para mapear")

    if volume_specs is None:
        # Keep every current mount as-is: bind mounts, named volumes and anonymous image volumes
        volume_specs = [f"{v['source']}:{v['target']}:{v['mode']}" for v in volumes_from_attrs(attrs)]

    orig_restart = host_cfg.get("RestartPolicy") or {}
    restart_name = new_restart if new_restart is not None else (orig_restart.get("Name") or "unless-stopped")
    restart_policy = {"Name": restart_name}
    if restart_name == "on-failure":
        restart_policy["MaximumRetryCount"] = orig_restart.get("MaximumRetryCount", 5)

    labels = dict(c.labels or {})
    if port_specs is not None:
        _follow_webui_port(labels, old_ports, ports)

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

    client = get_client()
    current_nets = networks_from_attrs(attrs)
    net_mode = host_cfg.get("NetworkMode")
    primary = None
    if net_mode and net_mode in current_nets and net_mode not in _DEFAULT_NETWORKS:
        # Custom primary network: attach at create time, keeping its aliases (e.g. compose service name)
        primary = net_mode
        run_kwargs["network"] = net_mode
        aliases = current_nets[net_mode]
        if aliases:
            run_kwargs["networking_config"] = {net_mode: client.api.create_endpoint_config(aliases=aliases)}
    elif net_mode and net_mode not in ("default", "bridge"):
        run_kwargs["network_mode"] = net_mode
        primary = net_mode

    # Every other network the container was on (e.g. added by hand with `docker network connect`)
    # plus the ones saved for the app, so a recreate never drops them.
    extra_nets = {}
    if not _is_isolated_mode(net_mode):
        for net, aliases in current_nets.items():
            if net != primary and not (primary is None and net == "bridge"):
                extra_nets[net] = aliases
        for net in _saved_app_networks(labels.get("pulse.app")):
            if net != primary and net not in extra_nets and not (primary is None and net == "bridge"):
                extra_nets[net] = []

    backup_name = f"{name}__pulse_old"
    if was_running:
        c.stop(timeout=10)
    c.rename(backup_name)

    container = None
    try:
        run_kwargs.pop("detach", None)
        container = client.containers.create(**run_kwargs)
        for net, aliases in extra_nets.items():
            _connect(client, container.id, net, aliases)
        container.start()
    except Exception:
        if container is not None:
            try:
                container.remove(force=True)
            except Exception:
                pass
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
                state["networks"] = list(networks_from_attrs(container.attrs).keys())
                if port_specs is not None:
                    state["ports_override"] = _json_port_bindings(ports)
                if "config" in state and isinstance(state["config"], dict):
                    state["config"]["environment"] = new_env
                    state["config"]["restart"] = restart_name
                    state["config"]["volumes"] = volume_specs
                    if port_specs is not None:
                        state["config"]["ports"] = _json_port_bindings(ports)
                        state["config"]["webui_port"] = labels.get("pulse.webui_port", state["config"].get("webui_port"))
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
        run_kwargs["ports"] = ports_for_run(config["ports"])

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

    extra_networks = []
    if config.get("network") not in ("host", "none"):  # host/none cannot join other networks
        for n in config.get("extra_networks") or []:
            n = n.strip() if isinstance(n, str) else ""
            if n and n not in ("host", "none", config.get("network") or "bridge") and n not in extra_networks:
                extra_networks.append(n)

    if extra_networks:
        # Create, join every network, then start, so the app never runs without them
        run_kwargs.pop("detach", None)
        container = client.containers.create(**run_kwargs)
        try:
            for net in extra_networks:
                _connect(client, container.id, net)
            container.start()
        except Exception:
            try:
                container.remove(force=True)
            except Exception:
                pass
            raise
    else:
        container = client.containers.run(**run_kwargs)
    container.reload()
    return serialize_container(container)
