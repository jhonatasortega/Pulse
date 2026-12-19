import os
import re
import json
import shutil
import tempfile
import threading
import yaml
from pathlib import Path
from typing import Optional
from . import docker_service

_BASE_DATA_DIR = os.getenv("PULSE_DATA_DIR", "/app/data").rstrip("/")
TEMPLATES_DIR = os.getenv("PULSE_TEMPLATES_DIR", "/app/apps/templates")
if not os.path.exists(TEMPLATES_DIR):
    _local_tmpl = Path(__file__).resolve().parent.parent.parent / "apps" / "templates"
    if _local_tmpl.exists():
        TEMPLATES_DIR = str(_local_tmpl)

DATA_DIR = f"{_BASE_DATA_DIR}/apps"
_STATE_LOCK = threading.Lock()

_FILE_LIKE_EXTS = {
    ".db", ".sqlite", ".sqlite3", ".yml", ".yaml", ".json", ".conf",
    ".cfg", ".ini", ".toml", ".env", ".txt", ".pem", ".crt", ".key", ".sock",
}


def resolve_app_volume_path(raw_host_path: str, app_folder: str, bind_path: str = "") -> str:
    """
    Prepare local storage inside /app/data/apps/<app_folder>/... when path is relative (./...),
    avoid turning single-file or socket mounts into directories, and return the real HOST path
    for the Docker daemon.
    """
    raw = (raw_host_path or "").strip()
    host_base = docker_service.get_host_data_dir(_BASE_DATA_DIR)

    if raw == ".":
        rel = ""
    elif raw.startswith("./"):
        rel = raw[2:].lstrip("/")
    else:
        rel = None

    if rel is not None:
        local_path = os.path.normpath(os.path.join(DATA_DIR, app_folder, rel))
        host_path = os.path.normpath(os.path.join(host_base, "apps", app_folder, rel))
    elif raw.startswith(DATA_DIR + "/") or raw == DATA_DIR:
        suffix = raw[len(DATA_DIR):].lstrip("/")
        local_path = os.path.normpath(os.path.join(DATA_DIR, suffix))
        host_path = os.path.normpath(os.path.join(host_base, "apps", suffix))
    else:
        local_path = raw
        host_path = raw

    # Never call makedirs on existing files/sockets (e.g. /var/run/docker.sock) or /host,/dev,/proc,/sys
    if local_path.startswith(("/var/run/", "/run/", "/dev/", "/proc/", "/sys/")):
        return host_path

    if not os.path.exists(local_path):
        ext = Path(local_path).suffix.lower() or Path(bind_path).suffix.lower()
        if ext in _FILE_LIKE_EXTS:
            parent = os.path.dirname(local_path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            try:
                Path(local_path).touch(exist_ok=True)
            except OSError:
                pass
        else:
            try:
                os.makedirs(local_path, exist_ok=True)
            except OSError:
                pass

    return host_path


def list_templates() -> list:
    templates = []
    path = Path(TEMPLATES_DIR)
    if not path.exists():
        return templates
    for f in sorted(path.glob("*.yml")):
        try:
            with open(f, encoding="utf-8") as fp:
                t = yaml.safe_load(fp)
                if isinstance(t, dict):
                    t["_file"] = f.stem
                    templates.append(t)
        except Exception as e:
            print(f"[AppService] Failed to load template {f}: {e}")
    return templates


def get_template(app_id: str) -> Optional[dict]:
    safe_id = Path(app_id).name
    path = Path(TEMPLATES_DIR) / f"{safe_id}.yml"
    if not path.exists():
        return None
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def get_installed_apps() -> list:
    path = Path(DATA_DIR)
    path.mkdir(parents=True, exist_ok=True)
    apps = []
    with _STATE_LOCK:
        for f in sorted(path.glob("*.json")):
            try:
                with open(f, encoding="utf-8") as fp:
                    apps.append(json.load(fp))
            except Exception:
                pass
    return apps


def get_installed_app(app_id: str) -> Optional[dict]:
    safe_id = Path(app_id).name
    path = Path(DATA_DIR) / f"{safe_id}.json"
    with _STATE_LOCK:
        if not path.exists():
            return None
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return None


def save_app_state(app_id: str, data: dict):
    safe_id = Path(app_id).name
    path = Path(DATA_DIR)
    with _STATE_LOCK:
        path.mkdir(parents=True, exist_ok=True)
        target = path / f"{safe_id}.json"
        fd, tmp_path = tempfile.mkstemp(dir=str(path), suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, target)
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise


def delete_app_state(app_id: str):
    safe_id = Path(app_id).name
    path = Path(DATA_DIR) / f"{safe_id}.json"
    with _STATE_LOCK:
        if path.exists():
            path.unlink()


def container_name_for(template_or_name: dict | str) -> str:
    """Derive a clean Docker-safe container name from display name or string."""
    if isinstance(template_or_name, dict):
        display = template_or_name.get("name") or template_or_name.get("id", "app")
        slug = re.sub(r"[^a-z0-9]+", "-", str(display).lower()).strip("-") or "app"
        return f"pulse_{slug}"
    slug = re.sub(r"[^a-zA-Z0-9_.-]+", "-", str(template_or_name)).strip("-.")
    return slug or "pulse_custom_app"


def _parse_port_spec(spec) -> Optional[tuple[str, int | tuple[str, int]]]:
    """Parse '8080:80', '8080:80/udp', or '127.0.0.1:8080:80' into docker-py ports entry."""
    s = str(spec).strip().strip("\"'")
    if not s or ":" not in s:
        return None
    proto = "tcp"
    if "/" in s:
        s, proto = s.rsplit("/", 1)
        proto = proto.lower().strip() or "tcp"
    parts = s.split(":")
    try:
        if len(parts) == 2:
            host_port, container_port = int(parts[0]), parts[1].strip()
            return f"{container_port}/{proto}", host_port
        if len(parts) == 3:
            host_ip, host_port, container_port = parts[0].strip(), int(parts[1]), parts[2].strip()
            binding = (host_ip, host_port) if host_ip and host_ip != "0.0.0.0" else host_port
            return f"{container_port}/{proto}", binding
    except ValueError:
        return None
    return None


def _extract_webui(template: dict, ports: dict) -> tuple[str, str]:
    webui_port = str(template.get("webui_port") or "").strip()
    webui_path = str(template.get("webui_path") or "").strip()
    links = template.get("links") or []
    if not webui_port and links and isinstance(links[0], dict):
        webui_port = str(links[0].get("port") or "").strip()
        if not webui_path:
            webui_path = str(links[0].get("path") or "/").strip()
    if not webui_port and ports:
        first_binding = next(iter(ports.values()))
        webui_port = str(first_binding[1] if isinstance(first_binding, tuple) else first_binding)
    return webui_port, (webui_path or "/")


def _build_run_config(template: dict, overrides: dict = None, restart_override: str = None) -> dict:
    overrides = overrides or {}
    docker_cfg = template.get("docker", {})

    ports = {}
    for p in docker_cfg.get("ports", []) or []:
        parsed = _parse_port_spec(p)
        if parsed:
            ports[parsed[0]] = parsed[1]

    volumes = {}
    app_id = template["id"]
    for v in docker_cfg.get("volumes", []) or []:
        if not isinstance(v, str) or ":" not in v:
            continue
        parts = v.split(":")
        if len(parts) < 2:
            continue
        raw_host, bind_path = parts[0].strip(), parts[1].strip()
        mode = parts[2].strip() if len(parts) > 2 and parts[2].strip() else "rw"
        if not raw_host or not bind_path:
            continue
        host_path = resolve_app_volume_path(raw_host, app_id, bind_path)
        volumes[host_path] = {"bind": bind_path, "mode": mode}

    environment = {}
    for e in docker_cfg.get("env", []) or []:
        if isinstance(e, str) and "=" in e:
            k, v = e.split("=", 1)
            environment[k] = v
    # Merge all user overrides (including newly added keys)
    for k, v in overrides.items():
        if str(k).strip():
            environment[str(k).strip()] = "" if v is None else str(v)

    icon_url = template.get("icon_url", "")
    webui_port, webui_path = _extract_webui(template, ports)

    return {
        "image": docker_cfg.get("image"),
        "name": container_name_for(template),
        "ports": ports,
        "volumes": volumes,
        "environment": environment,
        "network": docker_cfg.get("network"),
        "restart": restart_override or docker_cfg.get("restart", "unless-stopped"),
        "labels": {
            "pulse.managed": "true",
            "pulse.app": app_id,
            "pulse.icon": icon_url or "",
            "pulse.display_name": template.get("name", ""),
            "pulse.webui_port": webui_port,
            "pulse.webui_path": webui_path,
        },
    }


def resolve_template(app_id: str) -> Optional[dict]:
    template = get_template(app_id)
    if not template:
        from . import store_service
        store_apps = {a["id"]: a for a in store_service.fetch_store_apps()}
        template = store_apps.get(app_id)
    return template


def install_app(
    app_id: str,
    env_overrides: dict = None,
    template_override: dict = None,
    allow_installing_overwrite: bool = False,
) -> dict:
    template = template_override or resolve_template(app_id)
    if not template:
        raise ValueError(f"Template '{app_id}' not found")

    existing = get_installed_app(app_id)
    if existing:
        if not (allow_installing_overwrite and existing.get("status") in ("installing", "error")):
            if existing.get("status") != "error":
                raise ValueError(f"App '{app_id}' is already installed")

    docker_cfg = template.get("docker", {})
    image = (docker_cfg.get("image") or "").strip()
    if not image:
        raise ValueError(f"App '{app_id}' has no Docker image configured")

    docker_service.pull_image(image)

    run_config = _build_run_config(template, env_overrides)
    # Remove any leftover dead container with the same target name from a previous failed attempt
    try:
        old = docker_service.get_container(run_config["name"])
        if (old.labels or {}).get("pulse.app") == app_id:
            old.remove(force=True)
    except Exception:
        pass

    container = docker_service.run_container(run_config)

    state = {
        "id": app_id,
        "name": template["name"],
        "version": template.get("version", "latest"),
        "icon_url": template.get("icon_url", ""),
        "container_id": container["full_id"],
        "container_name": container["name"],
        "status": container["status"],
        "template": template,
        "env_overrides": env_overrides or {},
    }
    save_app_state(app_id, state)
    return state


def update_app(app_id: str) -> dict:
    """Pull latest image and recreate the container with the same config (supports store & custom apps)."""
    state = get_installed_app(app_id)
    if not state:
        raise ValueError(f"App '{app_id}' is not installed")

    is_custom = state.get("is_custom") or ("config" in state and "template" not in state)
    if is_custom:
        run_config = dict(state["config"])
        image = run_config["image"]
    else:
        template = state["template"]
        image = template.get("docker", {}).get("image")
        run_config = _build_run_config(template, state.get("env_overrides", {}), state.get("restart_policy"))
        if state.get("ports_override"):
            run_config["ports"] = state["ports_override"]  # ports the user changed after installing

    if not image:
        raise ValueError(f"No image found for app '{app_id}'")

    docker_service.pull_image(image)

    cname = state.get("container_name") or run_config.get("name") or f"pulse_{app_id}"
    try:
        # Prefer non-destructive recreate if container exists
        existing_cfg = docker_service.get_container_config(cname)
        env_to_use = run_config.get("environment") or existing_cfg.get("env") or {}
        restart_to_use = run_config.get("restart") or existing_cfg.get("restart_policy")
        container = docker_service.recreate_container(cname, env_to_use, restart_to_use)
    except Exception:
        try:
            docker_service.remove_container(cname, force=True)
        except Exception:
            pass
        run_config["extra_networks"] = state.get("networks") or run_config.get("extra_networks") or []
        container = docker_service.run_container(run_config)

    state = get_installed_app(app_id) or state  # recreate_container may have synced it
    state["container_id"] = container["full_id"]
    state["container_name"] = container["name"]
    state["status"] = container["status"]
    state.pop("error", None)
    save_app_state(app_id, state)
    return state


def _recreate_from_state(state: dict, is_custom: bool, new_env: dict, restart_policy: Optional[str],
                         new_ports: Optional[list]) -> dict:
    """The app's container is gone: run it again from what Pulse saved for it."""
    if is_custom:
        run_config = dict(state["config"])
        run_config["environment"] = new_env
        if restart_policy:
            run_config["restart"] = restart_policy
    else:
        run_config = _build_run_config(state["template"], new_env, restart_policy)
        if state.get("ports_override"):
            run_config["ports"] = state["ports_override"]
    if new_ports is not None:
        run_config["ports"] = docker_service.normalize_port_specs(new_ports)
    run_config["extra_networks"] = state.get("networks") or run_config.get("extra_networks") or []
    return docker_service.run_container(run_config)


def reconfigure_app(app_id: str, new_env: dict, restart_policy: Optional[str] = None,
                    new_ports: Optional[list] = None) -> dict:
    """Update env vars / restart policy (and, when given, the published ports) and recreate the container."""
    state = get_installed_app(app_id)
    if not state:
        raise ValueError(f"App '{app_id}' is not installed")

    cname = state.get("container_name")
    is_custom = state.get("is_custom") or ("config" in state and "template" not in state)

    try:
        if cname:
            container = docker_service.recreate_container(cname, new_env, restart_policy, None, new_ports)
        else:
            raise ValueError("Container missing, recreating from template")
    except ValueError:
        if new_ports is not None and cname:
            raise  # the ports typed are wrong: say so instead of recreating from the template
        container = _recreate_from_state(state, is_custom, new_env, restart_policy, new_ports)
    except Exception:
        container = _recreate_from_state(state, is_custom, new_env, restart_policy, new_ports)
    state = get_installed_app(app_id) or state  # recreate_container may have synced it

    state["container_id"] = container["full_id"]
    state["container_name"] = container["name"]
    state["status"] = container["status"]
    state["env_overrides"] = new_env
    if restart_policy:
        state["restart_policy"] = restart_policy
    if new_ports is not None:
        saved_ports = docker_service._json_port_bindings(docker_service.normalize_port_specs(new_ports))
        state["ports_override"] = saved_ports
    if is_custom and isinstance(state.get("config"), dict):
        state["config"]["environment"] = new_env
        if restart_policy:
            state["config"]["restart"] = restart_policy
        if new_ports is not None:
            state["config"]["ports"] = saved_ports
    state.pop("error", None)
    save_app_state(app_id, state)
    return state


def uninstall_app(app_id: str, remove_data: bool = False) -> dict:
    state = get_installed_app(app_id)
    if not state:
        raise ValueError(f"App '{app_id}' is not installed")

    cname = state.get("container_name")
    if cname:
        try:
            docker_service.remove_container(cname, force=True)
        except Exception as e:
            print(f"[AppService] Container removal warning: {e}")

    delete_app_state(app_id)

    if remove_data:
        safe_id = Path(app_id).name
        data_path = Path(DATA_DIR) / safe_id
        if data_path.exists():
            shutil.rmtree(data_path, ignore_errors=True)

    return {"uninstalled": app_id}
