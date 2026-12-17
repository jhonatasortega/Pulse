"""Versão do Pulse e notas de versão empacotadas com a imagem.

No container, VERSION e CHANGELOG.md ficam em /app (ao lado deste arquivo).
No repositório, ficam na raiz (um nível acima de core/).
"""
import re
from pathlib import Path

_HERE = Path(__file__).resolve().parent
GITHUB_REPO = "jhonatasortega/Pulse"
REPO_URL = f"https://github.com/{GITHUB_REPO}"


def _find(name: str) -> Path | None:
    for base in (_HERE, _HERE.parent):
        p = base / name
        if p.is_file():
            return p
    return None


def get_version() -> str:
    p = _find("VERSION")
    if p:
        try:
            v = p.read_text(encoding="utf-8").strip()
            if v:
                return v.lstrip("v")
        except OSError:
            pass
    return "dev"


def version_key(tag: str) -> tuple:
    """'v1.10.2' -> (1, 10, 2). Tags fora do padrão vão para o fim da lista."""
    m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)", tag or "")
    return tuple(int(x) for x in m.groups()) if m else (-1, -1, -1)


_HEADING_RE = re.compile(r"^##\s+(v?\d+\.\d+\.\d+\S*)(?:\s*[—–-]\s*(\d{4}-\d{2}-\d{2}))?\s*$")


def local_releases() -> list[dict]:
    """Lê o CHANGELOG.md: cada '## vX.Y.Z — AAAA-MM-DD' abre uma versão."""
    p = _find("CHANGELOG.md")
    if not p:
        return []
    try:
        text = p.read_text(encoding="utf-8")
    except OSError:
        return []

    releases, cur, body = [], None, []
    for line in text.splitlines():
        m = _HEADING_RE.match(line.strip())
        if m:
            if cur:
                cur["notes"] = "\n".join(body).strip()
                releases.append(cur)
            tag = m.group(1) if m.group(1).startswith("v") else f"v{m.group(1)}"
            cur = {
                "tag": tag,
                "name": tag,
                "date": m.group(2) or "",
                "url": f"{REPO_URL}/releases/tag/{tag}",
                "prerelease": False,
            }
            body = []
        elif cur is not None:
            body.append(line)
    if cur:
        cur["notes"] = "\n".join(body).strip()
        releases.append(cur)
    return releases
