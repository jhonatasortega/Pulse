import docker
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List, Optional
from services import docker_service

router = APIRouter()


class VolumeSpec(BaseModel):
    source: str          # absolute host path (bind mount) or Docker volume name
    target: str          # absolute path inside the container
    mode: str = "rw"


class NetworkRequest(BaseModel):
    network: str
    aliases: List[str] = []


class PortSpec(BaseModel):
    host_ip: str = ""
    host_port: str
    container_port: str
    protocol: str = "tcp"


class RecreateRequest(BaseModel):
    env: dict
    restart_policy: Optional[str] = None
    volumes: Optional[List[VolumeSpec]] = None  # None keeps the current volumes
    ports: Optional[List[PortSpec]] = None      # None keeps the current ports


@router.get("/")
def list_containers(all: bool = True):
    try:
        return docker_service.list_containers(all=all)
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/{name_or_id}")
def get_container(name_or_id: str):
    try:
        c = docker_service.get_container(name_or_id)
        return docker_service.serialize_container(c)
    except Exception as e:
        raise HTTPException(404, str(e))


@router.post("/{name_or_id}/start")
def start_container(name_or_id: str):
    try:
        return docker_service.start_container(name_or_id)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/{name_or_id}/stop")
def stop_container(name_or_id: str):
    try:
        return docker_service.stop_container(name_or_id)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/{name_or_id}/restart")
def restart_container(name_or_id: str):
    try:
        return docker_service.restart_container(name_or_id)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.delete("/{name_or_id}")
def remove_container(name_or_id: str, force: bool = False):
    try:
        return docker_service.remove_container(name_or_id, force=force)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/{name_or_id}/config")
def get_container_config(name_or_id: str):
    try:
        return docker_service.get_container_config(name_or_id)
    except Exception as e:
        raise HTTPException(404, str(e))


@router.put("/{name_or_id}/config")
def update_container_config(name_or_id: str, req: RecreateRequest):
    try:
        volumes = [v.model_dump() for v in req.volumes] if req.volumes is not None else None
        ports = [p.model_dump() for p in req.ports] if req.ports is not None else None
        return docker_service.recreate_container(name_or_id, req.env, req.restart_policy, volumes, ports)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/{name_or_id}/networks")
def get_container_networks(name_or_id: str):
    try:
        return docker_service.get_container_networks(name_or_id)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/{name_or_id}/networks")
def connect_container_network(name_or_id: str, req: NetworkRequest):
    """Join a Docker network now; the choice is kept when Pulse recreates the container."""
    try:
        return docker_service.connect_network(name_or_id, req.network, req.aliases)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.delete("/{name_or_id}/networks/{network}")
def disconnect_container_network(name_or_id: str, network: str):
    try:
        return docker_service.disconnect_network(name_or_id, network)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))
