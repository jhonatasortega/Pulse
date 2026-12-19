import os
import posixpath
import re
import subprocess
import time
from typing import List, Optional, Tuple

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


def _host(args: List[str], timeout: int = 30) -> subprocess.CompletedProcess:
    """Run a command in the host's mount namespace (Pulse runs with pid: host and privileged)."""
    return subprocess.run(["nsenter", "-t", "1", "-m", *args], capture_output=True, text=True, timeout=timeout)


def _host_has_systemd() -> bool:
    try:
        r = _host(["sh", "-c", "test -d /run/systemd/system && command -v systemd-run"], timeout=5)
        return r.returncode == 0
    except Exception:
        return False


def _host_mount(mount_args: List[str], mountpoint: str, timeout: int = 60) -> subprocess.CompletedProcess:
    """
    Run `mount` on the host so the mount outlives the Pulse container.

    A plain `nsenter ... mount` puts the mount in the host's namespace, but the helper process
    still belongs to the Pulse container. For FUSE filesystems (NTFS through ntfs-3g, some
    exFAT setups) that helper keeps running as the filesystem's daemon, so stopping or
    recreating the container (update, deploy, restart) killed it and the disk vanished.
    Through `systemd-run --scope` the helper, and the daemon it starts, live in a scope of the
    host's systemd instead. Hosts without systemd keep the old behaviour.
    """
    if _host_has_systemd():
        unit = "pulse-mount-" + re.sub(r"[^a-zA-Z0-9]+", "-", mountpoint.strip("/")) + f"-{int(time.time())}"
        r = _host(
            ["systemd-run", "--scope", "--quiet", f"--unit={unit}",
             f"--description=Pulse: disco em {mountpoint}", "--", "mount", *mount_args],
            timeout=timeout,
        )
        # Errors from systemd-run itself (no bus, scope refused) start with "Failed to";
        # errors from mount start with "mount:". Only the first kind falls back to a plain mount.
        err = (r.stderr or "").strip()
        if r.returncode == 0 or not err.startswith("Failed to"):
            return r
        print(f"[Storage] systemd-run unavailable ({err.splitlines()[0]}); mounting {mountpoint} directly", flush=True)
    return _host(["mount", *mount_args], timeout=timeout)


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
    r_mkdir = _host(["mkdir", "-p", mp], timeout=10)
    if r_mkdir.returncode != 0:
        raise RuntimeError(f"Failed to create mountpoint on host: {r_mkdir.stderr or r_mkdir.stdout}")

    # 2. Mount on host FIRST so we never persist broken entries in /etc/fstab
    r_mount = _host_mount(["-t", fs, *spec_flag, mp], mp)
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

    r_umount = _host(["umount", mp], timeout=20)
    if r_umount.returncode != 0:
        # Fallback to lazy unmount only if target is busy, still verifying exit status
        r_lazy = _host(["umount", "-l", mp], timeout=20)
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


# ─── Bring disks back after Pulse restarts ──────────────────────────────────

_DEVICE_SPECS = {
    "UUID=": "/dev/disk/by-uuid/",
    "LABEL=": "/dev/disk/by-label/",
    "PARTUUID=": "/dev/disk/by-partuuid/",
}


def _fstab_entries() -> List[Tuple[str, str, str, str]]:
    """(spec, mountpoint, fstype, options) for each active line of the host's /etc/fstab."""
    if not os.path.exists(FSTAB_PATH):
        return []
    entries = []
    with open(FSTAB_PATH, "r", encoding="utf-8") as f:
        for line in f:
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            cols = stripped.split()
            if len(cols) < 3:
                continue
            opts = cols[3] if len(cols) > 3 else "defaults"
            entries.append((cols[0], posixpath.normpath(cols[1]), cols[2], opts))
    return entries


def _device_path(spec: str) -> Optional[str]:
    """Host path of the disk an fstab line points to; None for anything that isn't a local disk."""
    for prefix, folder in _DEVICE_SPECS.items():
        if spec.startswith(prefix):
            value = spec[len(prefix):]
            return folder + value if value and "/" not in value else None
    return spec if _SAFE_DEV_RE.match(spec) else None


def _mount_state(mountpoint: str) -> str:
    """mounted, unmounted, or broken (a FUSE mount whose daemon died: "Transport endpoint is not connected")."""
    if _host(["findmnt", "-rn", "--mountpoint", mountpoint], timeout=10).returncode != 0:
        return "unmounted"
    if _host(["stat", "-c", "%i", mountpoint], timeout=10).returncode != 0:
        return "broken"
    return "mounted"


def restore_mounts() -> List[dict]:
    """
    Mount again every local disk that the host's /etc/fstab puts under /mnt or /media and that
    is plugged in but not working. Disks mounted by Pulse 1.3.0 or older lose their NTFS daemon
    when the Pulse container is recreated; this brings them back on the next start, now through
    the host so it doesn't happen again. Lines marked noauto and disks that aren't plugged in
    are left alone.
    """
    results = []
    use_systemd = _host_has_systemd()
    reloaded = False
    for spec, mp, fs, opts in _fstab_entries():
        if not (mp.startswith("/mnt/") or mp.startswith("/media/")):
            continue
        if "noauto" in opts.split(","):
            continue
        device = _device_path(spec)
        if not device:
            continue
        try:
            state = _mount_state(mp)
            if state == "mounted":
                continue
            if _host(["test", "-e", device], timeout=5).returncode != 0:
                continue
            if state == "broken":
                _host(["umount", "-l", mp], timeout=20)
            if use_systemd:
                # The host's own mount unit for this fstab line: the same thing the Pi does at
                # boot, so starting it while systemd is still mounting at boot just waits.
                if not reloaded:
                    _host(["systemctl", "daemon-reload"], timeout=30)
                    reloaded = True
                unit = _host(["systemd-escape", "-p", "--suffix=mount", mp], timeout=5).stdout.strip()
                r = _host(["systemctl", "start", unit], timeout=90)
            else:
                r = _host_mount([mp], mp)
            ok = r.returncode == 0
            results.append({"mountpoint": mp, "was": state, "ok": ok,
                            "error": "" if ok else (r.stderr or r.stdout).strip()})
        except Exception as e:
            results.append({"mountpoint": mp, "was": "unknown", "ok": False, "error": str(e)})
    return results
