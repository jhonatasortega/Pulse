import ipaddress
import os
import re
import subprocess
from pathlib import Path
from urllib.parse import quote
from fastapi import APIRouter, HTTPException, UploadFile, File, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from services import docker_service, file_service
from api.auth import issue_ticket

router = APIRouter()


def _host_path_for_root(base: str):
    """
    Path on the Pi host that a browsable root corresponds to, so a folder picked in the
    file browser can become a Docker bind-mount source. None when it has no host path
    (the Pulse container's own /tmp).
    """
    if base == "/host":
        return "/"
    if base == "/app/data":
        return docker_service.get_host_data_dir("/app/data")
    if base == "/tmp":
        return None
    return base  # /mnt, /media, /home, /var/lib/docker/volumes are mounted at the same path


class MkdirRequest(BaseModel):
    path: str


class RenameRequest(BaseModel):
    path: str
    new_name: str


class WriteTextRequest(BaseModel):
    path: str
    content: str
    overwrite: bool = True


class TransferRequest(BaseModel):
    src: str
    dest_dir: str
    overwrite: bool = False  # replace an item of the same name already in dest_dir


class HostsEntryRequest(BaseModel):
    hostname: str  # e.g. "plex.local"
    ip: str        # e.g. "192.168.1.10"


@router.get("/roots")
def list_roots():
    roots = file_service.list_roots()
    for r in roots:
        r["host_path"] = _host_path_for_root(r["path"])
    return roots


@router.get("/browse")
def browse(path: str = "/mnt"):
    try:
        return file_service.list_dir(path)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except (FileNotFoundError, NotADirectoryError) as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/mkdir")
def mkdir(req: MkdirRequest):
    try:
        return file_service.create_dir(req.path)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.delete("/delete")
def delete(path: str):
    try:
        return file_service.delete_path(path)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/rename")
def rename(req: RenameRequest):
    try:
        return file_service.rename_path(req.path, req.new_name)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/read")
def read_file(path: str):
    try:
        return file_service.read_file(path)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except (FileNotFoundError, IsADirectoryError) as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/upload")
async def upload_file(path: str, file: UploadFile = File(...)):
    try:
        safe_name = Path(file.filename or "").name.strip()
        if not safe_name or safe_name in (".", ".."):
            raise HTTPException(400, "Invalid filename")
        dest_dir = file_service._safe_path(path)
        if not dest_dir.is_dir():
            raise HTTPException(400, f"'{path}' is not a directory")
        target = file_service._safe_path(str(dest_dir / safe_name), follow_final_symlink=False)

        total_bytes = 0
        with open(target, "wb") as out:
            while True:
                chunk = await file.read(64 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                total_bytes += len(chunk)
        return {"written": str(target), "size": total_bytes}
    except HTTPException:
        raise
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.put("/write")
def write_text(req: WriteTextRequest):
    try:
        return file_service.write_file(req.path, req.content.encode("utf-8"), overwrite=req.overwrite)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/copy")
def copy_path(req: TransferRequest):
    try:
        return file_service.copy_path(req.src, req.dest_dir, overwrite=req.overwrite)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except FileExistsError as e:
        raise HTTPException(409, str(e))
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/move")
def move_path(req: TransferRequest):
    try:
        return file_service.move_path(req.src, req.dest_dir, overwrite=req.overwrite)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except FileExistsError as e:
        raise HTTPException(409, str(e))
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/hosts-entry")
def apply_hosts_entry(req: HostsEntryRequest):
    """Write or update an entry in the Pi's /etc/hosts via the /host mount."""
    hostname = (req.hostname or "").strip().lower()
    ip_str = (req.ip or "").strip()

    try:
        ipaddress.ip_address(ip_str)
    except ValueError:
        raise HTTPException(400, f"IP inválido: '{ip_str}' (informe um endereço IPv4/IPv6 como 192.168.1.10)")

    if not re.match(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$", hostname):
        raise HTTPException(400, f"Hostname inválido: '{hostname}'")

    hosts_path = "/host/etc/hosts"
    try:
        with open(hosts_path, "r", encoding="utf-8") as f:
            lines = f.readlines()

        filtered = []
        for l in lines:
            stripped = l.strip()
            if stripped and not stripped.startswith("#") and hostname in stripped.split()[1:]:
                continue
            filtered.append(l)

        if filtered and not filtered[-1].endswith("\n"):
            filtered[-1] += "\n"
        filtered.append(f"{ip_str}  {hostname}\n")

        with open(hosts_path, "w", encoding="utf-8") as f:
            f.writelines(filtered)

        # Reload dnsmasq if active on host so LAN resolves immediately
        try:
            subprocess.run(
                ["nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--",
                 "sh", "-c", "systemctl reload dnsmasq 2>/dev/null || pkill -HUP dnsmasq 2>/dev/null || true"],
                timeout=5,
                capture_output=True,
            )
        except Exception:
            pass

        return {"ok": True}
    except PermissionError:
        raise HTTPException(403, "Sem permissão para editar /etc/hosts")
    except Exception as e:
        raise HTTPException(500, str(e))


class DownloadTicketRequest(BaseModel):
    path: str


@router.post("/download-ticket")
def download_ticket(req: DownloadTicketRequest, request: Request):
    """A link that downloads one file once, within a minute, with no password in it."""
    try:
        p = file_service._safe_path(req.path)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    if not p.is_file():
        raise HTTPException(404, "Not a file")
    user = getattr(request.state, "user", None) or {"username": "admin", "role": "admin"}
    ticket = issue_ticket(user, "/api/files/download", req.path)
    return {"url": f"/api/files/download?path={quote(req.path, safe='')}&ticket={ticket}"}


@router.get("/download")
def download_file(path: str):
    try:
        p = file_service._safe_path(path)
        if not p.is_file():
            raise HTTPException(404, "Not a file")
        encoded_name = quote(p.name, safe="")
        headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}"}
        return FileResponse(str(p), headers=headers, media_type="application/octet-stream")
    except HTTPException:
        raise
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))
