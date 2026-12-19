"""
Compose stacks: apps made of several services, installed with `docker compose -p <project>`.

Pulse keeps each stack's files in /app/data/apps/<id>/:
  docker-compose.yml  the compose file (editable from the app's Configure screen)
  .env                its variables, including the secrets Pulse generated at install
and its state in /app/data/apps/<id>.json (kind "stack"), next to the single-container apps.

Secrets are never part of a template: a template lists their names under stack.secrets and Pulse
generates a random value for each one at install time. Editing the stack keeps them.
"""
import os
import re
import secrets
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Optional

import yaml

from . import app_service, docker_service

_DATA_DIR = app_service.DATA_DIR  # /app/data/apps
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# ${VAR}, ${VAR:?msg}, ${VAR?msg} without a default value
_REQUIRED_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(?::?\?)[^}]*)?\}")
_SECRET_NAME_RE = re.compile(r"(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS)", re.I)
_COMPOSE_TIMEOUT = 30 * 60
_locks: dict = {}
_locks_guard = threading.Lock()


def _lock(app_id: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(app_id, threading.Lock())


def project_name(app_id: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", app_id.lower()).strip("-") or "stack"


def stack_dir(app_id: str) -> Path:
    return Path(_DATA_DIR) / Path(app_id).name


def _host_stack_dir(app_id: str) -> str:
    """Path of the stack folder on the Pi, so relative binds (./data) in the compose file land there."""
    host_base = docker_service.get_host_data_dir(os.path.dirname(_DATA_DIR))
    return os.path.join(host_base, "apps", Path(app_id).name)


def validate_compose(text: str) -> dict:
    try:
        doc = yaml.safe_load(text or "")
    except yaml.YAMLError as e:
        raise ValueError(f"docker-compose inválido: {e}")
    if not isinstance(doc, dict) or not isinstance(doc.get("services"), dict) or not doc["services"]:
        raise ValueError("O docker-compose precisa de uma seção services com pelo menos um serviço")
    return doc


def secret_like_vars(text: str) -> list:
    """Variables the compose file needs (no default) whose names look like secrets."""
    seen = []
    for m in _REQUIRED_VAR_RE.finditer(text or ""):
        name = m.group(1)
        if _SECRET_NAME_RE.search(name) and name not in seen:
            seen.append(name)
    return seen


def generate_secret() -> str:
    return secrets.token_hex(32)


# ─── .env helpers ─────────────────────────────────────────────────────────────

def read_env(app_id: str) -> dict:
    env = {}
    path = stack_dir(app_id) / ".env"
    if not path.exists():
        return env
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v
    return env


def _write_file(path: Path, content: str, private: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    if private:
        os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _write_env(app_id: str, env: dict) -> None:
    lines = ["# Gerado pelo Pulse. Os segredos foram criados na instalação; não versionar este arquivo."]
    for k, v in env.items():
        if not _ENV_KEY_RE.match(k):
            raise ValueError(f"Nome de variável inválido: {k}")
        if "\n" in str(v):
            raise ValueError(f"O valor de {k} não pode ter quebra de linha")
        lines.append(f"{k}={v}")
    _write_file(stack_dir(app_id) / ".env", "\n".join(lines) + "\n", private=True)


# ─── docker compose ───────────────────────────────────────────────────────────

def _compose(app_id: str, *args: str) -> str:
    folder = stack_dir(app_id)
    cmd = [
        shutil.which("docker") or "/usr/bin/docker", "compose",
        "-p", project_name(app_id),
        "-f", str(folder / "docker-compose.yml"),
        "--env-file", str(folder / ".env"),
        "--project-directory", _host_stack_dir(app_id),
        *args,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=_COMPOSE_TIMEOUT)
    out = (proc.stdout or "") + (proc.stderr or "")
    if proc.returncode != 0:
        raise RuntimeError(out.strip()[-3000:] or f"docker compose {' '.join(args)} falhou")
    return out


def _project_status(app_id: str) -> str:
    try:
        containers = [
            c for c in docker_service.list_containers(all=True)
            if (c.get("labels") or {}).get("com.docker.compose.project") == project_name(app_id)
        ]
    except Exception:
        return "unknown"
    # One-shot services (e.g. a certificate generator) exit on purpose: they don't count
    long_running = [c for c in containers if (c.get("state") or {}).get("ExitCode", 0) != 0 or c["status"] != "exited"]
    if not containers:
        return "missing"
    if long_running and all(c["status"] == "running" for c in long_running):
        return "running"
    if any(c["status"] == "running" for c in containers):
        return "partial"
    return "exited"


def enrich_status(state: dict) -> dict:
    if state.get("status") in ("installing", "error", "updating"):
        return state
    state["status"] = _project_status(state["id"])
    return state


# ─── install / edit / update / remove ─────────────────────────────────────────

def _save_state(app_id: str, **fields) -> dict:
    state = app_service.get_installed_app(app_id) or {"id": app_id}
    state.update(fields)
    state["kind"] = "stack"
    state["project"] = project_name(app_id)
    app_service.save_app_state(app_id, state)
    return state


def _run_up(app_id: str, pull: bool = False) -> None:
    with _lock(app_id):
        try:
            if pull:
                _compose(app_id, "pull")
            _compose(app_id, "up", "-d", "--remove-orphans")
            state = _save_state(app_id, status="running")
            state.pop("error", None)
            app_service.save_app_state(app_id, state)
        except Exception as e:
            _save_state(app_id, status="error", error=str(e))


def prepare_stack(app_id: str, name: str, compose_text: str, env: Optional[dict] = None,
                  secret_names: Optional[list] = None, icon_url: str = "", template: Optional[dict] = None,
                  notes: str = "") -> dict:
    """Write the stack files (generating secrets) and save its state as installing."""
    app_id = (app_id or "").strip().lower()
    if not _ID_RE.match(app_id):
        raise ValueError("Identificador inválido (use letras minúsculas, números, - e _)")
    validate_compose(compose_text)
    existing = app_service.get_installed_app(app_id)
    if existing and existing.get("status") not in ("error", "missing"):
        raise ValueError(f"App '{app_id}' já está instalado")

    values = {k: ("" if v is None else str(v)) for k, v in (env or {}).items() if str(k).strip()}
    names = list(secret_names or []) + [n for n in secret_like_vars(compose_text) if n not in (secret_names or [])]
    old_env = read_env(app_id)  # reinstall after a removal that kept the data: reuse its secrets
    generated = []
    for n in names:
        if not values.get(n):
            values[n] = old_env.get(n) or generate_secret()
            generated.append(n)

    _write_file(stack_dir(app_id) / "docker-compose.yml", compose_text)
    _write_env(app_id, values)
    icon = icon_url or (template or {}).get("icon_url", "")
    if icon:
        try:  # Dashboard shows the stack as one tile keyed by its compose project
            from . import icon_service
            if not icon_service.get_icon(project_name(app_id)):
                icon_service.set_icon(project_name(app_id), icon)
        except Exception as e:
            print(f"[Stack] icon warning for {app_id}: {e}")
    return _save_state(
        app_id,
        name=name or app_id,
        version=(template or {}).get("version", "latest"),
        icon_url=icon_url or (template or {}).get("icon_url", ""),
        status="installing",
        secret_names=names,
        generated_secrets=generated,
        notes=notes or (template or {}).get("stack", {}).get("notes", ""),
        **({"template_id": template["id"]} if template and template.get("id") else {}),
    )


def install_stack(app_id: str, **kwargs) -> dict:
    state = prepare_stack(app_id, **kwargs)
    threading.Thread(target=_run_up, args=(state["id"], True), daemon=True, name=f"stack-up-{app_id}").start()
    return state


def install_template_stack(template: dict, env_overrides: Optional[dict] = None) -> dict:
    stack = template.get("stack") or {}
    env = dict(stack.get("env") or {})
    env.update({k: v for k, v in (env_overrides or {}).items() if k not in (stack.get("secrets") or [])})
    return install_stack(
        template["id"],
        name=template.get("name", template["id"]),
        compose_text=stack.get("compose", ""),
        env=env,
        secret_names=stack.get("secrets") or [],
        icon_url=template.get("icon_url", ""),
        template=template,
    )


def get_stack_files(app_id: str) -> dict:
    state = app_service.get_installed_app(app_id)
    if not state or state.get("kind") != "stack":
        raise ValueError(f"'{app_id}' não é um app de vários serviços")
    path = stack_dir(app_id) / "docker-compose.yml"
    return {
        "compose": path.read_text(encoding="utf-8") if path.exists() else "",
        "env": read_env(app_id),
        "secret_names": state.get("secret_names") or [],
        "folder": _host_stack_dir(app_id),
        "notes": state.get("notes", ""),
    }


def save_stack_files(app_id: str, compose_text: str, env: dict) -> dict:
    """Edit from the app screen: save compose + .env and re-apply the whole stack."""
    state = app_service.get_installed_app(app_id)
    if not state or state.get("kind") != "stack":
        raise ValueError(f"'{app_id}' não é um app de vários serviços")
    validate_compose(compose_text)
    old = read_env(app_id)
    values = {k: ("" if v is None else str(v)) for k, v in (env or {}).items() if str(k).strip()}
    # Keep generated secrets unless the user typed a new value; add any new required secret
    for n in (state.get("secret_names") or []) + secret_like_vars(compose_text):
        if not values.get(n):
            values[n] = old.get(n) or generate_secret()
    names = list(dict.fromkeys((state.get("secret_names") or []) + secret_like_vars(compose_text)))
    _write_file(stack_dir(app_id) / "docker-compose.yml", compose_text)
    _write_env(app_id, values)
    state = _save_state(app_id, status="updating", secret_names=names)
    threading.Thread(target=_run_up, args=(app_id, False), daemon=True, name=f"stack-edit-{app_id}").start()
    return state


def update_stack(app_id: str) -> dict:
    state = _save_state(app_id, status="updating")
    threading.Thread(target=_run_up, args=(app_id, True), daemon=True, name=f"stack-pull-{app_id}").start()
    return state


def stack_action(app_id: str, action: str) -> dict:
    if action not in ("start", "stop", "restart"):
        raise ValueError(f"Ação inválida: {action}")
    with _lock(app_id):
        _compose(app_id, action)
    return enrich_status(app_service.get_installed_app(app_id) or {"id": app_id})


def uninstall_stack(app_id: str, remove_data: bool = False) -> dict:
    with _lock(app_id):
        if (stack_dir(app_id) / "docker-compose.yml").exists():
            args = ["down", "--remove-orphans"] + (["-v"] if remove_data else [])
            try:
                _compose(app_id, *args)
            except Exception as e:
                print(f"[Stack] down warning for {app_id}: {e}")
        app_service.delete_app_state(app_id)
        if remove_data:
            shutil.rmtree(stack_dir(app_id), ignore_errors=True)
    return {"uninstalled": app_id}
