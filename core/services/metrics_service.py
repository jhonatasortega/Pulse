import os
from pathlib import Path
import psutil
from . import docker_service

# Prime non-blocking CPU measurement
psutil.cpu_percent(interval=None)


def _read_temperatures() -> dict:
    temps = {}
    try:
        sensor_data = psutil.sensors_temperatures()
        if sensor_data:
            for name, entries in sensor_data.items():
                for idx, entry in enumerate(entries or []):
                    try:
                        if entry and entry.current is not None:
                            key = name if idx == 0 else f"{name}_{idx}"
                            temps[key] = round(float(entry.current), 1)
                    except Exception:
                        continue
    except Exception:
        pass

    # Fallback for Raspberry Pi thermal zone via /sys or /host/sys
    if not temps:
        for base in ("/host/sys/class/thermal", "/sys/class/thermal"):
            p = Path(base) / "thermal_zone0" / "temp"
            if p.exists():
                try:
                    milli = int(p.read_text(encoding="utf-8").strip())
                    temps["cpu_thermal"] = round(milli / 1000.0, 1)
                    break
                except Exception:
                    pass
    return temps


def get_system_metrics() -> dict:
    cpu = psutil.cpu_percent(interval=0.2)
    mem = psutil.virtual_memory()
    disk_target = "/host" if os.path.ismount("/host") or os.path.isdir("/host/etc") else "/"
    disk = psutil.disk_usage(disk_target)
    temps = _read_temperatures()

    return {
        "cpu": {
            "percent": round(cpu, 1),
            "count": psutil.cpu_count() or 1,
        },
        "memory": {
            "total": mem.total,
            "available": mem.available,
            "used": mem.used,
            "percent": round(mem.percent, 1),
        },
        "disk": {
            "total": disk.total,
            "used": disk.used,
            "free": disk.free,
            "percent": round(disk.percent, 1),
        },
        "temperatures": temps,
    }


def get_container_stats(name_or_id: str) -> dict:
    container = docker_service.get_container(name_or_id)
    if container.status != "running":
        return {
            "container": name_or_id,
            "cpu_percent": 0.0,
            "memory": {"used": 0, "limit": 0, "percent": 0.0},
            "networks": {},
        }

    stats = container.stats(stream=False)

    cpu_stats = stats.get("cpu_stats") or {}
    precpu_stats = stats.get("precpu_stats") or {}
    total_usage = (cpu_stats.get("cpu_usage") or {}).get("total_usage", 0)
    prev_usage = (precpu_stats.get("cpu_usage") or {}).get("total_usage", 0)
    cpu_delta = max(0, total_usage - prev_usage)

    sys_usage = cpu_stats.get("system_cpu_usage") or 0
    prev_sys_usage = precpu_stats.get("system_cpu_usage") or 0
    system_delta = max(0, sys_usage - prev_sys_usage)

    percpu = (cpu_stats.get("cpu_usage") or {}).get("percpu_usage") or []
    num_cpus = cpu_stats.get("online_cpus") or len(percpu) or (psutil.cpu_count() or 1)
    cpu_percent = (cpu_delta / system_delta * num_cpus * 100.0) if system_delta > 0 else 0.0

    mem_stats = stats.get("memory_stats") or {}
    raw_used = mem_stats.get("usage", 0) or 0
    mem_detail = mem_stats.get("stats") or {}
    # Docker CLI subtracts inactive_file (cgroup v2) or total_inactive_file / cache (cgroup v1)
    cache_bytes = (
        mem_detail.get("inactive_file")
        or mem_detail.get("total_inactive_file")
        or mem_detail.get("cache")
        or 0
    )
    mem_used = max(0, raw_used - cache_bytes)
    mem_limit = mem_stats.get("limit", 0) or 0
    if not mem_limit:
        mem_limit = psutil.virtual_memory().total

    return {
        "container": name_or_id,
        "cpu_percent": round(cpu_percent, 2),
        "memory": {
            "used": mem_used,
            "limit": mem_limit,
            "percent": round((mem_used / mem_limit) * 100, 2) if mem_limit else 0.0,
        },
        "networks": stats.get("networks") or {},
    }
