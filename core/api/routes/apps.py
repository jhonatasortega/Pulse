import hashlib
import json
from fastapi import APIRouter, HTTPException, BackgroundTasks, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel
import re
from typing import Optional, List
from api.auth import require_admin
from services import app_service, docker_service, stack_service, store_service

router = APIRouter()


class InstallRequest(BaseModel):
    env_overrides: Optional[dict] = {}


class ReconfigureRequest(BaseModel):
    env: dict
    restart_policy: Optional[str] = None
    ports: Optional[List[dict]] = None  # [{host_ip, host_port, container_port, protocol}]; None keeps them


class PortMapping(BaseModel):
    host: str
    container: str
    protocol: str = "tcp"


class VolumeMapping(BaseModel):
    host: str
    container: str
    mode: str = "rw"


class EnvVar(BaseModel):
    key: str
    value: str


class HealthCheck(BaseModel):
    test: List[str] = []
    interval: str = "30s"
    timeout: str = "10s"
    retries: int = 3
    start_period: str = "0s"


class CustomInstallRequest(BaseModel):
    image: str
    tag: str = "latest"
    name: str
    icon_url: str = ""
    network: str = "bridge"
    extra_networks: List[str] = []  # more Docker networks to join (e.g. pulse_default)
    ports: List[PortMapping] = []
    volumes: List[VolumeMapping] = []
    env: List[EnvVar] = []
    restart: str = "unless-stopped"
    webui_scheme: str = "http"
    webui_port: str = ""
    webui_path: str = "/"
    hostname: Optional[str] = None
    healthcheck: Optional[HealthCheck] = None
    app_id: Optional[str] = None


class StackInstallRequest(BaseModel):
    name: str
    compose: str                      # full docker-compose.yml (all services)
    app_id: Optional[str] = None
    icon_url: str = ""
    env: Optional[dict] = {}          # values for the .env; secret-like ${VARS} left empty are generated


class StackEditRequest(BaseModel):
    compose: str
    env: dict = {}


def _is_stack(app: Optional[dict]) -> bool:
    return bool(app) and app.get("kind") == "stack"


def _enrich_app_status(app: dict) -> dict:
    if _is_stack(app):
        return stack_service.enrich_status(app)
    current_status = app.get("status", "")
    cname = app.get("container_name")
    if not cname:
        if current_status not in ("installing", "error"):
            app["status"] = "missing"
        return app
    try:
        c = docker_service.get_container(cname)
        app["status"] = c.status
    except Exception:
        if current_status not in ("installing", "error"):
            app["status"] = "missing"
    return app


@router.get("/templates")
def list_templates(request: Request):
    """
    All apps of all enabled stores. Answers from the store cache (never waits for a download once
    a store was loaded once) and sends an ETag, so an unchanged list comes back as a tiny 304.
    """
    local = app_service.list_templates()
    remote = store_service.fetch_store_apps()
    body = json.dumps(local + remote, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    etag = '"' + hashlib.sha1(body).hexdigest() + '"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


@router.get("/store/refresh")
def refresh_store():
    count = store_service.refresh_store(None)
    return {"refreshed": count}


@router.get("/templates/{app_id}")
def get_template(app_id: str):
    t = app_service.resolve_template(app_id)
    if not t:
        raise HTTPException(404, f"Template '{app_id}' not found")
    return t


@router.get("/installed")
def list_installed():
    installed = app_service.get_installed_apps()
    return [_enrich_app_status(app) for app in installed]


@router.get("/installed/{app_id}")
def get_installed(app_id: str):
    app = app_service.get_installed_app(app_id)
    if not app:
        raise HTTPException(404, f"App '{app_id}' not installed")
    return _enrich_app_status(app)


@router.post("/install/{app_id}")
def install_app(app_id: str, req: InstallRequest, background_tasks: BackgroundTasks):
    try:
        template = app_service.resolve_template(app_id)
        if not template:
            raise HTTPException(404, f"Template '{app_id}' not found")

        existing = app_service.get_installed_app(app_id)
        if existing:
            enriched = _enrich_app_status(dict(existing))
            if enriched.get("status") == "installing":
                raise HTTPException(400, f"App '{app_id}' is currently installing")
            if enriched.get("status") not in ("error", "missing"):
                raise HTTPException(400, f"App '{app_id}' is already installed")

        if template.get("stack"):
            if existing and existing.get("kind") == "stack":
                app_service.delete_app_state(app_id)
            return stack_service.install_template_stack(template, req.env_overrides or {})

        cname = app_service.container_name_for(template)
        state = {
            "id": app_id,
            "name": template["name"],
            "version": template.get("version", "latest"),
            "container_name": cname,
            "status": "installing",
            "icon_url": template.get("icon_url", ""),
            "template": template,
            "env_overrides": req.env_overrides or {},
        }
        app_service.save_app_state(app_id, state)

        def _do_install():
            try:
                app_service.install_app(
                    app_id,
                    req.env_overrides,
                    template_override=template,
                    allow_installing_overwrite=True,
                )
            except Exception as e:
                err_state = dict(state)
                err_state["status"] = "error"
                err_state["error"] = str(e)
                app_service.save_app_state(app_id, err_state)

        background_tasks.add_task(_do_install)
        return state
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.delete("/uninstall/{app_id}")
def uninstall_app(app_id: str, remove_data: bool = False):
    try:
        if _is_stack(app_service.get_installed_app(app_id)):
            return stack_service.uninstall_stack(app_id, remove_data=remove_data)
        return app_service.uninstall_app(app_id, remove_data=remove_data)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/installed/{app_id}/start")
def start_app(app_id: str):
    app = app_service.get_installed_app(app_id)
    if _is_stack(app):
        try:
            return stack_service.stack_action(app_id, "start")
        except ValueError as e:
            raise HTTPException(400, str(e))
        except Exception as e:
            raise HTTPException(500, str(e))
    if not app or not app.get("container_name"):
        raise HTTPException(404, f"App '{app_id}' not installed")
    try:
        return docker_service.start_container(app["container_name"])
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/installed/{app_id}/stop")
def stop_app(app_id: str):
    app = app_service.get_installed_app(app_id)
    if _is_stack(app):
        try:
            return stack_service.stack_action(app_id, "stop")
        except ValueError as e:
            raise HTTPException(400, str(e))
        except Exception as e:
            raise HTTPException(500, str(e))
    if not app or not app.get("container_name"):
        raise HTTPException(404, f"App '{app_id}' not installed")
    try:
        return docker_service.stop_container(app["container_name"])
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/installed/{app_id}/restart")
def restart_app(app_id: str):
    app = app_service.get_installed_app(app_id)
    if _is_stack(app):
        try:
            return stack_service.stack_action(app_id, "restart")
        except ValueError as e:
            raise HTTPException(400, str(e))
        except Exception as e:
            raise HTTPException(500, str(e))
    if not app or not app.get("container_name"):
        raise HTTPException(404, f"App '{app_id}' not installed")
    try:
        return docker_service.restart_container(app["container_name"])
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/installed/{app_id}/update")
def update_app(app_id: str):
    """Pull latest image and recreate container with same config."""
    try:
        if _is_stack(app_service.get_installed_app(app_id)):
            return stack_service.update_stack(app_id)
        return app_service.update_app(app_id)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/custom-install")
def custom_install(req: CustomInstallRequest, background_tasks: BackgroundTasks):
    """Install any Docker image with full configuration (background)."""

    def duration_to_ns(d: str) -> int:
        if not d:
            return 0
        m = re.match(r"(\d+)(ms|s|m|h)", d.lower().strip())
        if not m:
            try:
                return int(d) * 1_000_000_000
            except Exception:
                return 0
        val, unit = int(m.group(1)), m.group(2)
        mult = {"ms": 10**6, "s": 10**9, "m": 60 * 10**9, "h": 3600 * 10**9}
        return val * mult.get(unit, 10**9)

    img_clean = req.image.strip()
    if not img_clean or not req.name.strip():
        raise HTTPException(400, "Image and name are required")

    # Avoid appending :tag if image already has an explicit tag (after last '/')
    last_slash = img_clean.rfind("/")
    has_tag = ":" in img_clean[last_slash + 1 :]
    if has_tag:
        full_image = img_clean
        effective_tag = img_clean.rsplit(":", 1)[1]
    else:
        effective_tag = (req.tag or "latest").strip() or "latest"
        full_image = f"{img_clean}:{effective_tag}"

    slug = re.sub(r"[^a-z0-9]+", "-", req.name.lower()).strip("-") or "app"
    app_id = (req.app_id or "").strip() or f"custom_{slug}"
    container_name = app_service.container_name_for({"name": req.name, "id": app_id})

    existing = app_service.get_installed_app(app_id)
    if existing:
        enriched = _enrich_app_status(dict(existing))
        if enriched.get("status") == "installing":
            raise HTTPException(400, f"App '{app_id}' is currently installing")
        if enriched.get("status") not in ("error", "missing"):
            raise HTTPException(400, f"App '{app_id}' is already installed")

    ports = {}
    for p in req.ports:
        if p.host and p.container:
            proto = (p.protocol or "tcp").lower().strip() or "tcp"
            key = f"{p.container.strip()}/{proto}"
            try:
                ports[key] = int(p.host.strip())
            except ValueError:
                pass

    volumes = {}
    for v in req.volumes:
        if v.host and v.container:
            host_path = app_service.resolve_app_volume_path(v.host, app_id, v.container.strip())
            volumes[host_path] = {"bind": v.container.strip(), "mode": (v.mode or "rw").strip() or "rw"}

    environment = {e.key.strip(): e.value for e in req.env if e.key.strip()}

    webui_port = req.webui_port.strip()
    if not webui_port and ports:
        webui_port = str(next(iter(ports.values())))

    labels = {
        "pulse.managed": "true",
        "pulse.app": app_id,
        "pulse.display_name": req.name.strip(),
        "pulse.icon": req.icon_url or "",
        "pulse.custom": "false" if req.app_id else "true",
        "pulse.webui_scheme": req.webui_scheme if req.webui_scheme in ("http", "https") else "http",
        "pulse.webui_port": webui_port,
        "pulse.webui_path": req.webui_path or "/",
    }

    config = {
        "image": full_image,
        "name": container_name,
        "ports": ports,
        "volumes": volumes,
        "environment": environment,
        "restart": req.restart,
        "labels": labels,
        "hostname": req.hostname or None,
    }

    if req.healthcheck and req.healthcheck.test:
        config["healthcheck"] = {
            "test": req.healthcheck.test,
            "interval": duration_to_ns(req.healthcheck.interval),
            "timeout": duration_to_ns(req.healthcheck.timeout),
            "retries": max(1, int(req.healthcheck.retries or 3)),
            "start_period": duration_to_ns(req.healthcheck.start_period),
        }

    if req.network and req.network != "bridge":
        config["network"] = req.network

    extra_networks = []
    for n in req.extra_networks or []:
        n = (n or "").strip()
        if n and n not in ("host", "none", req.network or "bridge") and n not in extra_networks:
            extra_networks.append(n)
    if extra_networks:
        if req.network in ("host", "none"):
            raise HTTPException(400, "Redes extras não funcionam com rede host/none")
        config["extra_networks"] = extra_networks

    try:
        state = {
            "id": app_id,
            "name": req.name.strip(),
            "version": effective_tag,
            "container_name": container_name,
            "status": "installing",
            "icon_url": req.icon_url,
            "is_custom": not bool(req.app_id),
            "config": config,
            "env_overrides": environment,
            "networks": ([req.network] if req.network not in ("host", "none") else []) + extra_networks,
        }
        if req.app_id:
            tmpl = app_service.resolve_template(req.app_id)
            if tmpl:
                state["template"] = tmpl
        app_service.save_app_state(app_id, state)

        def _do_install():
            try:
                docker_service.pull_image(full_image)
                try:
                    old = docker_service.get_container(container_name)
                    if (old.labels or {}).get("pulse.app") == app_id:
                        old.remove(force=True)
                except Exception:
                    pass
                container = docker_service.run_container(config)
                done_state = dict(state)
                done_state["status"] = container["status"]
                done_state["container_id"] = container["full_id"]
                done_state["container_name"] = container["name"]
                app_service.save_app_state(app_id, done_state)
            except Exception as e:
                err_state = dict(state)
                err_state["status"] = "error"
                err_state["error"] = str(e)
                app_service.save_app_state(app_id, err_state)

        background_tasks.add_task(_do_install)
        return state
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, str(e))


@router.put("/installed/{app_id}/reconfigure")
def reconfigure_app(app_id: str, req: ReconfigureRequest):
    """Update env vars / restart policy and recreate container."""
    try:
        return app_service.reconfigure_app(app_id, req.env, req.restart_policy, req.ports)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/stacks", dependencies=[Depends(require_admin)])
def install_stack(req: StackInstallRequest):
    """Install a whole docker-compose (every service) as one app, with docker compose -p."""
    name = req.name.strip()
    if not name:
        raise HTTPException(400, "Informe o nome do app")
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "stack"
    app_id = (req.app_id or "").strip().lower() or slug
    try:
        return stack_service.install_stack(
            app_id, name=name, compose_text=req.compose, env=req.env or {}, icon_url=req.icon_url,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/installed/{app_id}/stack", dependencies=[Depends(require_admin)])
def get_stack(app_id: str):
    """The stack's saved docker-compose.yml and .env (secrets included; admin screen)."""
    try:
        return stack_service.get_stack_files(app_id)
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.put("/installed/{app_id}/stack", dependencies=[Depends(require_admin)])
def edit_stack(app_id: str, req: StackEditRequest):
    """Save the edited compose/.env and re-apply the whole stack (docker compose up -d)."""
    try:
        return stack_service.save_stack_files(app_id, req.compose, req.env or {})
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))
