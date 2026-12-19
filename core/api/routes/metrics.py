import asyncio
import docker
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, HTTPException
from services import metrics_service
from api.auth import ws_subprotocol

router = APIRouter()


@router.get("/system")
async def system_metrics():
    try:
        return await asyncio.to_thread(metrics_service.get_system_metrics)
    except Exception as e:
        raise HTTPException(500, str(e))


@router.get("/container/{name_or_id}")
async def container_stats(name_or_id: str):
    try:
        return await asyncio.to_thread(metrics_service.get_container_stats, name_or_id)
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.websocket("/ws")
async def metrics_ws(websocket: WebSocket):
    await websocket.accept(subprotocol=ws_subprotocol(websocket))
    try:
        while True:
            data = await asyncio.to_thread(metrics_service.get_system_metrics)
            await websocket.send_json(data)
            await asyncio.sleep(2)
    except WebSocketDisconnect:
        pass
    except Exception:
        try:
            await websocket.close()
        except Exception:
            pass
