import os
import posixpath
import re
import subprocess
from typing import Optional

FSTAB_PATH = "/host/etc/fstab"
_SAFE_FSTYPE_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
_SAFE_UUID_RE = re.compile(r"^[a-zA-Z0-9-]+$")
_SAFE_DEV_RE = re.compile(r"^/dev/[a-zA-Z0-9/_-]+$")


def _validate_mountpoint(mountpoint: str) -> str:
    raw = (mountpoint or "").strip()
    if not raw or any(ch.isspace() for ch in raw) or "\\" in raw:
        raise ValueError("Mountpoint cannot be empty or contain spaces")
    mp = posixpath.normpath(raw)
    if not (mp.startswith("/mnt/") or mp.startswith("/media/")):
        raise ValueError("Mountpoint must be inside /mnt/ or /media/ (e.g. /mnt/storage)")
    if mp in ("/mnt", "/media", "/", "/host"):
        raise ValueError(f"Cannot mount or unmount reserved path '{mp}'")
    return mp


def mount_disk(uuid: Optional[str], mountpoint: str, fstype: str, device: Optional[str] = None) -> dict:
    """
    Mount a disk by UUID (or device fallback) on the host and persist in /etc/fstab.
    Uses nsenter to execute commands in the host's mount namespace.
    """
    mp = _validate_mountpoint(mountpoint)
    fs = (fstype or "").strip()
    if not fs or not _SAFE_FSTYPE_RE.match(fs):
        raise ValueError(f"Invalid filesystem type: '{fstype}'")

    clean_uuid = (uuid or "").strip()
    clean_dev = (device or "").strip()
    if clean_uuid:
        if not _SAFE_UUID_RE.match(clean_uuid):
            raise ValueError(f"Invalid disk UUID: '{clean_uuid}'")
        spec_flag = ["-U", clean_uuid]
        fstab_spec = f"UUID={clean_uuid}"
    elif clean_dev and _SAFE_DEV_RE.match(clean_dev):
        spec_flag = [clean_dev]
        fstab_spec = clean_dev
    else:
        raise ValueError("A valid disk UUID or /dev/* device path is required")

    # 1. Prepare mountpoint on host via nsenter
    r_mkdir = subprocess.run(
        ["nsenter", "-t", "1", "-m", "mkdir", "-p", mp],
        capture_output=True, text=True, timeout=10,
    )
    if r_mkdir.returncode != 0:
        raise RuntimeError(f"Failed to create mountpoint on host: {r_mkdir.stderr or r_mkdir.stdout}")

    # 2. Mount on host FIRST so we never persist broken entries in /etc/fstab
    r_mount = subprocess.run(
        ["nsenter", "-t", "1", "-m", "mount", "-t", fs, *spec_flag, mp],
        capture_output=True, text=True, timeout=30,
    )
    if r_mount.returncode != 0:
        raise RuntimeError(f"Mount failed: {(r_mount.stderr or r_mount.stdout).strip()}")

    # 3. Persist in host's /etc/fstab
    if os.path.exists(FSTAB_PATH):
        with open(FSTAB_PATH, "r", encoding="utf-8") as f:
            lines = f.readlines()

        already_present = False
        for line in lines:
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            cols = stripped.split()
            if len(cols) >= 2 and (cols[0] == fstab_spec or cols[1] == mp):
                already_present = True
                break

        if not already_present:
            fsck_pass = "2" if fs in ("ext2", "ext3", "ext4") else "0"
            prefix = "" if (not lines or lines[-1].endswith("\n")) else "\n"
            entry = f"{prefix}{fstab_spec}  {mp}  {fs}  defaults,nofail,x-systemd.device-timeout=5s  0  {fsck_pass}\n"
            with open(FSTAB_PATH, "a", encoding="utf-8") as f:
                f.write(entry)

    return {"ok": True, "mountpoint": mp}


def unmount_disk(mountpoint: str) -> dict:
    """Unmount a managed disk under /mnt/* or /media/* and remove its exact entry from /etc/fstab."""
    mp = _validate_mountpoint(mountpoint)

    r_umount = subprocess.run(
        ["nsenter", "-t", "1", "-m", "umount", mp],
        capture_output=True, text=True, timeout=20,
    )
    if r_umount.returncode != 0:
        # Fallback to lazy unmount only if target is busy, still verifying exit status
        r_lazy = subprocess.run(
            ["nsenter", "-t", "1", "-m", "umount", "-l", mp],
            capture_output=True, text=True, timeout=20,
        )
        if r_lazy.returncode != 0 and "not mounted" not in (r_lazy.stderr or "").lower():
            raise RuntimeError(f"Unmount failed: {(r_umount.stderr or r_lazy.stderr).strip()}")

    if os.path.exists(FSTAB_PATH):
        with open(FSTAB_PATH, "r", encoding="utf-8") as f:
            lines = f.readlines()

        new_lines = []
        for l in lines:
            stripped = l.strip()
            if stripped and not stripped.startswith("#"):
                cols = stripped.split()
                if len(cols) >= 2 and os.path.normpath(cols[1]) == mp:
                    continue
            new_lines.append(l)

        with open(FSTAB_PATH, "w", encoding="utf-8") as f:
            f.writelines(new_lines)

    return {"ok": True}
