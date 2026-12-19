from . import docker_service, icon_service


def _group_containers(containers: list) -> list:
    groups: dict = {}
    ungrouped = []

    for c in containers:
        project = (c.get("labels") or {}).get("com.docker.compose.project")
        if project:
            if project not in groups:
                groups[project] = {
                    "id": project,
                    "name": project,
                    "source": "compose",
                    "containers": [],
                }
            groups[project]["containers"].append(c)
        else:
            ungrouped.append(c)

    for c in ungrouped:
        gid = c["name"]
        if gid in groups:
            gid = f"standalone_{c['name']}"
        groups[gid] = {
            "id": gid,
            "name": c["name"],
            "source": "standalone",
            "containers": [c],
        }

    result = []
    for g in groups.values():
        statuses = [c["status"] for c in g["containers"]]
        if all(s == "running" for s in statuses):
            g["status"] = "running"
        elif any(s == "running" for s in statuses):
            g["status"] = "partial"
        else:
            g["status"] = "stopped"

        ports: dict = {}
        icon_url = ""
        display_name = ""
        webui_port = ""
        webui_path = ""
        webui_scheme = "http"
        is_core = False

        for c in g["containers"]:
            ports.update(c.get("ports", {}))
            labels = c.get("labels") or {}
            if labels.get("pulse.core") == "true" or c.get("name") == "pulse_backend":
                is_core = True
            if not icon_url:
                icon_url = labels.get("pulse.icon", "")
            if not display_name:
                display_name = labels.get("pulse.display_name", "")
            if not webui_port:
                webui_port = labels.get("pulse.webui_port", "")
            if not webui_path:
                webui_path = labels.get("pulse.webui_path", "")
            if labels.get("pulse.webui_scheme") in ("http", "https"):
                webui_scheme = labels["pulse.webui_scheme"]

        g["ports"] = ports
        g["icon_key"] = g["name"] if g["source"] == "compose" else g["containers"][0]["name"]
        g["icon_url"] = icon_service.get_icon(g["icon_key"]) or icon_url
        g["webui_port"] = webui_port
        g["webui_path"] = webui_path or "/"
        g["webui_scheme"] = webui_scheme
        g["is_core"] = is_core

        if not display_name:
            raw = g["name"].removeprefix("pulse_").replace("-", " ").replace("_", " ").title()
            display_name = raw
        g["display_name"] = display_name

        result.append(g)

    result.sort(key=lambda g: (0 if g["status"] == "running" else 1 if g["status"] == "partial" else 2, g["name"]))
    return result


def list_groups() -> list:
    containers = docker_service.list_containers(all=True)
    groups = _group_containers(containers)

    from . import app_service
    installed_apps = app_service.get_installed_apps()

    # Stacks installed by Pulse: show their app name on the compose group
    stack_names = {a.get("project"): a.get("name") for a in installed_apps if a.get("kind") == "stack"}
    for g in groups:
        if g.get("source") == "compose" and stack_names.get(g["id"]):
            g["display_name"] = stack_names[g["id"]]

    grouped_container_ids = set()
    grouped_names = set()
    for g in groups:
        grouped_names.add(g["name"])
        for c in g["containers"]:
            grouped_container_ids.add(c["id"])
            grouped_container_ids.add(c["full_id"])
            grouped_names.add(c["name"])

    for app in installed_apps:
        app_id = app["id"]
        status = app.get("status")
        if status in ("installing", "error"):
            cname = app.get("container_name") or app.get("project") or app.get("name")
            cid = app.get("container_id")
            if (cname and cname in grouped_names) or (cid and cid in grouped_container_ids):
                continue

            groups.append({
                "id": f"app_{app_id}",
                "app_id": app_id,
                "name": cname or app["name"],
                "display_name": app["name"],
                "status": status,
                "icon_url": app.get("icon_url", ""),
                "source": "app",
                "containers": [],
                "ports": {},
                "is_pending": True,
                "error": app.get("error"),
            })

    return groups


def group_action(project: str, action: str) -> dict:
    containers = docker_service.list_containers(all=True)
    groups = {g["id"]: g for g in _group_containers(containers)}

    if project not in groups:
        raise ValueError(f"Group '{project}' not found")

    group = groups[project]
    results = []
    for c in group["containers"]:
        if (c.get("labels") or {}).get("pulse.core") == "true" or c.get("name") == "pulse_backend":
            if action in ("stop", "restart"):
                results.append({"container": c["name"], "skipped": "core container"})
                continue
        try:
            if action == "start":
                r = docker_service.start_container(c["id"])
            elif action == "stop":
                r = docker_service.stop_container(c["id"])
            elif action == "restart":
                r = docker_service.restart_container(c["id"])
            else:
                raise ValueError(f"Unknown action: {action}")
            results.append({"container": c["name"], "status": r["status"]})
        except Exception as e:
            results.append({"container": c["name"], "error": str(e)})

    return {"group": project, "action": action, "results": results}
