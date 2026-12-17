import { useEffect, useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, metricsSocket } from '../api'
import { memCache, bust } from '../cache'
import { auth } from '../auth'
import AboutPanel from './About'
import {
  Play, Square, RotateCw, ExternalLink, X, Image, Upload, HardDrive,
  Layers, LayoutList, Eye, SlidersHorizontal, Check, Loader2, AlertCircle, Trash2, Info,
} from 'lucide-react'

function greeting() {
  const h = new Date().getHours()
  if (h < 12) return 'Bom dia'
  if (h < 18) return 'Boa tarde'
  return 'Boa noite'
}

function fmt(bytes) {
  if (!bytes) return '0 B'
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1)} TB`
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  return `${(bytes / 1e6).toFixed(0)} MB`
}

const iconMap = {
  plex: '🎬', nginx: '🌐', portainer: '🐳', jellyfin: '🎵',
  nextcloud: '☁️', sonarr: '📺', radarr: '🎥', prowlarr: '🔍',
  filebrowser: '📁', 'uptime-kuma': '📊', adguard: '🛡️',
  transmission: '⬇️', ghost: '👻', watchtower: '🔭',
  retrocloud: '🕹️', novelreader: '📖', gopeed: '⚡', retroarch: '🎮',
  emulatorjs: '🕹️', redis: '🗃️', postgres: '🗄️', mysql: '🗄️',
  'home-assistant': '🏠', homeassistant: '🏠', grafana: '📊',
  tailscale: '🔒', pihole: '🚫', vaultwarden: '🔑', bitwarden: '🔑',
  gitea: '🐙', wireguard: '🛡️', caddy: '🌐', traefik: '⚖️',
  syncthing: '🔄', immich: '📷', audiobookshelf: '🎧',
}

function groupIcon(name) {
  const lower = (name || '').toLowerCase()
  const key = Object.keys(iconMap).find(k => lower.includes(k))
  return iconMap[key] || '📦'
}

function buildWebUiUrl({ scheme = 'http', port, path = '/', ports = {} }) {
  let targetPort = port
  if (!targetPort) {
    const portEntry = Object.entries(ports)[0]
    targetPort = portEntry ? portEntry[1]?.[0] : null
  }
  if (!targetPort) return null
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${scheme}://${location.hostname}:${targetPort}${cleanPath}`
}

function TileArtwork({ iconUrl, fallbackName, sizeClass = 'w-10 h-10' }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [iconUrl])

  if (iconUrl && !failed) {
    return (
      <img
        src={iconUrl}
        alt={fallbackName}
        className={`${sizeClass} object-contain rounded-xl`}
        onError={() => setFailed(true)}
      />
    )
  }
  return <span>{groupIcon(fallbackName)}</span>
}

// ─── storage modal (disks only) ───────────────────────────────────────────────
function StorageModal({ onClose }) {
  const [disks, setDisks] = useState([])
  const [loading, setLoading] = useState(true)
  const navigate = useNavigate()

  useEffect(() => {
    api.storage.info()
      .then(d => setDisks(d.disks || []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  function openDisk(mountpoint) {
    onClose()
    navigate('/storage', { state: { browsePath: mountpoint } })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-2xl w-full max-w-md shadow-2xl"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2d3e]">
          <div className="flex items-center gap-2">
            <HardDrive size={16} className="text-indigo-400" />
            <p className="text-sm font-semibold text-white">Armazenamento</p>
          </div>
          <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={16} /></button>
        </div>
        <div className="p-5 space-y-3">
          {loading ? (
            <p className="text-center text-[#64748b] py-8">Carregando...</p>
          ) : disks.length === 0 ? (
            <p className="text-center text-[#64748b] py-8">Nenhum disco encontrado</p>
          ) : disks.map((disk, i) => (
            <div key={i} onClick={() => openDisk(disk.mountpoint)}
              className="bg-[#0f1117] border border-[#2a2d3e] rounded-xl p-4 cursor-pointer hover:border-indigo-400/40 hover:bg-indigo-500/5 transition-all group">
              <div className="flex items-center justify-between mb-1">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-white">{disk.mountpoint}</p>
                    <span className="text-[10px] text-indigo-400 opacity-0 group-hover:opacity-100 transition-opacity">Explorar →</span>
                  </div>
                  <p className="text-xs text-[#64748b]">{disk.device} · {disk.fstype}</p>
                </div>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                  disk.percent > 85 ? 'bg-red-500/10 text-red-400' :
                  disk.percent > 70 ? 'bg-yellow-500/10 text-yellow-400' :
                  'bg-indigo-500/10 text-indigo-400'
                }`}>{disk.percent}%</span>
              </div>
              <div className="w-full bg-[#2a2d3e] rounded-full h-1.5 mt-2">
                <div className={`h-1.5 rounded-full transition-all ${
                  disk.percent > 85 ? 'bg-red-500' : disk.percent > 70 ? 'bg-yellow-500' : 'bg-indigo-500'
                }`} style={{ width: `${Math.min(disk.percent, 100)}%` }} />
              </div>
              <div className="flex justify-between mt-2 text-xs text-[#64748b]">
                <span>{fmt(disk.used)} usado</span>
                <span>{fmt(disk.free)} livre</span>
                <span>{fmt(disk.total)} total</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ─── wallpaper settings panel ─────────────────────────────────────────────────
const GRADIENT_PRESETS = [
  { label: 'Padrão', value: '' },
  { label: 'Azul escuro', value: 'linear-gradient(135deg,#0f0c29,#302b63,#24243e)' },
  { label: 'Índigo', value: 'linear-gradient(135deg,#1a1a2e,#16213e,#0f3460)' },
  { label: 'Verde', value: 'linear-gradient(135deg,#0a3d0a,#1a4a1a,#0f2a0f)' },
  { label: 'Roxo', value: 'linear-gradient(135deg,#2d1b69,#1a0a3e,#0f0520)' },
  { label: 'Crepúsculo', value: 'linear-gradient(135deg,#1a0533,#2d0d43,#0a1628)' },
]

const IMAGE_PRESETS = [
  { label: 'Nebulosa', url: 'https://images6.alphacoders.com/109/thumb-1920-1096452.jpg' },
  { label: 'Floresta', url: 'https://th.bing.com/th/id/R.c4948d8a07e11b9c9b01a274a515adb1?rik=PmbX6HqLAhE83A&pid=ImgRaw&r=0' },
  { label: 'Pôr do sol', url: 'https://www.xtrafondos.com/wallpapers/pinos-y-montanas-al-atardecer-5146.jpg' },
  { label: 'Paisagem', url: 'https://images8.alphacoders.com/984/thumb-1920-984617.jpg' },
]

function WallpaperPanel({ onClose }) {
  const [url, setUrl] = useState(localStorage.getItem('pulse_wallpaper_url') || '')
  const [preset, setPreset] = useState(localStorage.getItem('pulse_wallpaper_preset') || '')
  const [nickName, setNickName] = useState(localStorage.getItem('pulse_display_name') || auth.getUser()?.display_name || '')
  const [err, setErr] = useState('')
  const fileRef = useRef(null)

  function apply() {
    setErr('')
    try {
      localStorage.setItem('pulse_wallpaper_url', url)
      localStorage.setItem('pulse_wallpaper_preset', preset)
      if (nickName.trim()) localStorage.setItem('pulse_display_name', nickName.trim())
      else localStorage.removeItem('pulse_display_name')
    } catch {
      setErr('Imagem muito grande para o navegador. Escolha uma imagem menor ou use URL.')
      return
    }
    window.dispatchEvent(new Event('wallpaper-change'))
    const user = auth.getUser()
    if (user) {
      api.users.savePreferences({
        display_name: nickName.trim(),
        wallpaper_url: url.startsWith('data:') ? '' : url,
        wallpaper_preset: preset,
      }).catch(() => {})
    }
    onClose()
  }

  function clear() {
    localStorage.removeItem('pulse_wallpaper_url')
    localStorage.removeItem('pulse_wallpaper_preset')
    window.dispatchEvent(new Event('wallpaper-change'))
    if (auth.getUser()) {
      api.users.savePreferences({ wallpaper_url: '', wallpaper_preset: '' }).catch(() => {})
    }
    onClose()
  }

  function pickImagePreset(imgUrl) {
    setUrl(imgUrl)
    setPreset('')
  }

  function handleFileUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => {
      setUrl(ev.target.result)
      setPreset('')
    }
    reader.readAsDataURL(file)
  }

  return (
    <div className="absolute top-12 right-0 z-50 w-80 bg-[#1a1d27]/95 backdrop-blur-md border border-[#2a2d3e] rounded-2xl p-4 shadow-2xl space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-white">Aparência</p>
        <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={14} /></button>
      </div>

      <div>
        <p className="text-xs text-[#64748b] mb-2">Fotos</p>
        <div className="grid grid-cols-4 gap-2">
          {IMAGE_PRESETS.map(p => (
            <button key={p.url} onClick={() => pickImagePreset(p.url)} title={p.label}
              className={`h-14 rounded-xl overflow-hidden border-2 transition-all ${url === p.url ? 'border-indigo-400 scale-105' : 'border-transparent opacity-80 hover:opacity-100'}`}
              style={{ backgroundImage: `url(${p.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }}
            />
          ))}
        </div>
      </div>

      <div>
        <p className="text-xs text-[#64748b] mb-2">Gradientes</p>
        <div className="grid grid-cols-3 gap-2">
          {GRADIENT_PRESETS.map(p => (
            <button key={p.value} onClick={() => { setPreset(p.value); setUrl('') }}
              className={`h-10 rounded-lg text-[10px] text-white border transition-all ${preset === p.value && !url ? 'border-indigo-400' : 'border-[#2a2d3e]'}`}
              style={{ background: p.value || '#0f1117' }}>
              {!p.value && <span className="text-[#64748b]">Padrão</span>}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="text-xs text-[#64748b] mb-1">URL personalizada</p>
        <input value={url.startsWith('data:') ? '' : url}
          onChange={e => { setUrl(e.target.value); setPreset('') }}
          placeholder="https://..."
          className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2" />
      </div>

      <div>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFileUpload} />
        <button onClick={() => fileRef.current?.click()}
          className={`w-full flex items-center justify-center gap-2 py-2 rounded-lg border text-xs transition-all ${url.startsWith('data:') ? 'border-indigo-400 text-indigo-300 bg-indigo-500/10' : 'border-[#2a2d3e] text-[#64748b] hover:text-white hover:border-white/20'}`}>
          <Upload size={12} />
          {url.startsWith('data:') ? 'Imagem do PC selecionada ✓' : 'Enviar do computador'}
        </button>
      </div>

      <div>
        <p className="text-xs text-[#64748b] mb-1">Seu nome (saudação)</p>
        <input value={nickName} onChange={e => setNickName(e.target.value)}
          placeholder="Ex: João"
          className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2" />
      </div>

      {err && <p className="text-xs text-red-400">{err}</p>}

      <div className="flex gap-2">
        <button onClick={clear} className="flex-1 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg text-xs hover:text-white">Limpar</button>
        <button onClick={apply} className="flex-1 py-2 bg-[#6366f1] text-white rounded-lg text-xs hover:bg-[#4f46e5]">Aplicar</button>
      </div>
    </div>
  )
}

// ─── installing / failed tile ─────────────────────────────────────────────────
function InstallingTile({ item, hasWallpaper, onDismiss }) {
  const isErr = item.status === 'error'
  return (
    <div className={`relative border rounded-2xl p-4 flex flex-col items-center justify-center gap-2.5 w-[120px] h-[148px] flex-shrink-0 ${!isErr ? 'animate-pulse' : ''} ${hasWallpaper ? 'bg-black/30 backdrop-blur-md border-indigo-400/30' : 'bg-[#1a1d27] border-[#2a2d3e]'}`}>
      {isErr && item.app_id && (
        <button
          onClick={() => onDismiss(item.app_id)}
          title="Remover instalação com erro"
          className="absolute top-2 right-2 p-1 text-red-400/70 hover:text-red-300 rounded-md"
        >
          <Trash2 size={12} />
        </button>
      )}
      <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center text-3xl shadow-inner relative">
        <div className="opacity-40">
          <TileArtwork iconUrl={item.icon_url} fallbackName={item.display_name || item.name} />
        </div>
        <div className="absolute inset-0 flex items-center justify-center">
          {isErr ? <AlertCircle size={24} className="text-red-400" /> : <Loader2 size={24} className="text-indigo-400 animate-spin" />}
        </div>
      </div>
      <div className="text-center px-1 w-full">
        <p className="text-xs font-semibold text-white truncate w-full">{item.display_name || item.name}</p>
        <p className={`text-[10px] mt-0.5 font-bold ${isErr ? 'text-red-400' : 'text-indigo-400'}`}>
          {isErr ? 'ERRO' : 'BAIXANDO...'}
        </p>
      </div>
      {!isErr ? (
        <div className="w-full bg-white/10 rounded-full h-1 overflow-hidden mt-0.5">
          <div className="h-full bg-indigo-500 animate-[loading_1.5s_ease-in-out_infinite]" style={{ width: '40%' }} />
        </div>
      ) : (
        <button onClick={() => alert(item.error || 'Falha na instalação')} className="text-[9px] text-red-400/80 hover:underline">
          Ver erro
        </button>
      )}
    </div>
  )
}

function GroupTile({ group, onStart, onStop, onRestart, onDismissPending, busy, hasWallpaper }) {
  if (group.is_pending) return <InstallingTile item={group} hasWallpaper={hasWallpaper} onDismiss={onDismissPending} />
  const running = group.status === 'running'
  const partial = group.status === 'partial'
  const navigate = useNavigate()

  const webUrl = buildWebUiUrl({
    scheme: group.webui_scheme || 'http',
    port: group.webui_port,
    path: group.webui_path || '/',
    ports: group.ports || {},
  })

  const statusColor = running
    ? 'bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]'
    : partial ? 'bg-yellow-400 shadow-[0_0_6px_rgba(251,191,36,0.6)]'
      : 'bg-[#475569]'

  const borderColor = running || partial
    ? 'border-[#2a2d3e] hover:border-[#6366f1]/40'
    : 'border-[#2a2d3e]/50 opacity-60'

  return (
    <div className={`group relative bg-[#1a1d27]/80 backdrop-blur-sm border rounded-2xl p-4 flex flex-col items-center gap-3 transition-all w-[120px] h-[148px] flex-shrink-0 ${borderColor}`}>
      <div className={`absolute top-3 right-3 w-2 h-2 rounded-full ${statusColor}`} />

      {webUrl && (running || partial) ? (
        <a href={webUrl} target="_blank" rel="noreferrer"
          onClick={e => e.stopPropagation()}
          className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center text-3xl shadow-inner hover:from-[#6366f1]/20 hover:scale-105 transition-all overflow-hidden">
          <TileArtwork iconUrl={group.icon_url} fallbackName={group.display_name || group.name} />
        </a>
      ) : (
        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center text-3xl shadow-inner overflow-hidden">
          <TileArtwork iconUrl={group.icon_url} fallbackName={group.display_name || group.name} />
        </div>
      )}

      <div className="text-center">
        <p className="text-xs font-semibold text-white leading-tight truncate max-w-[90px]">{group.display_name || group.name}</p>
        <p className={`text-[10px] mt-0.5 ${running ? 'text-green-400' : partial ? 'text-yellow-400' : 'text-[#64748b]'}`}>
          {running ? 'rodando' : partial
            ? `${group.containers.filter(c => c.status === 'running').length}/${group.containers.length}`
            : 'parado'}
        </p>
        {group.source === 'compose' && group.containers.length > 1 && (
          <p className="text-[9px] text-[#475569] mt-0.5">{group.containers.length} serviços</p>
        )}
      </div>

      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        {!running ? (
          <button onClick={e => { e.stopPropagation(); onStart(group.id) }} disabled={busy}
            className="p-1 rounded-lg bg-green-500/20 text-green-400 hover:bg-green-500/30 disabled:opacity-40">
            <Play size={11} />
          </button>
        ) : !group.is_core ? (
          <button onClick={e => { e.stopPropagation(); onStop(group.id) }} disabled={busy}
            className="p-1 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 disabled:opacity-40">
            <Square size={11} />
          </button>
        ) : null}
        {!group.is_core && (
          <button onClick={e => { e.stopPropagation(); onRestart(group.id) }} disabled={busy}
            className="p-1 rounded-lg bg-yellow-500/20 text-yellow-400 hover:bg-yellow-500/30 disabled:opacity-40">
            <RotateCw size={11} />
          </button>
        )}
        <button onClick={e => { e.stopPropagation(); navigate('/containers', { state: { group: group.id } }) }}
          className="p-1 rounded-lg bg-[#6366f1]/20 text-indigo-400 hover:bg-[#6366f1]/30" title="Ver containers">
          <ExternalLink size={11} />
        </button>
      </div>
    </div>
  )
}

// ─── container tile (ungrouped mode) ──────────────────────────────────────────
function ContainerTile({ container, projectName, onStart, onStop, onRestart, onDismissPending, busy, hasWallpaper }) {
  if (container.is_pending) return <InstallingTile item={container} hasWallpaper={hasWallpaper} onDismiss={onDismissPending} />
  const running = container.status === 'running'
  const navigate = useNavigate()
  const labels = container.labels || {}
  const isCore = labels['pulse.core'] === 'true' || container.name === 'pulse_backend'

  const webUrl = buildWebUiUrl({
    scheme: labels['pulse.webui_scheme'] || 'http',
    port: labels['pulse.webui_port'],
    path: labels['pulse.webui_path'] || '/',
    ports: container.ports || {},
  })

  const statusColor = running
    ? 'bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]'
    : 'bg-[#475569]'

  const borderColor = running
    ? 'border-[#2a2d3e] hover:border-[#6366f1]/40'
    : 'border-[#2a2d3e]/50 opacity-60'

  const displayName = labels['pulse.display_name'] || container.name.replace(/^pulse_/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
  const iconUrl = labels['pulse.icon'] || ''

  return (
    <div className={`group relative bg-[#1a1d27]/80 backdrop-blur-sm border rounded-2xl p-4 flex flex-col items-center gap-2 transition-all w-[120px] h-[148px] flex-shrink-0 ${borderColor}`}>
      <div className={`absolute top-3 right-3 w-2 h-2 rounded-full ${statusColor}`} />

      {webUrl && running ? (
        <a href={webUrl} target="_blank" rel="noreferrer"
          onClick={e => e.stopPropagation()}
          className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center text-2xl shadow-inner hover:from-[#6366f1]/20 hover:scale-105 transition-all overflow-hidden">
          <TileArtwork iconUrl={iconUrl} fallbackName={displayName || container.name} sizeClass="w-8 h-8" />
        </a>
      ) : (
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center text-2xl shadow-inner overflow-hidden">
          <TileArtwork iconUrl={iconUrl} fallbackName={displayName || container.name} sizeClass="w-8 h-8" />
        </div>
      )}

      <div className="text-center flex-1 flex flex-col justify-center min-w-0 w-full">
        <p className="text-[11px] font-semibold text-white leading-tight truncate max-w-[100px] mx-auto" title={container.name}>{displayName}</p>
        {projectName && (
          <p className="text-[9px] text-indigo-400/70 truncate max-w-[100px] mx-auto mt-0.5" title={projectName}>
            {projectName}
          </p>
        )}
        <p className={`text-[10px] mt-0.5 ${running ? 'text-green-400' : 'text-[#64748b]'}`}>
          {running ? 'rodando' : 'parado'}
        </p>
      </div>

      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        {!running ? (
          <button onClick={e => { e.stopPropagation(); onStart(container.id) }} disabled={busy}
            className="p-1 rounded-lg bg-green-500/20 text-green-400 hover:bg-green-500/30 disabled:opacity-40">
            <Play size={11} />
          </button>
        ) : !isCore ? (
          <button onClick={e => { e.stopPropagation(); onStop(container.id) }} disabled={busy}
            className="p-1 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 disabled:opacity-40">
            <Square size={11} />
          </button>
        ) : null}
        {!isCore && (
          <button onClick={e => { e.stopPropagation(); onRestart(container.id) }} disabled={busy}
            className="p-1 rounded-lg bg-yellow-500/20 text-yellow-400 hover:bg-yellow-500/30 disabled:opacity-40">
            <RotateCw size={11} />
          </button>
        )}
        <button onClick={e => { e.stopPropagation(); navigate('/containers', { state: { highlight: container.id } }) }}
          className="p-1 rounded-lg bg-[#6366f1]/20 text-indigo-400 hover:bg-[#6366f1]/30" title="Ver container">
          <ExternalLink size={11} />
        </button>
      </div>
    </div>
  )
}

// ─── visibility filter panel ──────────────────────────────────────────────────
function VisibilityPanel({ onClose, groups, hidden, setHidden }) {
  const allItems = []
  groups.forEach(g => {
    g.containers.forEach(c => {
      allItems.push({
        id: c.id,
        name: c.name,
        project: g.source === 'compose' ? g.display_name || g.name : null,
        status: c.status,
      })
    })
  })

  function persistHidden(next) {
    localStorage.setItem('pulse_dash_hidden', JSON.stringify(next))
    if (auth.getUser()) {
      api.users.savePreferences({ dash_hidden: next }).catch(() => {})
    }
  }

  function toggle(name) {
    setHidden(prev => {
      const next = prev.includes(name) ? prev.filter(x => x !== name) : [...prev, name]
      persistHidden(next)
      return next
    })
  }

  function showAll() {
    setHidden([])
    localStorage.removeItem('pulse_dash_hidden')
    if (auth.getUser()) {
      api.users.savePreferences({ dash_hidden: [] }).catch(() => {})
    }
  }

  function hideAll() {
    const names = allItems.map(i => i.name)
    setHidden(names)
    persistHidden(names)
  }

  return (
    <div className="absolute top-12 right-0 z-50 w-72 bg-[#1a1d27]/95 backdrop-blur-md border border-[#2a2d3e] rounded-2xl shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[#2a2d3e]">
        <div className="flex items-center gap-2">
          <Eye size={14} className="text-indigo-400" />
          <p className="text-xs font-semibold text-white">Visibilidade</p>
        </div>
        <button onClick={onClose} className="text-[#64748b] hover:text-white transition-colors"><X size={14} /></button>
      </div>

      <div className="flex gap-2 px-4 pt-3">
        <button onClick={showAll} className="flex-1 text-[10px] py-1.5 rounded-lg bg-[#2a2d3e] text-[#94a3b8] hover:text-white transition-colors">Mostrar todos</button>
        <button onClick={hideAll} className="flex-1 text-[10px] py-1.5 rounded-lg bg-[#2a2d3e] text-[#94a3b8] hover:text-white transition-colors">Ocultar todos</button>
      </div>

      <div className="p-2 max-h-[320px] overflow-y-auto" style={{ scrollbarWidth: 'thin', scrollbarColor: '#2a2d3e transparent' }}>
        {allItems.map(item => {
          const isHidden = hidden.includes(item.name)
          return (
            <button key={item.id} onClick={() => toggle(item.name)}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-left transition-all ${isHidden ? 'opacity-40 hover:opacity-70' : 'hover:bg-white/5'}`}>
              <div className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 transition-all ${isHidden ? 'bg-[#2a2d3e] border border-[#475569]' : 'bg-indigo-500 border border-indigo-400'}`}>
                {!isHidden && <Check size={10} className="text-white" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-white truncate">{item.name}</p>
                {item.project && <p className="text-[9px] text-indigo-400/60 truncate">{item.project}</p>}
              </div>
              <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${item.status === 'running' ? 'bg-green-400' : 'bg-[#475569]'}`} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ─── main ─────────────────────────────────────────────────────────────────────
function getWallpaper() {
  const url = localStorage.getItem('pulse_wallpaper_url') || ''
  const preset = localStorage.getItem('pulse_wallpaper_preset') || ''
  if (url) return { backgroundImage: `url(${url})`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }
  if (preset) return { background: preset }
  return {}
}

function getDisplayName() {
  const local = localStorage.getItem('pulse_display_name')
  if (local) return local
  return auth.getUser()?.display_name || ''
}

export default function Dashboard({ isVisible = true }) {
  const [groups, setGroups] = useState([])
  const [metrics, setMetrics] = useState(null)
  const [busy, setBusy] = useState({})
  const [wallpaper, setWallpaper] = useState(getWallpaper)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [storageOpen, setStorageOpen] = useState(false)
  const [viewMode, setViewMode] = useState(() => localStorage.getItem('pulse_dash_view') || 'grouped')
  const [hidden, setHidden] = useState(() => {
    try { return JSON.parse(localStorage.getItem('pulse_dash_hidden') || '[]') } catch { return [] }
  })
  const [filterOpen, setFilterOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const settingsRef = useRef(null)
  const aboutRef = useRef(null)
  const filterRef = useRef(null)
  const navigate = useNavigate()

  useEffect(() => {
    function handler() { setWallpaper(getWallpaper()) }
    window.addEventListener('wallpaper-change', handler)
    return () => window.removeEventListener('wallpaper-change', handler)
  }, [])

  // Close filter & settings panels on outside click
  useEffect(() => {
    function handleClick(e) {
      if (filterOpen && filterRef.current && !filterRef.current.contains(e.target)) {
        setFilterOpen(false)
      }
      if (settingsOpen && settingsRef.current && !settingsRef.current.contains(e.target)) {
        setSettingsOpen(false)
      }
      if (aboutOpen && aboutRef.current && !aboutRef.current.contains(e.target)) {
        setAboutOpen(false)
      }
    }
    if (filterOpen || settingsOpen || aboutOpen) document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [filterOpen, settingsOpen, aboutOpen])

  function toggleViewMode() {
    const next = viewMode === 'grouped' ? 'ungrouped' : 'grouped'
    setViewMode(next)
    localStorage.setItem('pulse_dash_view', next)
    if (auth.getUser()) {
      api.users.savePreferences({ dash_view: next }).catch(() => {})
    }
  }

  async function loadGroups(force = false) {
    try {
      if (force) bust('dash_groups')
      const data = await memCache('dash_groups', 4000, api.groups.list)
      setGroups(data)
    } catch (e) { console.error(e) }
  }

  useEffect(() => {
    loadGroups()
    const ws = metricsSocket(setMetrics)
    const onAppsChanged = () => loadGroups(true)
    window.addEventListener('pulse-apps-changed', onAppsChanged)
    return () => {
      ws.close()
      window.removeEventListener('pulse-apps-changed', onAppsChanged)
    }
  }, [])

  // Poll faster while an app is actively installing so progress feels instant
  const hasInstalling = groups.some(g => g.is_pending && g.status === 'installing')
  useEffect(() => {
    const ms = hasInstalling ? 2500 : 10000
    const interval = setInterval(() => loadGroups(hasInstalling), ms)
    return () => clearInterval(interval)
  }, [hasInstalling])

  useEffect(() => {
    if (isVisible) loadGroups(false)
  }, [isVisible])

  async function groupAction(id, fn) {
    setBusy(b => ({ ...b, [id]: true }))
    try {
      await fn()
      bust('dash_groups', 'store_installed')
      await loadGroups(true)
    } catch (e) { alert(e.message) }
    finally { setBusy(b => ({ ...b, [id]: false })) }
  }

  async function containerAction(containerId, fn) {
    setBusy(b => ({ ...b, [containerId]: true }))
    try {
      await fn()
      bust('dash_groups', 'store_installed')
      await loadGroups(true)
    } catch (e) { alert(e.message) }
    finally { setBusy(b => ({ ...b, [containerId]: false })) }
  }

  async function dismissPendingApp(appId) {
    try {
      await api.apps.uninstall(appId, false)
      bust('dash_groups', 'store_installed')
      await loadGroups(true)
    } catch (e) { alert(e.message) }
  }

  const hasWallpaper = !!(wallpaper.backgroundImage || wallpaper.background)
  const cardClass = hasWallpaper
    ? 'bg-black/30 backdrop-blur-md border-white/10'
    : 'bg-[#1a1d27] border-[#2a2d3e]'

  // ─── Flat container list for ungrouped mode (including pending installs) ──
  const allContainers = []
  const pendingItems = []
  groups.forEach(g => {
    if (g.is_pending) {
      pendingItems.push(g)
      return
    }
    g.containers.forEach(c => {
      allContainers.push({
        ...c,
        projectName: g.source === 'compose' ? (g.display_name || g.name) : null,
        groupId: g.id,
      })
    })
  })
  const visibleContainers = allContainers.filter(c => !hidden.includes(c.name))
  const runningContainers = [...pendingItems, ...visibleContainers.filter(c => c.status === 'running')]
  const stoppedContainers = visibleContainers.filter(c => c.status !== 'running')

  // ─── Grouped mode filters (recompute status from visible containers) ──────
  const filteredGroups = groups.map(g => {
    if (g.is_pending) return g
    const visibleCs = g.containers.filter(c => !hidden.includes(c.name))
    if (visibleCs.length === 0) return null
    const statuses = visibleCs.map(c => c.status)
    const status = statuses.every(s => s === 'running')
      ? 'running'
      : statuses.some(s => s === 'running')
        ? 'partial'
        : 'stopped'
    return { ...g, containers: visibleCs, status }
  }).filter(Boolean)

  const runningGroups = filteredGroups.filter(g => g.is_pending || g.status === 'running' || g.status === 'partial')
  const stoppedGroups = filteredGroups.filter(g => !g.is_pending && g.status === 'stopped')

  return (
    <div className="min-h-full relative">
      {storageOpen && <StorageModal onClose={() => setStorageOpen(false)} />}

      <div className="relative z-10 p-8 pb-28 space-y-8">
        {/* Header row */}
        <div className="flex items-start justify-between pt-4">
          <p className="text-3xl font-bold text-white drop-shadow">
            {greeting()}{getDisplayName() ? `, ${getDisplayName()}` : ''}.
          </p>
          <div className="flex items-center gap-2">
            <button onClick={toggleViewMode}
              className="p-2 rounded-xl transition-colors bg-black/20 backdrop-blur-sm text-[#94a3b8] hover:text-white"
              title={viewMode === 'grouped' ? 'Desagrupar containers' : 'Agrupar containers'}>
              {viewMode === 'grouped' ? <LayoutList size={16} /> : <Layers size={16} />}
            </button>

            <div className="relative" ref={filterRef}>
              <button onClick={() => { setFilterOpen(o => !o); setSettingsOpen(false); setAboutOpen(false) }}
                className={`p-2 rounded-xl transition-colors ${filterOpen ? 'bg-[#6366f1] text-white' : 'bg-black/20 backdrop-blur-sm text-[#94a3b8] hover:text-white'}`}
                title="Filtrar itens">
                <SlidersHorizontal size={16} />
                {(() => {
                  const actualHiddenCount = allContainers.filter(c => hidden.includes(c.name)).length
                  if (actualHiddenCount === 0) return null
                  return (
                    <span className="absolute -top-1.5 -right-1.5 h-4 min-w-[16px] px-1 bg-white/10 backdrop-blur-md border border-white/20 rounded-full text-[9px] text-white/90 flex items-center justify-center font-bold shadow-lg">
                      {actualHiddenCount}
                    </span>
                  )
                })()}
              </button>
              {filterOpen && <VisibilityPanel onClose={() => setFilterOpen(false)} groups={groups} hidden={hidden} setHidden={setHidden} />}
            </div>

            <div className="relative" ref={settingsRef}>
              <button onClick={() => { setSettingsOpen(o => !o); setFilterOpen(false); setAboutOpen(false) }}
                className={`p-2 rounded-xl transition-colors ${settingsOpen ? 'bg-[#6366f1] text-white' : 'bg-black/20 backdrop-blur-sm text-[#94a3b8] hover:text-white'}`}
                title="Aparência">
                <Image size={16} />
              </button>
              {settingsOpen && <WallpaperPanel onClose={() => setSettingsOpen(false)} />}
            </div>

            <div className="relative" ref={aboutRef}>
              <button onClick={() => { setAboutOpen(o => !o); setFilterOpen(false); setSettingsOpen(false) }}
                className={`p-2 rounded-xl transition-colors ${aboutOpen ? 'bg-[#6366f1] text-white' : 'bg-black/20 backdrop-blur-sm text-[#94a3b8] hover:text-white'}`}
                title="Sobre">
                <Info size={16} />
              </button>
              {aboutOpen && <AboutPanel onClose={() => setAboutOpen(false)} />}
            </div>
          </div>
        </div>

        <style>{`
          @keyframes loading {
            0% { transform: translateX(-100%); }
            50% { transform: translateX(0%); }
            100% { transform: translateX(100%); }
          }
        `}</style>

        {/* Widgets */}
        {metrics && (
          <div className="flex justify-center gap-4 flex-wrap">
            <div className={`border rounded-2xl px-6 py-4 flex flex-col gap-1 min-w-[150px] ${cardClass}`}>
              <p className="text-xs text-[#64748b] font-medium uppercase tracking-wider">Armazenamento</p>
              <p className="text-2xl font-bold text-white">{fmt(metrics.disk.used)}</p>
              <p className="text-xs text-[#64748b]">de {fmt(metrics.disk.total)}</p>
              <div className="w-full bg-white/10 rounded-full h-1.5 mt-2">
                <div className={`h-1.5 rounded-full ${metrics.disk.percent > 85 ? 'bg-red-500' : metrics.disk.percent > 70 ? 'bg-yellow-500' : 'bg-indigo-500'}`}
                  style={{ width: `${Math.min(metrics.disk.percent, 100)}%` }} />
              </div>
            </div>

            <div className={`border rounded-2xl px-6 py-4 flex items-center gap-6 ${cardClass}`}>
              {Object.keys(metrics.temperatures || {}).length > 0 && (
                <div className="flex flex-col items-center gap-1">
                  <span className="text-2xl">🌡️</span>
                  <p className="text-xs text-[#64748b]">Temp</p>
                  <p className={`text-sm font-bold ${Object.values(metrics.temperatures)[0] > 80 ? 'text-red-400' : Object.values(metrics.temperatures)[0] > 70 ? 'text-yellow-400' : 'text-white'}`}>
                    {Object.values(metrics.temperatures)[0]}°C
                  </p>
                </div>
              )}
              <div className="flex flex-col items-center gap-1">
                <span className="text-2xl">⚡</span>
                <p className="text-xs text-[#64748b]">CPU</p>
                <p className="text-sm font-bold text-white">{metrics.cpu.percent}%</p>
              </div>
              <div className="flex flex-col items-center gap-1">
                <span className="text-2xl">🧠</span>
                <p className="text-xs text-[#64748b]">Memória</p>
                <p className="text-sm font-bold text-white">{metrics.memory.percent}%</p>
              </div>
              <div className="flex flex-col items-center gap-1">
                <span className="text-2xl">💾</span>
                <p className="text-xs text-[#64748b]">Disco</p>
                <p className="text-sm font-bold text-white">{metrics.disk.percent}%</p>
              </div>
            </div>

            <div className={`border rounded-2xl px-6 py-4 flex flex-col gap-1 min-w-[150px] ${cardClass}`}>
              <p className="text-xs text-[#64748b] font-medium uppercase tracking-wider">Memória</p>
              <p className="text-2xl font-bold text-white">{fmt(metrics.memory.used)}</p>
              <p className="text-xs text-[#64748b]">de {fmt(metrics.memory.total)}</p>
              <div className="w-full bg-white/10 rounded-full h-1.5 mt-2">
                <div className={`h-1.5 rounded-full ${metrics.memory.percent > 90 ? 'bg-red-500' : metrics.memory.percent > 75 ? 'bg-yellow-500' : 'bg-indigo-500'}`}
                  style={{ width: `${Math.min(metrics.memory.percent, 100)}%` }} />
              </div>
            </div>
          </div>
        )}

        {/* Fixed tiles + running apps */}
        <div className="flex flex-wrap gap-4">
          <div onClick={() => setStorageOpen(true)}
            className={`w-[120px] h-[148px] flex-shrink-0 border rounded-2xl p-4 flex flex-col items-center gap-3 cursor-pointer transition-all hover:border-indigo-400/40 ${hasWallpaper ? 'bg-black/30 backdrop-blur-md border-white/10' : 'bg-[#1a1d27] border-[#2a2d3e]'}`}>
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border border-indigo-400/20 flex items-center justify-center">
              <HardDrive size={26} className="text-indigo-400" />
            </div>
            <div className="text-center">
              <p className="text-xs font-semibold text-white leading-tight">Arquivos</p>
              <p className="text-[10px] mt-0.5 text-indigo-400">armazenamento</p>
            </div>
          </div>

          {viewMode === 'grouped' && runningGroups.map(g => (
            <GroupTile key={g.id} group={g} busy={busy[g.id]} hasWallpaper={hasWallpaper}
              onStart={id => groupAction(id, () => api.groups.start(id))}
              onStop={id => groupAction(id, () => api.groups.stop(id))}
              onRestart={id => groupAction(id, () => api.groups.restart(id))}
              onDismissPending={dismissPendingApp}
            />
          ))}

          {viewMode === 'ungrouped' && runningContainers.map(c => (
            <ContainerTile key={c.id} container={c} projectName={c.projectName} busy={busy[c.id]} hasWallpaper={hasWallpaper}
              onStart={id => containerAction(id, () => api.containers.start(id))}
              onStop={id => containerAction(id, () => api.containers.stop(id))}
              onRestart={id => containerAction(id, () => api.containers.restart(id))}
              onDismissPending={dismissPendingApp}
            />
          ))}

          <div onClick={() => navigate('/store')}
            className={`w-[120px] h-[148px] flex-shrink-0 border border-dashed rounded-2xl p-4 flex flex-col items-center justify-center gap-3 cursor-pointer hover:border-[#6366f1]/50 transition-all ${hasWallpaper ? 'bg-black/20 backdrop-blur-sm border-white/20' : 'bg-[#1a1d27] border-[#2a2d3e]'}`}>
            <div className="w-14 h-14 rounded-2xl border-2 border-dashed border-[#2a2d3e] flex items-center justify-center text-[#64748b] text-2xl">+</div>
            <p className="text-[10px] text-[#64748b] text-center">Instalar app</p>
          </div>
        </div>

        {/* Stopped */}
        {viewMode === 'grouped' && stoppedGroups.length > 0 && (
          <div>
            <p className="text-xs text-[#64748b]/80 uppercase tracking-wider mb-3 font-medium drop-shadow">Parados</p>
            <div className="flex flex-wrap gap-3">
              {stoppedGroups.map(g => (
                <GroupTile key={g.id} group={g} busy={busy[g.id]} hasWallpaper={hasWallpaper}
                  onStart={id => groupAction(id, () => api.groups.start(id))}
                  onStop={id => groupAction(id, () => api.groups.stop(id))}
                  onRestart={id => groupAction(id, () => api.groups.restart(id))}
                  onDismissPending={dismissPendingApp}
                />
              ))}
            </div>
          </div>
        )}

        {viewMode === 'ungrouped' && stoppedContainers.length > 0 && (
          <div>
            <p className="text-xs text-[#64748b]/80 uppercase tracking-wider mb-3 font-medium drop-shadow">Parados</p>
            <div className="flex flex-wrap gap-3">
              {stoppedContainers.map(c => (
                <ContainerTile key={c.id} container={c} projectName={c.projectName} busy={busy[c.id]} hasWallpaper={hasWallpaper}
                  onStart={id => containerAction(id, () => api.containers.start(id))}
                  onStop={id => containerAction(id, () => api.containers.stop(id))}
                  onRestart={id => containerAction(id, () => api.containers.restart(id))}
                  onDismissPending={dismissPendingApp}
                />
              ))}
            </div>
          </div>
        )}

        {groups.length === 0 && (
          <div className="text-center py-20">
            <p className="text-5xl mb-4">📦</p>
            <p className="text-sm text-[#94a3b8]">Nenhum container encontrado</p>
          </div>
        )}
      </div>
    </div>
  )
}
