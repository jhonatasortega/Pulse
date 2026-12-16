import json
import subprocess
import psutil
from . import docker_service


def get_disks() -> list:
    SKIP_FS = {"tmpfs", "devtmpfs", "devfs", "squashfs", "overlay", "vfat", "proc", "sysfs", "cgroup2", ""}
    SKIP_MP = {"/mnt", "/media", "/home"}

    def priority(mp):
        if mp == "/host":
            return 0
        if mp.startswith("/mnt/"):
            return 1
        if mp.startswith("/media/"):
            return 2
        if mp.startswith("/host/"):
            return 90
        return 50

    partitions = sorted(psutil.disk_partitions(all=False), key=lambda p: priority(p.mountpoint))

    seen_devices = set()
    disks = []
    for part in partitions:
        mp = part.mountpoint
        if part.fstype in SKIP_FS:
            continue
        if mp in SKIP_MP:
            continue
        if part.device in seen_devices:
            continue
        seen_devices.add(part.device)
        try:
            usage = psutil.disk_usage(mp)
            disks.append({
                "device": part.device,
                "mountpoint": mp,
                "fstype": part.fstype,
                "total": usage.total,
                "used": usage.used,
                "free": usage.free,
                "percent": round(usage.percent, 1),
            })
        except (PermissionError, OSError):
            pass
    return disks


def get_docker_volumes() -> list:
    try:
        client = docker_service.get_client()
        volumes = []
        for v in client.volumes.list():
            mountpoint = v.attrs.get("Mountpoint", "")
            vol = {
                "name": v.name,
                "driver": v.attrs.get("Driver", "local"),
                "mountpoint": mountpoint,
                "created": v.attrs.get("CreatedAt", ""),
                "labels": v.attrs.get("Labels") or {},
                "size": None,
            }
            if mountpoint:
                try:
                    r = subprocess.run(
                        ["du", "-sb", mountpoint],
                        capture_output=True, text=True, timeout=2,
                    )
                    if r.returncode == 0 and r.stdout.strip():
                        vol["size"] = int(r.stdout.split()[0])
                except Exception:
                    pass
            volumes.append(vol)
        return volumes
    except Exception as e:
        print(f"[StorageService] volumes error: {e}")
        return []


def get_available_disks() -> list:
    """Find unmounted block partitions/disks with a formatted filesystem on the host."""
    try:
        r = subprocess.run(
            ["nsenter", "-t", "1", "-m", "lsblk", "-J", "-o", "NAME,FSTYPE,LABEL,UUID,FSAVAIL,FSSIZE,MOUNTPOINT,SIZE,TYPE"],
            capture_output=True, text=True, timeout=5,
        )
        if r.returncode != 0:
            return []

        data = json.loads(r.stdout)
        available = []

        def get_blkid_info(device_path: str) -> dict:
            try:
                br = subprocess.run(
                    ["nsenter", "-t", "1", "-m", "blkid", "-o", "export", device_path],
                    capture_output=True, text=True, timeout=3,
                )
                if br.returncode != 0:
                    return {}
                info = {}
                for line in br.stdout.splitlines():
                    if "=" in line:
                        k, v = line.split("=", 1)
                        info[k.lower()] = v
                return info
            except Exception:
                return {}

        def walk(devices):
            for dev in devices:
                children = dev.get("children") or []
                has_children = len(children) > 0
                if not dev.get("mountpoint") and dev.get("type") in ("part", "disk") and not has_children:
                    name = dev.get("name")
                    if name and not name.startswith(("loop", "ram", "zram")):
                        device_path = f"/dev/{name}"
                        info = get_blkid_info(device_path)
                        fstype = dev.get("fstype") or info.get("type")
                        if fstype and fstype not in ("swap", "squashfs"):
                            available.append({
                                "name": name,
                                "label": dev.get("label") or info.get("label") or name,
                                "device": device_path,
                                "fstype": fstype,
                                "uuid": dev.get("uuid") or info.get("uuid") or "",
                                "size": dev.get("size"),
                            })
                if children:
                    walk(children)

        walk(data.get("blockdevices", []))
        return available
    except Exception as e:
        print(f"[StorageService] available disks error: {e}")
        return []


def get_storage_info() -> dict:
    return {
        "disks": get_disks(),
        "volumes": get_docker_volumes(),
        "available": get_available_disks(),
    }
