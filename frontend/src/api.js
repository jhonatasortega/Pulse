import { auth } from './auth'

const BASE = '/api'

async function request(path, options = {}) {
  const key  = auth.getKey()
  const user = auth.getUser()
  const pass = auth.getPass()
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData

  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(key  ? { 'X-Pulse-Key':  key  } : {}),
    ...(user ? { 'X-Pulse-User': user.username } : {}),
    ...(pass ? { 'X-Pulse-Pass': pass } : {}),
    ...options.headers,
  }

  const res = await fetch(`${BASE}${path}`, { ...options, headers })

  if (res.status === 401) {
    const err = await res.json().catch(() => ({ detail: 'Não autorizado' }))
    const isAuthProbe = path.startsWith('/auth/login') || path.startsWith('/auth/verify') || options.skipAuthReload
    if (!isAuthProbe) {
      auth.clear()
      window.location.reload()
    }
    throw new Error(err.detail || 'Não autorizado')
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }))
    throw new Error(err.detail || 'Falha na requisição')
  }
  return res.json()
}

export const api = {
  // Auth
  auth: {
    status: () => request('/auth/status', { skipAuthReload: true }),
    verify: () => request('/auth/verify', { skipAuthReload: true }),
    setup: (key) => request('/auth/setup', { method: 'POST', body: JSON.stringify({ key }), skipAuthReload: true }),
    login: (username, password) =>
      request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }), skipAuthReload: true }),
    setupUser: (username, password, display_name) =>
      request('/auth/setup-user', { method: 'POST', body: JSON.stringify({ username, password, display_name }), skipAuthReload: true }),
  },

  // Users
  users: {
    list: () => request('/users/'),
    create: (username, password, role, display_name = '') =>
      request('/users/', { method: 'POST', body: JSON.stringify({ username, password, role, display_name }) }),
    update: (username, data) => request(`/users/${encodeURIComponent(username)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (username) => request(`/users/${encodeURIComponent(username)}`, { method: 'DELETE' }),
    changePassword: (username, current_password, new_password) =>
      request(`/users/${encodeURIComponent(username)}/change-password`, {
        method: 'POST',
        body: JSON.stringify({ current_password, new_password }),
      }),
    getPreferences: () => request('/users/me/preferences'),
    savePreferences: (prefs) => request('/users/me/preferences', { method: 'PUT', body: JSON.stringify(prefs) }),
  },

  // Containers
  containers: {
    list: (all = true) => request(`/containers/?all=${all}`),
    get: (id) => request(`/containers/${encodeURIComponent(id)}`),
    start: (id) => request(`/containers/${encodeURIComponent(id)}/start`, { method: 'POST' }),
    stop: (id) => request(`/containers/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
    restart: (id) => request(`/containers/${encodeURIComponent(id)}/restart`, { method: 'POST' }),
    remove: (id, force = false) => request(`/containers/${encodeURIComponent(id)}?force=${force}`, { method: 'DELETE' }),
    logs: (id, tail = 100) => request(`/logs/${encodeURIComponent(id)}?tail=${tail}`),
    config: (id) => request(`/containers/${encodeURIComponent(id)}/config`),
    // volumes: [{ source, target, mode }] replaces the container's volumes; omit to keep them
    // ports: [{ host_ip, host_port, container_port, protocol }] replaces the published ports; omit to keep them
    updateConfig: (id, env, restart_policy, volumes, ports) => {
      const body = { env, restart_policy }
      if (volumes !== undefined) body.volumes = volumes
      if (ports !== undefined) body.ports = ports
      return request(`/containers/${encodeURIComponent(id)}/config`, { method: 'PUT', body: JSON.stringify(body) })
    },
    // Networks take effect now and are kept when Pulse recreates the container
    networks: (id) => request(`/containers/${encodeURIComponent(id)}/networks`),
    connectNetwork: (id, network, aliases = []) =>
      request(`/containers/${encodeURIComponent(id)}/networks`, {
        method: 'POST',
        body: JSON.stringify({ network, aliases }),
      }),
    disconnectNetwork: (id, network) =>
      request(`/containers/${encodeURIComponent(id)}/networks/${encodeURIComponent(network)}`, { method: 'DELETE' }),
  },

  // Stores
  stores: {
    list: () => request('/stores/'),
    add: (store) => request('/stores/', { method: 'POST', body: JSON.stringify(store) }),
    remove: (id) => request(`/stores/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    toggle: (id, enabled) => request(`/stores/${encodeURIComponent(id)}/toggle`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
    refresh: (id) => request(`/stores/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
    refreshAll: () => request('/stores/refresh-all', { method: 'POST' }),
  },

  // Apps
  apps: {
    templates: () => request('/apps/templates'),
    template: (id) => request(`/apps/templates/${encodeURIComponent(id)}`),
    installed: () => request('/apps/installed'),
    install: (id, env = {}) =>
      request(`/apps/install/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: JSON.stringify({ env_overrides: env }),
      }),
    uninstall: (id, removeData = false) =>
      request(`/apps/uninstall/${encodeURIComponent(id)}?remove_data=${removeData}`, { method: 'DELETE' }),
    start: (id) => request(`/apps/installed/${encodeURIComponent(id)}/start`, { method: 'POST' }),
    stop: (id) => request(`/apps/installed/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
    restart: (id) => request(`/apps/installed/${encodeURIComponent(id)}/restart`, { method: 'POST' }),
    update: (id) => request(`/apps/installed/${encodeURIComponent(id)}/update`, { method: 'POST' }),
    refreshStore: () => request('/apps/store/refresh'),
    // ports: [{ host_ip, host_port, container_port, protocol }] replaces the published ports; omit to keep them
    reconfigure: (id, env, restart_policy = null, ports) =>
      request(`/apps/installed/${encodeURIComponent(id)}/reconfigure`, {
        method: 'PUT',
        body: JSON.stringify(ports === undefined ? { env, restart_policy } : { env, restart_policy, ports }),
      }),
    // Apps with several services (docker compose -p): compose + .env kept by Pulse
    installStack: (payload) =>
      request('/apps/stacks', { method: 'POST', body: JSON.stringify(payload) }),
    stack: (id) => request(`/apps/installed/${encodeURIComponent(id)}/stack`),
    saveStack: (id, compose, env) =>
      request(`/apps/installed/${encodeURIComponent(id)}/stack`, {
        method: 'PUT',
        body: JSON.stringify({ compose, env }),
      }),
    customInstall: (config) =>
      request('/apps/custom-install', {
        method: 'POST',
        body: JSON.stringify(config),
      }),
  },

  // Metrics
  metrics: {
    system: () => request('/metrics/system'),
    container: (id) => request(`/metrics/container/${encodeURIComponent(id)}`),
  },

  // DNS
  dns: {
    status:    () => request('/dns/status'),
    install:   () => request('/dns/install',   { method: 'POST' }),
    configure: () => request('/dns/configure', { method: 'POST' }),
    enable:    () => request('/dns/enable',    { method: 'POST' }),
  },

  // System
  system: {
    info: () => request('/system/info'),
    networks: () => request('/system/networks'),
    images: () => request('/system/images'),
    about: (refresh = false) => request(`/system/about${refresh ? '?refresh=true' : ''}`),
    // Self-update: pulls the release image from ghcr.io and swaps the Pulse container
    updateStatus: () => request('/system/update', { skipAuthReload: true }),
    startUpdate: (version) => request('/system/update', { method: 'POST', body: JSON.stringify({ version }) }),
    health: () => fetch('/api/health', { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error(r.statusText)))),
    // key: compose project name or container name; empty icon_url restores the default icon
    icons: () => request('/system/icons'),
    setIcon: (key, icon_url) =>
      request(`/system/icons/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ icon_url }) }),
  },

  // Groups
  groups: {
    list: () => request('/groups/'),
    start: (project) => request(`/groups/${encodeURIComponent(project)}/start`, { method: 'POST' }),
    stop: (project) => request(`/groups/${encodeURIComponent(project)}/stop`, { method: 'POST' }),
    restart: (project) => request(`/groups/${encodeURIComponent(project)}/restart`, { method: 'POST' }),
  },

  // Storage
  storage: {
    info: () => request('/storage/'),
    disks: () => request('/storage/disks'),
    volumes: () => request('/storage/volumes'),
    mount: (uuid, mountpoint, fstype, device = '') =>
      request('/storage/mount', { method: 'POST', body: JSON.stringify({ uuid: uuid || '', device: device || '', mountpoint, fstype }) }),
    unmount: (mountpoint) =>
      request(`/storage/unmount?mountpoint=${encodeURIComponent(mountpoint)}`, { method: 'POST' }),
  },

  // Files
  files: {
    roots: () => request('/files/roots'),
    browse: (path) => request(`/files/browse?path=${encodeURIComponent(path)}`),
    mkdir: (path) => request('/files/mkdir', { method: 'POST', body: JSON.stringify({ path }) }),
    delete: (path) => request(`/files/delete?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
    rename: (path, new_name) => request('/files/rename', { method: 'POST', body: JSON.stringify({ path, new_name }) }),
    read: (path) => request(`/files/read?path=${encodeURIComponent(path)}`),
    writeText: (path, content, overwrite = true) =>
      request('/files/write', { method: 'PUT', body: JSON.stringify({ path, content, overwrite }) }),
    upload: (path, file) => {
      const formData = new FormData()
      formData.append('file', file)
      return request(`/files/upload?path=${encodeURIComponent(path)}`, {
        method: 'POST',
        body: formData,
      })
    },
    // overwrite: replace an item of the same name in dest_dir (otherwise the server answers 409)
    copy: (src, dest_dir, overwrite = false) =>
      request('/files/copy', { method: 'POST', body: JSON.stringify({ src, dest_dir, overwrite }) }),
    move: (src, dest_dir, overwrite = false) =>
      request('/files/move', { method: 'POST', body: JSON.stringify({ src, dest_dir, overwrite }) }),
    applyHostsEntry: (hostname, ip) =>
      request('/files/hosts-entry', { method: 'POST', body: JSON.stringify({ hostname, ip }) }),
    // Downloads go through a one-time link (valid for a minute), so no password sits in a URL
    download: async (path) => {
      const { url } = await request('/files/download-ticket', { method: 'POST', body: JSON.stringify({ path }) })
      const a = document.createElement('a')
      a.href = url
      a.download = ''
      document.body.appendChild(a)
      a.click()
      a.remove()
    },
  },
}

// WebSocket helpers. A browser can't set headers on a WebSocket, and a URL ends up in logs, so
// the credentials travel in the Sec-WebSocket-Protocol header as "pulse.auth.<base64url json>".
function wsUrl(path, extra = {}) {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
  const qs = new URLSearchParams(extra).toString()
  return `${protocol}://${location.host}/api${path}${qs ? `?${qs}` : ''}`
}

function b64url(text) {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  bytes.forEach(b => { bin += String.fromCharCode(b) })
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function wsProtocols() {
  const creds = {}
  const key  = auth.getKey()
  const user = auth.getUser()
  const pass = auth.getPass()
  if (key)  creds.key = key
  if (user) creds.user = user.username
  if (pass) creds.pass = pass
  const list = ['pulse']
  if (Object.keys(creds).length) list.push(`pulse.auth.${b64url(JSON.stringify(creds))}`)
  return list
}

function openSocket(path, extra) {
  return new WebSocket(wsUrl(path, extra), wsProtocols())
}

export function metricsSocket(onMessage) {
  let ws = null
  let closed = false
  let timer = null

  function connect() {
    if (closed) return
    ws = openSocket('/metrics/ws')
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data))
      } catch {}
    }
    ws.onclose = () => {
      if (!closed) {
        timer = setTimeout(connect, 3000)
      }
    }
    ws.onerror = () => {
      try { ws.close() } catch {}
    }
  }

  connect()

  return {
    close() {
      closed = true
      if (timer) clearTimeout(timer)
      if (ws) {
        ws.onclose = null
        ws.onerror = null
        try { ws.close() } catch {}
      }
    },
  }
}

export function logsSocket(containerId, onMessage, onClose) {
  const ws = openSocket(`/logs/ws/${encodeURIComponent(containerId)}`)
  ws.onmessage = (e) => onMessage(e.data)
  if (onClose) {
    ws.onclose = () => onClose()
    ws.onerror = () => onClose()
  }
  return ws
}

// cwd: optional folder for the shell to start in ("Abrir terminal aqui")
export function terminalSocket(cwd) {
  return openSocket('/terminal/ws', cwd ? { cwd } : {})
}

export function containerTerminalSocket(containerId) {
  return openSocket(`/terminal/ws/${encodeURIComponent(containerId)}`)
}
