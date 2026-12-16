"""
Auth module — supports two modes:

1. API-key mode (legacy): PULSE_API_KEY env var or /app/data/auth.json
2. Multi-user mode: users stored in /app/data/users.json

Credentials can arrive as:
  - HTTP headers:  X-Pulse-Key, X-Pulse-User, X-Pulse-Pass
  - Query params:  ?key=, ?user=, ?pass=   (WebSocket / file downloads)

HTTPConnection is the base class for both Request and WebSocket,
so this dependency works for all connection types.
"""
import json
import os
import secrets
import tempfile
import threading
from pathlib import Path
from fastapi import HTTPException, WebSocketException, status
from starlette.requests import HTTPConnection

_DATA_DIR = Path(os.getenv("PULSE_DATA_DIR", "/app/data"))
_AUTH_FILE = _DATA_DIR / "auth.json"
_AUTH_LOCK = threading.Lock()

PUBLIC_PATHS = {
    "/api/health",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/setup",
    "/api/auth/setup-user",
}


def _raise_auth_error(conn: HTTPConnection, status_code: int, detail: str):
    if conn.scope.get("type") == "websocket":
        raise WebSocketException(code=status.WS_1008_POLICY_VIOLATION, reason=detail)
    raise HTTPException(status_code=status_code, detail=detail)


# ─── API-key helpers ─────────────────────────────────────────────────────────

def _load_key_from_file() -> str:
    try:
        if _AUTH_FILE.exists():
            data = json.loads(_AUTH_FILE.read_text(encoding="utf-8"))
            return data.get("key", "")
    except Exception as e:
        print(f"[Auth] Failed reading {_AUTH_FILE}: {e}")
    return ""


def _get_api_key() -> str:
    return os.getenv("PULSE_API_KEY", "") or _load_key_from_file()


def auth_enabled() -> bool:
    from services.user_service import any_users_exist
    return bool(_get_api_key()) or any_users_exist()


def setup_required() -> bool:
    from services.user_service import any_users_exist
    return not bool(_get_api_key()) and not any_users_exist()


def save_key(key: str) -> None:
    with _AUTH_LOCK:
        _DATA_DIR.mkdir(parents=True, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(dir=str(_DATA_DIR), suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"key": key}, f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, _AUTH_FILE)
        except Exception:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
            raise


# ─── Credential extraction ────────────────────────────────────────────────────

def _get_creds(conn: HTTPConnection):
    """Returns (api_key, username, password) from headers or query params."""
    h = conn.headers
    q = conn.query_params
    api_key  = h.get("x-pulse-key")  or q.get("key",  "")
    username = h.get("x-pulse-user") or q.get("user", "")
    password = h.get("x-pulse-pass") or q.get("pass", "")
    return api_key, username, password


def _resolve_user(conn: HTTPConnection) -> dict | None:
    api_key, username, password = _get_creds(conn)

    from services.user_service import any_users_exist
    if any_users_exist():
        if username and password:
            from services.user_service import verify_password
            user = verify_password(username, password)
            if not user:
                _raise_auth_error(conn, 401, "Invalid credentials")
            return user
        return None

    key = _get_api_key()
    if not key:
        return {"username": "admin", "role": "admin"}
    if api_key and secrets.compare_digest(api_key, key):
        return {"username": "admin", "role": "admin"}
    return None


def _is_self_service_user_route(path: str, method: str) -> bool:
    if path == "/api/users/me/preferences" and method in ("GET", "PUT"):
        return True
    if path.startswith("/api/users/") and path.endswith("/change-password") and method == "POST":
        return True
    return False


# ─── FastAPI dependencies ─────────────────────────────────────────────────────

def verify_key(conn: HTTPConnection):
    """Global auth dependency — works for HTTP and WebSocket."""
    path = conn.scope.get("path", "")
    if path in PUBLIC_PATHS:
        return

    if not auth_enabled():
        conn.state.user = {"username": "admin", "role": "admin"}
        return

    user = _resolve_user(conn)
    if user is None:
        _raise_auth_error(conn, 401, "Authentication required")

    is_ws = conn.scope.get("type") == "websocket"
    method = conn.scope.get("method", "GET")

    # Viewers must never access interactive PTY/container shells over WebSocket
    if user["role"] == "viewer":
        if is_ws and path.startswith("/api/terminal/"):
            _raise_auth_error(conn, 403, "Admin access required for terminal")
        if not is_ws and method not in ("GET", "HEAD", "OPTIONS") and not _is_self_service_user_route(path, method):
            _raise_auth_error(conn, 403, "Viewers cannot perform write operations")

    conn.state.user = user


def require_admin(conn: HTTPConnection):
    """Dependency that requires admin role."""
    if not auth_enabled():
        return

    user = getattr(conn.state, "user", None) or _resolve_user(conn)
    if user is None or user.get("role") != "admin":
        _raise_auth_error(conn, 403, "Admin access required")


def no_auth():
    return
