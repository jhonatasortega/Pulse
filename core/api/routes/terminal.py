"""
WebSocket terminal — spawns a PTY bash shell or docker exec into a container.
Uses subprocess + pty.openpty() with proper controlling TTY & asyncio FD reader.
Linux only (ARM64 / x86_64).
"""
import asyncio
import json
import os
import shutil
import signal
import struct
import subprocess

try:
    import fcntl
    import pty
    import termios
    _HAS_PTY = True
except ImportError:
    fcntl = None
    pty = None
    termios = None
    _HAS_PTY = False

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from api.auth import ws_subprotocol

router = APIRouter()

SHELL = os.getenv("SHELL", "/bin/bash")


def _make_preexec(slave_fd: int):
    def _setup():
        os.setsid()
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except OSError:
            pass
    return _setup


async def _run_pty_session(websocket: WebSocket, cmd: list, cwd: str | None = None):
    """Shared PTY session handler for both system shell and docker exec."""
    if not _HAS_PTY:
        await websocket.send_text("\r\n\x1b[31m[Terminal] PTY disponível apenas em servidores Linux.\x1b[0m\r\n")
        await websocket.close()
        return
    try:
        master_fd, slave_fd = pty.openpty()
    except Exception as e:
        await websocket.send_text(f"\r\n\x1b[31m[Terminal] PTY unavailable: {e}\x1b[0m\r\n")
        await websocket.close()
        return

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            close_fds=True,
            preexec_fn=_make_preexec(slave_fd),
            env={**os.environ, "TERM": "xterm-256color"},
            cwd=cwd,
        )
    except Exception as e:
        os.close(master_fd)
        os.close(slave_fd)
        await websocket.send_text(f"\r\n\x1b[31m[Terminal] Failed to start: {e}\x1b[0m\r\n")
        await websocket.close()
        return

    os.close(slave_fd)

    flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
    fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    loop = asyncio.get_running_loop()
    out_queue: asyncio.Queue = asyncio.Queue()
    reader_registered = True

    def _on_pty_readable():
        nonlocal reader_registered
        try:
            data = os.read(master_fd, 16384)
            if data:
                out_queue.put_nowait(data)
            else:
                if reader_registered:
                    loop.remove_reader(master_fd)
                    reader_registered = False
                out_queue.put_nowait(None)
        except BlockingIOError:
            pass
        except OSError:
            if reader_registered:
                try:
                    loop.remove_reader(master_fd)
                except Exception:
                    pass
                reader_registered = False
            out_queue.put_nowait(None)

    loop.add_reader(master_fd, _on_pty_readable)

    async def forward_pty_to_ws():
        try:
            while True:
                chunk = await out_queue.get()
                if chunk is None:
                    break
                await websocket.send_bytes(chunk)
            await websocket.send_text("\r\n\x1b[33m[Terminal] Sessão encerrada.\x1b[0m\r\n")
            await websocket.close()
        except Exception:
            pass

    sender_task = asyncio.create_task(forward_pty_to_ws())

    def set_winsize(cols: int, rows: int):
        if cols <= 0 or rows <= 0:
            return
        try:
            winsize = struct.pack("HHHH", int(rows), int(cols), 0, 0)
            fcntl.ioctl(master_fd, termios.TIOCSWINSZ, winsize)
        except Exception:
            pass

    try:
        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes"):
                try:
                    os.write(master_fd, msg["bytes"])
                except OSError:
                    break
            elif msg.get("text") is not None:
                text = msg["text"]
                handled_control = False
                if text.startswith("{"):
                    try:
                        info = json.loads(text)
                        if isinstance(info, dict) and info.get("type") == "resize":
                            set_winsize(info.get("cols", 80), info.get("rows", 24))
                            handled_control = True
                    except ValueError:
                        pass
                if not handled_control:
                    try:
                        os.write(master_fd, text.encode("utf-8"))
                    except OSError:
                        break
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        if reader_registered:
            try:
                loop.remove_reader(master_fd)
            except Exception:
                pass
        sender_task.cancel()
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        try:
            proc.wait(timeout=2)
        except Exception:
            pass
        try:
            os.close(master_fd)
        except Exception:
            pass


@router.websocket("/ws")
async def terminal_ws(websocket: WebSocket):
    await websocket.accept(subprotocol=ws_subprotocol(websocket))
    # Optional ?cwd=/some/folder opens the shell already inside that folder ("Abrir terminal aqui")
    cwd = websocket.query_params.get("cwd") or None
    if cwd:
        cwd = os.path.realpath(cwd)
        if not os.path.isdir(cwd):
            cwd = None
    await _run_pty_session(websocket, [SHELL, "--login"], cwd=cwd)


@router.websocket("/ws/{container_id}")
async def container_terminal_ws(websocket: WebSocket, container_id: str):
    """Open an interactive shell inside a running container via docker exec."""
    await websocket.accept(subprotocol=ws_subprotocol(websocket))
    docker_bin = shutil.which("docker") or "/usr/bin/docker"
    cmd = [
        docker_bin, "exec", "-it", container_id, "sh", "-c",
        "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi",
    ]
    await _run_pty_session(websocket, cmd)
