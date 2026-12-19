"""
User service — manages multi-user accounts with RBAC.
Users are stored in /app/data/users.json.

Roles:
  admin  — full access (all operations)
  viewer — read-only (GET endpoints + own preferences/password)
"""
import hashlib
import json
import os
import re
import secrets
import tempfile
import threading
from pathlib import Path
from typing import Optional

_DATA_DIR = Path(os.getenv("PULSE_DATA_DIR", "/app/data"))
_USERS_FILE = _DATA_DIR / "users.json"
_USERS_LOCK = threading.Lock()

ROLES = ("admin", "viewer")
_PBKDF2_ITERATIONS = 200_000


def _hash_password_pbkdf2(password: str, salt: str) -> str:
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), _PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${dk.hex()}"


def _verify_hash(password: str, salt: str, stored: str) -> tuple[bool, bool]:
    """Returns (is_valid, needs_upgrade)."""
    if stored.startswith("pbkdf2_sha256$"):
        try:
            _, iters_str, expected_hex = stored.split("$", 2)
            dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iters_str))
            return secrets.compare_digest(dk.hex(), expected_hex), False
        except Exception:
            return False, False
    # Legacy SHA-256 fallback
    legacy = hashlib.sha256(f"{salt}{password}".encode("utf-8")).hexdigest()
    valid = secrets.compare_digest(legacy, stored)
    return valid, valid


def _load_users() -> dict:
    try:
        if _USERS_FILE.exists():
            return json.loads(_USERS_FILE.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"[UserService] Failed reading {_USERS_FILE}: {e}")
    return {}


def _save_users_unlocked(users: dict) -> None:
    _DATA_DIR.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(_DATA_DIR), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(users, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, _USERS_FILE)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def list_users() -> list:
    with _USERS_LOCK:
        users = _load_users()
    return [
        {"username": u, "role": v["role"], "display_name": v.get("display_name", u)}
        for u, v in users.items()
    ]


def get_user(username: str) -> Optional[dict]:
    with _USERS_LOCK:
        return _load_users().get(username)


def create_user(username: str, password: str, role: str = "viewer", display_name: str = "") -> dict:
    username = (username or "").strip()
    if not username or not re.match(r"^[a-zA-Z0-9_.-]{1,64}$", username):
        raise ValueError("Invalid username (use letters, numbers, _, ., -)")
    if len(password or "") < 8:
        raise ValueError("Password must be at least 8 characters")
    if role not in ROLES:
        raise ValueError(f"Invalid role: {role}")

    with _USERS_LOCK:
        users = _load_users()
        if username in users:
            raise ValueError(f"User '{username}' already exists")
        salt = secrets.token_hex(16)
        users[username] = {
            "role":         role,
            "display_name": (display_name or "").strip() or username,
            "salt":         salt,
            "password":     _hash_password_pbkdf2(password, salt),
        }
        _save_users_unlocked(users)
        return {"username": username, "role": role, "display_name": users[username]["display_name"]}


def update_user(username: str, password: Optional[str] = None, role: Optional[str] = None) -> dict:
    with _USERS_LOCK:
        users = _load_users()
        if username not in users:
            raise ValueError(f"User '{username}' not found")
        if role is not None:
            if role not in ROLES:
                raise ValueError(f"Invalid role: {role}")
            if users[username]["role"] == "admin" and role != "admin":
                admin_count = sum(1 for u in users.values() if u.get("role") == "admin")
                if admin_count <= 1:
                    raise ValueError("Cannot demote the last admin user")
            users[username]["role"] = role
        if password is not None:
            if len(password) < 8:
                raise ValueError("Password must be at least 8 characters")
            salt = secrets.token_hex(16)
            users[username]["salt"]     = salt
            users[username]["password"] = _hash_password_pbkdf2(password, salt)
            users[username].pop("must_change_password", None)
        _save_users_unlocked(users)
        return {"username": username, "role": users[username]["role"]}


def delete_user(username: str) -> None:
    with _USERS_LOCK:
        users = _load_users()
        if username not in users:
            raise ValueError(f"User '{username}' not found")
        if users[username].get("role") == "admin":
            admin_count = sum(1 for u in users.values() if u.get("role") == "admin")
            if admin_count <= 1:
                raise ValueError("Cannot delete the last admin user")
        del users[username]
        _save_users_unlocked(users)


def verify_password(username: str, password: str) -> Optional[dict]:
    """Returns user dict if credentials valid, None otherwise."""
    with _USERS_LOCK:
        users = _load_users()
        user = users.get(username)
        if not user:
            return None
        valid, needs_upgrade = _verify_hash(password, user["salt"], user["password"])
        if not valid:
            return None
        if needs_upgrade:
            try:
                user["password"] = _hash_password_pbkdf2(password, user["salt"])
                _save_users_unlocked(users)
            except Exception:
                pass
        return {
            "username": username,
            "role": user["role"],
            "display_name": user.get("display_name", username),
            "must_change_password": bool(user.get("must_change_password")),
        }


def generate_password() -> str:
    """Strong random password, easy to copy from a log (about 96 bits)."""
    return secrets.token_urlsafe(12)


def ensure_initial_admin(api_key_configured: bool = False) -> Optional[str]:
    """
    First start: when there are no users (and no PULSE_API_KEY / auth.json key mode), create the
    "admin" user with a random password, keep only its hash, and return the password so the caller
    can print it once. Returns None when nothing was created.
    """
    if api_key_configured:
        return None
    password = generate_password()
    with _USERS_LOCK:
        users = _load_users()
        if users:
            return None
        salt = secrets.token_hex(16)
        users["admin"] = {
            "role":                 "admin",
            "display_name":         "Admin",
            "salt":                 salt,
            "password":             _hash_password_pbkdf2(password, salt),
            "must_change_password": True,
        }
        _save_users_unlocked(users)
    return password


def reset_password(username: str = "admin") -> str:
    """Give a user a new random password (for a lost admin password). Returns the new password."""
    password = generate_password()
    with _USERS_LOCK:
        users = _load_users()
        if username not in users:
            raise ValueError(f"User '{username}' not found")
        salt = secrets.token_hex(16)
        users[username]["salt"] = salt
        users[username]["password"] = _hash_password_pbkdf2(password, salt)
        users[username]["must_change_password"] = True
        _save_users_unlocked(users)
    return password


def any_users_exist() -> bool:
    with _USERS_LOCK:
        return bool(_load_users())


def get_preferences(username: str) -> dict:
    with _USERS_LOCK:
        user = _load_users().get(username, {})
        return dict(user.get("preferences", {}))


def save_preferences(username: str, prefs: dict) -> dict:
    with _USERS_LOCK:
        users = _load_users()
        if username not in users:
            raise ValueError(f"User '{username}' not found")
        existing = dict(users[username].get("preferences", {}))
        existing.update({k: v for k, v in prefs.items() if v is not None})
        if "display_name" in prefs and prefs["display_name"] is not None:
            dn = str(prefs["display_name"]).strip()
            users[username]["display_name"] = dn or username
        users[username]["preferences"] = existing
        _save_users_unlocked(users)
        return existing
