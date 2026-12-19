import asyncio
import threading
import docker
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, HTTPException, Query
from services import docker_service
from api.auth import ws_subprotocol

router = APIRouter()


@router.get("/{name_or_id}")
def get_logs(name_or_id: str, tail: int = Query(100, ge=1, le=2000)):
    try:
        logs = docker_service.get_logs(name_or_id, tail=tail)
        return {"container": name_or_id, "logs": logs}
    except docker.errors.NotFound as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(500, str(e))


@router.websocket("/ws/{name_or_id}")
async def stream_logs(websocket: WebSocket, name_or_id: str):
    await websocket.accept(subprotocol=ws_subprotocol(websocket))
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue(maxsize=256)
    stop_event = threading.Event()
    stream_holder = {"stream": None}

    def _reader():
        try:
            container = docker_service.get_container(name_or_id)
            stream = container.logs(stream=True, follow=True, tail=50)
            stream_holder["stream"] = stream
            for chunk in stream:
                if stop_event.is_set():
                    break
                text = chunk.decode("utf-8", errors="replace")
                loop.call_soon_threadsafe(_enqueue_safe, text)
        except Exception as e:
            if not stop_event.is_set():
                loop.call_soon_threadsafe(_enqueue_safe, f"[ERROR] {e}\n")
        finally:
            loop.call_soon_threadsafe(_enqueue_safe, None)

    def _enqueue_safe(item):
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(item)
        except asyncio.QueueFull:
            pass

    worker = threading.Thread(target=_reader, daemon=True)
    worker.start()

    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            await websocket.send_text(item)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        stop_event.set()
        s = stream_holder.get("stream")
        if s is not None and hasattr(s, "close"):
            try:
                s.close()
            except Exception:
                pass
        try:
            await websocket.close()
        except Exception:
            pass
