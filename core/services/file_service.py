import os
import shutil
from pathlib import Path

ALLOWED_BASES = [
    "/host",
    "/mnt",
    "/media",
    "/app/data",
    "/home",
    "/var/lib/docker/volumes",
    "/tmp",
]

_RESOLVED_BASES = [Path(b).resolve() for b in ALLOWED_BASES]


def _is_allowed_resolved(resolved: Path) -> bool:
    for base in _RESOLVED_BASES:
        try:
            resolved.relative_to(base)
            return True
        except ValueError:
            continue
    return False


def _is_root_base(p: Path) -> bool:
    norm = Path(os.path.normpath(str(p)))
    resolved = norm.resolve()
    return any(norm == Path(b) or resolved == rb for b, rb in zip(ALLOWED_BASES, _RESOLVED_BASES))


def _safe_path(path: str, follow_final_symlink: bool = True) -> Path:
    if not path:
        raise PermissionError("Path cannot be empty")
    norm = Path(os.path.normpath(path))
    if not follow_final_symlink and norm.is_symlink():
        parent_resolved = norm.parent.resolve()
        if _is_allowed_resolved(parent_resolved):
            return parent_resolved / norm.name
        raise PermissionError(f"Access denied: '{path}' is outside allowed directories")

    resolved = norm.resolve()
    if _is_allowed_resolved(resolved):
        return resolved
    raise PermissionError(f"Access denied: '{path}' is outside allowed directories")


def list_roots() -> list:
    """List available root directories the user can browse."""
    roots = []
    for base in ALLOWED_BASES:
        p = Path(base)
        if p.exists():
            roots.append({
                "name": base,
                "path": base,
                "type": "dir",
            })
    return roots


def list_dir(path: str) -> dict:
    p = _safe_path(path)
    if not p.exists():
        raise FileNotFoundError(f"'{path}' does not exist")
    if not p.is_dir():
        raise NotADirectoryError(f"'{path}' is not a directory")

    entries = []
    try:
        for item in sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
            try:
                stat = item.lstat() if item.is_symlink() else item.stat()
                is_dir = item.is_dir()
                entries.append({
                    "name": item.name,
                    "path": str(item),
                    "type": "dir" if is_dir else "file",
                    "size": None if is_dir else stat.st_size,
                    "modified": stat.st_mtime,
                })
            except (PermissionError, OSError):
                pass
    except PermissionError:
        pass

    parts = []
    current = p
    while True:
        parts.insert(0, {"name": current.name or str(current), "path": str(current)})
        parent = current.parent
        if str(current) == str(parent):
            break
        is_root = any(str(current) == base for base in ALLOWED_BASES)
        current = parent
        if is_root:
            break

    return {
        "path": str(p),
        "parent": str(p.parent) if not any(str(p) == b for b in ALLOWED_BASES) else None,
        "breadcrumb": parts,
        "entries": entries,
    }


def create_dir(path: str) -> dict:
    p = _safe_path(path)
    p.mkdir(parents=True, exist_ok=True)
    return {"created": str(p)}


def delete_path(path: str) -> dict:
    p = _safe_path(path, follow_final_symlink=False)
    if _is_root_base(p):
        raise PermissionError(f"Cannot delete root directory '{path}'")
    if not p.exists() and not p.is_symlink():
        raise FileNotFoundError(f"'{path}' does not exist")
    if p.is_symlink() or p.is_file():
        p.unlink()
    elif p.is_dir():
        shutil.rmtree(p)
    else:
        p.unlink()
    return {"deleted": str(p)}


def rename_path(path: str, new_name: str) -> dict:
    clean_name = (new_name or "").strip()
    if not clean_name or clean_name in (".", "..") or "/" in clean_name or "\\" in clean_name:
        raise ValueError("Invalid file or directory name")
    p = _safe_path(path, follow_final_symlink=False)
    if _is_root_base(p):
        raise PermissionError(f"Cannot rename root directory '{path}'")
    if not p.exists() and not p.is_symlink():
        raise FileNotFoundError(f"'{path}' does not exist")
    new_path = p.parent / clean_name
    _safe_path(str(new_path), follow_final_symlink=False)
    if new_path.exists() or new_path.is_symlink():
        raise ValueError(f"'{clean_name}' already exists")
    p.rename(new_path)
    return {"renamed": str(new_path)}


def read_file(path: str, max_bytes: int = 512 * 1024) -> dict:
    p = _safe_path(path)
    if not p.is_file():
        raise IsADirectoryError(f"'{path}' is not a file")
    size = p.stat().st_size
    truncated = size > max_bytes
    with open(p, "rb") as f:
        raw = f.read(max_bytes)
    content = raw.decode("utf-8", errors="replace")
    return {"path": str(p), "content": content, "size": size, "truncated": truncated}


def write_file(path: str, content: bytes, overwrite: bool = True) -> dict:
    p = _safe_path(path)
    if not overwrite and p.exists():
        raise ValueError(f"'{p.name}' already exists")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(content)
    return {"written": str(p), "size": len(content)}


def copy_path(src: str, dest_dir: str) -> dict:
    s = _safe_path(src)
    d = _safe_path(dest_dir)
    if not s.exists():
        raise FileNotFoundError(f"'{src}' does not exist")
    if not d.is_dir():
        raise ValueError(f"'{dest_dir}' is not a directory")
    dest = d / s.name
    _safe_path(str(dest), follow_final_symlink=False)
    if dest.exists():
        raise ValueError(f"Destination '{dest.name}' already exists")
    if s.is_dir():
        try:
            dest.resolve().relative_to(s.resolve())
            raise ValueError("Cannot copy a directory into itself")
        except ValueError as e:
            if "into itself" in str(e):
                raise
        shutil.copytree(str(s), str(dest), symlinks=True)
    else:
        shutil.copy2(str(s), str(dest))
    return {"copied": str(dest)}


def move_path(src: str, dest_dir: str) -> dict:
    s = _safe_path(src, follow_final_symlink=False)
    if _is_root_base(s):
        raise PermissionError(f"Cannot move root directory '{src}'")
    d = _safe_path(dest_dir)
    if not s.exists() and not s.is_symlink():
        raise FileNotFoundError(f"'{src}' does not exist")
    if not d.is_dir():
        raise ValueError(f"'{dest_dir}' is not a directory")
    dest = d / s.name
    _safe_path(str(dest), follow_final_symlink=False)
    if dest.exists():
        raise ValueError(f"Destination '{dest.name}' already exists")
    if s.is_dir() and not s.is_symlink():
        try:
            dest.resolve().relative_to(s.resolve())
            raise ValueError("Cannot move a directory into itself")
        except ValueError as e:
            if "into itself" in str(e):
                raise
    shutil.move(str(s), str(dest))
    return {"moved": str(dest)}
