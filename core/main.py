import asyncio
import logging
import os
import re
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import FileResponse
from starlette.types import Scope
from pydantic import BaseModel


class SPAStaticFiles(StaticFiles):
    """Serve index.html for client-side SPA routes that aren't real static files or API paths."""
    async def get_response(self, path: str, scope: Scope):
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            norm = path.lstrip("/")
            if exc.status_code == 404 and not norm.startswith("api/") and norm != "api" and not norm.startswith("assets/"):
                response = FileResponse(Path(self.directory) / "index.html")
            else:
                raise
        # index.html must be checked again on every load, or a browser can keep the old
        # interface after an update (the assets it points to have new names each build)
        if (response.media_type or "").startswith("text/html"):
            response.headers["Cache-Control"] = "no-cache"
        return response


from api.routes import containers, apps, metrics, logs, system, groups, storage, files, terminal, users, stores, dns
from api.auth import verify_key, auth_enabled, setup_required, save_key
from version import get_version


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Prime non-blocking CPU counter and pre-warm store cache in background
    try:
        import psutil
        psutil.cpu_percent(interval=None)
    except Exception:
        pass
    _ensure_initial_admin()
    loop = asyncio.get_running_loop()
    loop.run_in_executor(None, _prewarm_store)
    loop.run_in_executor(None, _restore_mounts)
    yield


def _ensure_initial_admin():
    """First start with no users: create "admin" with a random password and show it once in the log."""
    try:
        from api.auth import _get_api_key
        from services.user_service import ensure_initial_admin
        password = ensure_initial_admin(api_key_configured=bool(_get_api_key()))
    except Exception as e:
        print(f"[Startup] Could not create the initial admin: {e}", flush=True)
        return
    if password:
        bar = "=" * 60
        print(
            f"\n{bar}\n"
            f"  Pulse: primeiro acesso\n"
            f"  Usuário: admin\n"
            f"  Senha:   {password}\n"
            f"  Esta senha aparece só agora. Entre e troque em Usuários > Trocar senha.\n"
            f"  Perdeu? docker exec -it pulse_backend python /app/reset_admin_password.py\n"
            f"{bar}\n",
            flush=True,
        )


def _restore_mounts():
    """Disks from the host's fstab that stopped working while Pulse was down come back here."""
    try:
        from services.disk_service import restore_mounts
        for r in restore_mounts():
            if r["ok"]:
                print(f"[Storage] Disco montado de novo em {r['mountpoint']} (estava {r['was']})", flush=True)
            else:
                print(f"[Storage] Não consegui montar {r['mountpoint']}: {r['error']}", flush=True)
    except Exception as e:
        print(f"[Storage] Restore mounts failed: {e}", flush=True)


def _prewarm_store():
    try:
        from services.store_service import fetch_store_apps
        fetch_store_apps()
    except Exception as e:
        print(f"[Startup] Store pre-warm failed: {e}")


class _RedactSecretsFilter(logging.Filter):
    """Keep passwords, keys and tickets out of uvicorn's log lines (URLs with a query string)."""
    _SECRET = re.compile(r"([?&](?:pass|password|key|token|ticket|user)=)[^&\s\"']*", re.IGNORECASE)

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and record.args:
            record.args = tuple(self._SECRET.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        if isinstance(record.msg, str):
            record.msg = self._SECRET.sub(r"\1***", record.msg)
        return True


for _name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
    logging.getLogger(_name).addFilter(_RedactSecretsFilter())


app = FastAPI(
    title="Pulse",
    description="Self-hosted container management platform",
    version=get_version(),
    lifespan=lifespan,
    dependencies=[Depends(verify_key)],
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Compress large JSON answers (the store list) — matters on Wi-Fi and phones
app.add_middleware(GZipMiddleware, minimum_size=1024)

# API routes — must be registered BEFORE the static files mount
app.include_router(containers.router, prefix="/api/containers", tags=["containers"])
app.include_router(apps.router, prefix="/api/apps", tags=["apps"])
app.include_router(metrics.router, prefix="/api/metrics", tags=["metrics"])
app.include_router(logs.router, prefix="/api/logs", tags=["logs"])
app.include_router(system.router, prefix="/api/system", tags=["system"])
app.include_router(groups.router, prefix="/api/groups", tags=["groups"])
app.include_router(storage.router, prefix="/api/storage", tags=["storage"])
app.include_router(files.router, prefix="/api/files", tags=["files"])
app.include_router(terminal.router, prefix="/api/terminal", tags=["terminal"])
app.include_router(users.router,  prefix="/api/users",  tags=["users"])
app.include_router(stores.router, prefix="/api/stores", tags=["stores"])
app.include_router(dns.router,   prefix="/api/dns",    tags=["dns"])


@app.get("/api/health")
async def health():
    return {"status": "ok", "version": get_version()}


@app.get("/api/auth/status")
async def auth_status():
    from services.user_service import any_users_exist
    multi = any_users_exist()
    return {
        "auth_enabled":   auth_enabled(),
        "setup_required": setup_required(),
        "multi_user":     multi,
    }


@app.get("/api/auth/verify")
async def auth_verify():
    return {"valid": True}


class SetupRequest(BaseModel):
    key: str


@app.post("/api/auth/setup")
async def auth_setup(req: SetupRequest):
    if not setup_required():
        raise HTTPException(status_code=400, detail="Auth already configured")
    if len(req.key) < 8:
        raise HTTPException(status_code=400, detail="Key must be at least 8 characters")
    save_key(req.key)
    return {"ok": True}


class LoginRequest(BaseModel):
    username: str
    password: str


class SetupUserRequest(BaseModel):
    username: str
    password: str
    display_name: str = ""


@app.post("/api/auth/login")
async def auth_login(req: LoginRequest):
    from services.user_service import verify_password, any_users_exist
    if not any_users_exist():
        raise HTTPException(status_code=400, detail="No users configured")
    user = verify_password(req.username.strip(), req.password)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    return {"username": user["username"], "role": user["role"], "display_name": user.get("display_name", user["username"])}


@app.post("/api/auth/setup-user")
async def auth_setup_user(req: SetupUserRequest):
    """Create the first admin user (only works when no auth/users exist yet)."""
    from services.user_service import create_user
    if not setup_required():
        raise HTTPException(status_code=400, detail="Auth already configured")
    username = req.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="Username is required")
    if len(req.password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
    try:
        user = create_user(username, req.password, "admin", req.display_name.strip() or username)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"username": user["username"], "role": user["role"], "display_name": user["display_name"]}


# Static files mount LAST — catch-all, must come after all API routes
frontend_path = os.getenv("PULSE_FRONTEND_DIST", "/app/frontend/dist")
if not os.path.exists(frontend_path):
    local_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
    if local_dist.exists():
        frontend_path = str(local_dist)

if os.path.exists(frontend_path):
    app.mount("/", SPAStaticFiles(directory=frontend_path, html=True), name="frontend")
