import subprocess
from fastapi import APIRouter, HTTPException

router = APIRouter()

DNSMASQ_PULSE_CONF = """\
# Pulse DNS — serve /etc/hosts entries to the whole local network
domain-needed
bogus-priv
local=/local/
expand-hosts
bind-dynamic
"""


def _host(cmd: str, timeout: int = 90) -> tuple[int, str]:
    """Run a command on the Pi host via nsenter (requires pid: host in docker-compose)."""
    try:
        r = subprocess.run(
            ["nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid",
             "--", "bash", "-c", cmd],
            capture_output=True, text=True, timeout=timeout,
        )
        return r.returncode, (r.stdout + r.stderr).strip()
    except FileNotFoundError:
        raise HTTPException(500, "nsenter não encontrado — certifique-se de que o container usa pid: host")
    except subprocess.TimeoutExpired:
        raise HTTPException(500, "Tempo esgotado")


@router.get("/status")
def dns_status():
    _, out = _host("command -v dnsmasq >/dev/null 2>&1 && echo INSTALLED || echo NOT_INSTALLED")
    installed = "INSTALLED" in out

    _, out2 = _host("systemctl is-active dnsmasq 2>/dev/null || echo inactive")
    running = out2.strip() == "active"

    _, out3 = _host(
        "(test -f /etc/dnsmasq.d/pulse.conf || grep -q 'local=/local/' /etc/dnsmasq.conf 2>/dev/null) && echo YES || echo NO"
    )
    configured = "YES" in out3

    return {"installed": installed, "running": running, "configured": configured}


@router.post("/install")
def dns_install():
    rc, out = _host(
        "export DEBIAN_FRONTEND=noninteractive && apt-get update && apt-get install -y dnsmasq 2>&1",
        timeout=240,
    )
    if rc != 0:
        raise HTTPException(500, out)
    return {"ok": True}


@router.post("/configure")
def dns_configure():
    conf = DNSMASQ_PULSE_CONF.replace("'", "'\\''")
    script = (
        f"mkdir -p /etc/dnsmasq.d && "
        f"printf '%s' '{conf}' > /etc/dnsmasq.d/pulse.conf && "
        # Free port 53 if systemd-resolved stub listener is holding 127.0.0.53:53 on Ubuntu 24.04
        f"if systemctl is-active --quiet systemd-resolved; then "
        f"  mkdir -p /etc/systemd/resolved.conf.d && "
        f"  printf '[Resolve]\\nDNSStubListener=no\\n' > /etc/systemd/resolved.conf.d/pulse-dnsmasq.conf && "
        f"  systemctl restart systemd-resolved && "
        f"  if [ -L /etc/resolv.conf ] && readlink /etc/resolv.conf | grep -q 'stub-resolv.conf'; then "
        f"    ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf; "
        f"  fi; "
        f"fi && echo OK || echo FAIL"
    )
    rc, out = _host(script)
    if rc != 0 or "FAIL" in out:
        raise HTTPException(500, out or "Falha ao escrever configuração")
    return {"ok": True}


@router.post("/enable")
def dns_enable():
    rc, out = _host("systemctl enable dnsmasq && systemctl restart dnsmasq 2>&1")
    if rc != 0:
        raise HTTPException(500, out)
    return {"ok": True}
