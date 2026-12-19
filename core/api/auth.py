"""
Auth module — supports two modes:

1. API-key mode (legacy): PULSE_API_KEY env var or /app/data/auth.json
2. Multi-user mode: users stored in /app/data/users.json

Credentials can arrive as:
  - HTTP headers:  X-Pulse-Key, X-Pulse-User, X-Pulse-Pass
  - WebSocket:     a "pulse.auth.<base64url json>" entry in Sec-WebSocket-Protocol (browsers
                   can't set other headers on a WebSocket, and a URL ends up in logs)
  - Downloads:     ?ticket=, a single-use ticket that expires in a minute (a plain link
                   can't carry headers either)
Credentials are never read from the URL.

HTTPConnection is the base class for both Request and WebSocket,
so this dependency works for all connection types.
"""
import base64
import json
import os
import secrets
import time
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

WS_PROTOCOL = "pulse"
_WS_AUTH_PREFIX = "pulse.auth."


def _ws_protocols(conn: HTTPConnection) -> list[str]:
    raw = conn.headers.get("sec-websocket-protocol", "")
    return [p.strip() for p in raw.split(",") if p.strip()]


def _ws_creds(conn: HTTPConnection) -> dict:
    for proto in _ws_protocols(conn):
        if proto.startswith(_WS_AUTH_PREFIX):
            token = proto[len(_WS_AUTH_PREFIX):]
            try:
                data = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
                return data if isinstance(data, dict) else {}
            except Exception:
                return {}
    return {}


def ws_subprotocol(websocket) -> str | None:
    """The subprotocol to accept with: browsers drop a WebSocket whose offered protocol isn't echoed."""
    return WS_PROTOCOL if WS_PROTOCOL in _ws_protocols(websocket) else None


# ─── Download tickets ─────────────────────────────────────────────────────────

_TICKET_TTL = 60
_tickets: dict[str, tuple[dict, str, str, float]] = {}
_tickets_lock = threading.Lock()


def issue_ticket(user: dict, route: str, file_path: str) -> str:
    """A one-time token for a plain link (file download) that can't send headers: one route, one file."""
    ticket = secrets.token_urlsafe(32)
    now = time.monotonic()
    with _tickets_lock:
        for t, entry in list(_tickets.items()):
            if entry[3] < now:
                del _tickets[t]
        _tickets[ticket] = (dict(user), route, file_path, now + _TICKET_TTL)
    return ticket


def _consume_ticket(ticket: str, conn: HTTPConnection) -> dict | None:
    with _tickets_lock:
        entry = _tickets.pop(ticket, None)
    if not entry:
        return None
    user, route, file_path, exp = entry
    if exp < time.monotonic() or conn.scope.get("path", "") != route or conn.query_params.get("path") != file_path:
        return None
    return user


def _get_creds(conn: HTTPConnection):
    """Returns (api_key, username, password) from headers or, for WebSockets, the subprotocol."""
    h = conn.headers
    ws = _ws_creds(conn) if conn.scope.get("type") == "websocket" else {}
    api_key  = h.get("x-pulse-key")  or str(ws.get("key", "") or "")
    username = h.get("x-pulse-user") or str(ws.get("user", "") or "")
    password = h.get("x-pulse-pass") or str(ws.get("pass", "") or "")
    return api_key, username, password


def _resolve_user(conn: HTTPConnection) -> dict | None:
    ticket = conn.query_params.get("ticket")
    if ticket:
        user = _consume_ticket(ticket, conn)
        if not user:
            _raise_auth_error(conn, 401, "Link expirado; tente de novo")
        return user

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
    if path == "/api/files/download-ticket" and method == "POST":
        return True  # a viewer may download; the ticket only replaces the password in the link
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
