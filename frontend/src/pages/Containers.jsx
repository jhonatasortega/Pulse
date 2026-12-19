import { useEffect, useState, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { api, logsSocket, containerTerminalSocket } from '../api'
import { bust } from '../cache'
import { auth } from '../auth'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  Play, Square, RotateCw, Trash2, FileText, RefreshCw, X,
  ChevronDown, ChevronRight, Settings, Layers, TerminalSquare, Globe, Copy, Check, Loader2, AlertCircle,
  Folder, FolderOpen, ArrowUp, Network, Image as ImageIcon, Upload,
} from 'lucide-react'
import { confirmAction, showError } from '../components/Feedback'

// ─── DNS setup wizard ─────────────────────────────────────────────────────────
function DnsSetupModal({ onClose }) {
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [log, setLog] = useState('')
  const [err, setErr] = useState('')

  async function load() {
    setLoading(true)
    try { setStatus(await api.dns.status()) }
    catch (e) { setErr(e.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [])

  async function run(step, fn) {
    setBusy(step); setErr(''); setLog('')
    try {
      await fn()
      setLog(`${step} concluído`)
      await load()
    } catch (e) {
      setErr(e.message)
    } finally {
      setBusy('')
    }
  }

  const steps = [
    {
      id: 'install',
      title: '1. Instalar dnsmasq',
      desc: 'Servidor DNS leve que serve os nomes para toda a rede local.',
      done: status?.installed,
      action: () => run('install', api.dns.install),
      label: 'Instalar',
    },
    {
      id: 'configure',
      title: '2. Configurar',
      desc: 'Define o dnsmasq para ler o /etc/hosts do Pi e propagar os nomes .local para a rede.',
      done: status?.configured,
      disabled: !status?.installed,
      action: () => run('configure', api.dns.configure),
      label: 'Configurar',
    },
    {
      id: 'enable',
      title: '3. Ativar e iniciar',
      desc: 'Habilita o serviço para iniciar automaticamente e o coloca em execução.',
      done: status?.running,
      disabled: !status?.configured,
      action: () => run('enable', api.dns.enable),
      label: status?.running ? 'Reiniciar' : 'Ativar',
    },
    {
      id: 'router',
      title: '4. Apontar o DNS do roteador para o Pi',
      desc: `No painel do seu roteador, defina o DNS primário como ${location.hostname}. Assim todos os dispositivos resolverão os nomes automaticamente, sem configuração.`,
      done: false,
      isInfo: true,
    },
  ]

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-[#13151f] border border-[#2a2d3e] rounded-2xl w-full max-w-lg shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2d3e]">
          <div>
            <p className="text-sm font-semibold text-white">Configurar DNS da Rede</p>
            <p className="text-xs text-[#64748b] mt-0.5">Nomes .local acessíveis em todos os dispositivos</p>
          </div>
          <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={16} /></button>
        </div>

        <div className="p-5 space-y-3">
          {loading ? (
            <p className="text-center text-[#64748b] py-8">Verificando...</p>
          ) : steps.map(step => (
            <div key={step.id} className={`border rounded-xl p-4 transition-all ${step.done ? 'border-green-500/30 bg-green-500/5' : step.disabled ? 'border-[#2a2d3e] opacity-50' : 'border-[#2a2d3e]'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 flex-1">
                  <div className={`w-5 h-5 rounded-full flex-shrink-0 flex items-center justify-center mt-0.5 text-xs font-bold ${step.done ? 'bg-green-500/20 text-green-400' : 'bg-[#2a2d3e] text-[#64748b]'}`}>
                    {step.done ? '✓' : step.id === 'router' ? '4' : ''}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-white">{step.title}</p>
                    <p className="text-xs text-[#64748b] mt-0.5">{step.desc}</p>
                  </div>
                </div>
                {!step.isInfo && !step.done && (
                  <button
                    onClick={step.action}
                    disabled={!!busy || step.disabled}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs rounded-lg disabled:opacity-40 flex-shrink-0 transition-colors">
                    {busy === step.id ? 'Aguarde...' : step.label}
                  </button>
                )}
                {!step.isInfo && step.done && step.id === 'enable' && (
                  <button
                    onClick={step.action}
                    disabled={!!busy}
                    className="px-3 py-1.5 bg-[#2a2d3e] text-[#94a3b8] hover:text-white text-xs rounded-lg disabled:opacity-40 flex-shrink-0 transition-colors">
                    {busy === step.id ? 'Aguarde...' : 'Reiniciar'}
                  </button>
                )}
              </div>
            </div>
          ))}

          {log && <p className="text-xs text-green-400 px-1">{log}</p>}
          {err && <p className="text-xs text-red-400 px-1">{err}</p>}
        </div>
      </div>
    </div>
  )
}

// ─── Status badges ─────────────────────────────────────────────────────────────
function StatusBadge({ status }) {
  const map = {
    running: 'bg-green-500/10 text-green-400 border-green-500/20',
    exited:  'bg-red-500/10 text-red-400 border-red-500/20',
    paused:  'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
    restarting: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
  }
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full border ${map[status] || 'bg-[#2a2d3e] text-[#94a3b8] border-[#3a3d4e]'}`}>
      {status}
    </span>
  )
}

function GroupBadge({ status, count }) {
  if (status === 'installing') return <span className="text-xs text-indigo-400 flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> instalando...</span>
  if (status === 'error') return <span className="text-xs text-red-400 flex items-center gap-1"><AlertCircle size={11} /> erro na instalação</span>
  if (status === 'running') return <span className="text-xs text-green-400">{count} rodando</span>
  if (status === 'partial') return <span className="text-xs text-yellow-400">parcial</span>
  return <span className="text-xs text-[#64748b]">parado</span>
}

// ─── Logs tab ──────────────────────────────────────────────────────────────────
function LogsTab({ container }) {
  const [logs, setLogs]           = useState('')
  const [streaming, setStreaming] = useState(false)
  const wsRef  = useRef(null)
  const preRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    wsRef.current?.close()
    wsRef.current = null
    setStreaming(false)
    setLogs('')
    api.containers.logs(container.id, 200)
      .then(r => { if (!cancelled) setLogs(r.logs) })
      .catch(e => { if (!cancelled) setLogs(`Erro: ${e.message}`) })
    return () => {
      cancelled = true
      if (wsRef.current) {
        wsRef.current.onclose = null
        wsRef.current.onerror = null
        wsRef.current.close()
        wsRef.current = null
      }
    }
  }, [container.id])

  useEffect(() => {
    if (preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight
  }, [logs])

  function toggleStream() {
    if (streaming) {
      if (wsRef.current) {
        wsRef.current.onclose = null
        wsRef.current.onerror = null
        wsRef.current.close()
        wsRef.current = null
      }
      setStreaming(false)
    } else {
      setLogs('')
      const ws = logsSocket(
        container.id,
        line => setLogs(p => p + line),
        () => {
          wsRef.current = null
          setStreaming(false)
        }
      )
      wsRef.current = ws
      setStreaming(true)
    }
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[#2a2d3e] flex-shrink-0">
        <span className="text-xs text-[#64748b]">últimas 200 linhas</span>
        <button onClick={toggleStream}
          className={`text-xs px-3 py-1 rounded-lg transition-colors ${streaming ? 'bg-red-500/20 text-red-400' : 'bg-[#6366f1]/20 text-indigo-400 hover:bg-[#6366f1]/30'}`}>
          {streaming ? 'Parar stream' : '▶ Stream live'}
        </button>
      </div>
      <pre ref={preRef}
        className="flex-1 overflow-auto p-4 text-xs text-[#94a3b8] font-mono leading-relaxed whitespace-pre-wrap">
        {logs || 'Sem logs disponíveis.'}
      </pre>
    </div>
  )
}

// ─── Folder picker (volumes) ───────────────────────────────────────────────────
// The file browser shows paths as seen inside the Pulse container (/host/..., /mnt, /app/data...).
// Docker needs the real path on the Pi, so each root from /files/roots carries its host_path.
function toHostPath(path, roots) {
  let best = null
  for (const r of roots) {
    const base = r.path.replace(/\/+$/, '')
    if (path === r.path || path.startsWith(base + '/')) {
      if (!best || r.path.length > best.path.length) best = r
    }
  }
  if (!best || !best.host_path) return null
  const rest = path.slice(best.path.replace(/\/+$/, '').length).replace(/^\/+/, '')
  if (!rest) return best.host_path
  return best.host_path.replace(/\/+$/, '') + '/' + rest
}

function rootLabel(path) {
  if (path === '/host') return 'Raspberry (/)'
  if (path === '/app/data') return 'Dados do Pulse'
  return path
}

// Suggest /data/<folder name> inside the container, avoiding targets already in use
function suggestTarget(hostPath, rows, skipIndex = -1) {
  const name = (hostPath.split('/').filter(Boolean).pop() || 'data')
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // "Família" -> "Familia"
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'data'
  const used = new Set(rows.filter((_, i) => i !== skipIndex).map(r => r.target.trim()))
  let target = `/data/${name}`
  for (let n = 2; used.has(target); n++) target = `/data/${name}-${n}`
  return target
}

const isReadOnlyMode = (mode) => (mode || '').split(',').includes('ro')
// Swap only the rw/ro part so other flags (e.g. rshared) survive
const withAccess = (mode, readOnly) => {
  const rest = (mode || '').split(',').filter(t => t && t !== 'ro' && t !== 'rw')
  return [readOnly ? 'ro' : 'rw', ...rest].join(',')
}

function FolderPicker({ onPick, onClose }) {
  const [roots, setRoots]     = useState([])
  const [listing, setListing] = useState(null)
  const [err, setErr]         = useState('')
  const [loading, setLoading] = useState(true)

  async function open(path) {
    setLoading(true); setErr('')
    try {
      setListing(await api.files.browse(path))
    } catch (e) {
      setErr(e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    api.files.roots()
      .then(r => {
        setRoots(r)
        const start = r.find(x => x.path === '/host' && x.host_path) || r.find(x => x.host_path)
        if (start) open(start.path)
        else setLoading(false)
      })
      .catch(e => { setErr(e.message); setLoading(false) })
  }, [])

  const pickableRoots = roots.filter(r => r.host_path)
  const hostPath = listing ? toHostPath(listing.path, roots) : null
  const dirs = (listing?.entries || []).filter(e => e.type === 'dir')

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-[#13151f] border border-[#2a2d3e] rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[80vh]"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2d3e] flex-shrink-0">
          <div>
            <p className="text-sm font-semibold text-white">Escolher pasta do Raspberry</p>
            <p className="text-xs text-[#64748b] mt-0.5">Clique numa pasta para entrar; depois use “Usar esta pasta”.</p>
          </div>
          <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={16} /></button>
        </div>

        <div className="px-5 pt-3 flex flex-wrap gap-1.5 flex-shrink-0">
          {pickableRoots.map(r => (
            <button key={r.path} onClick={() => open(r.path)}
              className={`text-xs px-2.5 py-1 rounded-lg border ${
                listing && toHostPath(listing.path, [r]) !== null
                  ? 'border-[#6366f1] text-white bg-[#6366f1]/10'
                  : 'border-[#2a2d3e] text-[#94a3b8] hover:text-white'
              }`}>
              {rootLabel(r.path)}
            </button>
          ))}
        </div>

        {listing && (
          <div className="px-5 pt-3 flex items-center gap-1 flex-wrap text-xs flex-shrink-0">
            {listing.parent && (
              <button onClick={() => open(listing.parent)} title="Subir um nível"
                className="text-[#64748b] hover:text-white mr-1"><ArrowUp size={13} /></button>
            )}
            {(listing.breadcrumb || []).map((b, i) => (
              <span key={b.path} className="flex items-center gap-1">
                {i > 0 && <ChevronRight size={11} className="text-[#475569]" />}
                <button onClick={() => open(b.path)} className="text-[#94a3b8] hover:text-white font-mono">
                  {i === 0 ? rootLabel(b.path) : b.name}
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-auto px-3 py-3 min-h-[12rem]">
          {loading ? (
            <p className="text-center text-[#64748b] text-xs py-8 flex items-center justify-center gap-2">
              <Loader2 size={13} className="animate-spin" /> Carregando...
            </p>
          ) : err ? (
            <p className="text-center text-red-400 text-xs py-8">{err}</p>
          ) : dirs.length === 0 ? (
            <p className="text-center text-[#475569] text-xs py-8">Nenhuma subpasta aqui.</p>
          ) : dirs.map(d => (
            <button key={d.path} onClick={() => open(d.path)}
              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-xs text-[#cbd5e1] hover:bg-[#1e2130]">
              <Folder size={14} className="text-indigo-400 flex-shrink-0" />
              <span className="truncate">{d.name}</span>
            </button>
          ))}
        </div>

        <div className="px-5 py-4 border-t border-[#2a2d3e] flex items-center gap-3 flex-shrink-0">
          <p className="flex-1 min-w-0 text-xs text-[#64748b]">
            No Raspberry: <span className="font-mono text-[#94a3b8] break-all">{hostPath ?? '—'}</span>
          </p>
          <button onClick={onClose} className="px-3 py-2 text-xs text-[#94a3b8] hover:text-white">Cancelar</button>
          <button onClick={() => hostPath && onPick(hostPath)} disabled={!hostPath || loading}
            className="px-3 py-2 text-xs bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">
            Usar esta pasta
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Config tab ────────────────────────────────────────────────────────────────
// ─── Networks (live: docker network connect/disconnect) ───────────────────────
function NetworksSection({ container }) {
  const [info, setInfo]         = useState(null)
  const [available, setAvailable] = useState([])
  const [choice, setChoice]     = useState('')
  const [alias, setAlias]       = useState('')
  const [busy, setBusy]         = useState(false)
  const [error, setError]       = useState('')
  const canEdit = auth.isAdmin()

  useEffect(() => {
    let cancelled = false
    setInfo(null); setError('')
    api.containers.networks(container.id)
      .then(d => { if (!cancelled) setInfo(d) })
      .catch(e => { if (!cancelled) setError(e.message) })
    if (canEdit) {
      api.system.networks()
        .then(list => { if (!cancelled) setAvailable(list.filter(n => n.name !== 'host' && n.name !== 'none')) })
        .catch(() => {})
    }
    return () => { cancelled = true }
  }, [container.id]) // eslint-disable-line

  async function run(fn) {
    setBusy(true); setError('')
    try {
      setInfo(await fn())
      bust('dash_groups', 'store_installed')
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }

  if (!info && !error) return null
  const current = new Set((info?.networks || []).map(n => n.name))
  const options = available.filter(n => !current.has(n.name))
  const editable = canEdit && info?.editable

  return (
    <div>
      <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Redes</label>
      {info && (
        <div className="space-y-1.5">
          {info.networks.map(n => (
            <div key={n.name} className="flex items-center gap-2 bg-[#0f1117] border border-[#2a2d3e] rounded-lg px-3 py-1.5">
              <Network size={13} className="text-indigo-400 flex-shrink-0" />
              <span className="text-xs text-white font-mono flex-1 truncate">{n.name}</span>
              {n.aliases?.length > 0 && (
                <span className="text-[10px] text-[#64748b] truncate max-w-[40%]" title={n.aliases.join(', ')}>
                  nome: {n.aliases.join(', ')}
                </span>
              )}
              {editable && info.networks.length > 1 && (
                <button disabled={busy} title="Sair desta rede"
                  onClick={async () => { if (await confirmAction({ title: `Tirar ${container.name} da rede ${n.name}?`, message: 'O container deixa de achar os outros dessa rede pelo nome.', confirmLabel: 'Tirar da rede', danger: true })) run(() => api.containers.disconnectNetwork(container.id, n.name)) }}
                  className="text-[#64748b] hover:text-red-400 disabled:opacity-40"><X size={13} /></button>
              )}
            </div>
          ))}
          {info.networks.length === 0 && (
            <p className="text-xs text-[#475569]">Modo de rede: {info.network_mode || '—'}</p>
          )}
        </div>
      )}
      {editable && (
        <div className="flex gap-2 mt-2">
          <select value={choice} onChange={e => setChoice(e.target.value)} disabled={busy || options.length === 0}
            className="flex-1 min-w-0 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-2 py-2 disabled:opacity-50">
            <option value="">{options.length ? 'Escolher rede…' : 'Já está em todas as redes'}</option>
            {options.map(n => <option key={n.name} value={n.name}>{n.name}{n.driver ? ` (${n.driver})` : ''}</option>)}
          </select>
          <input value={alias} onChange={e => setAlias(e.target.value)} placeholder="nome na rede (opcional)"
            className="w-40 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-2 py-2 font-mono" />
          <button disabled={busy || !choice}
            onClick={() => run(async () => {
              const r = await api.containers.connectNetwork(container.id, choice, alias.trim() ? [alias.trim()] : [])
              setChoice(''); setAlias('')
              return r
            })}
            className="px-3 py-2 text-xs bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-40">
            {busy ? <Loader2 size={13} className="animate-spin" /> : 'Entrar'}
          </button>
        </div>
      )}
      {info && !info.editable && (
        <p className="text-[11px] text-[#475569] mt-1.5">Rede host/none ou container do Pulse: não dá para trocar aqui.</p>
      )}
      {editable && (
        <p className="text-[11px] text-[#475569] mt-1.5">Vale na hora, sem recriar, e continua valendo quando o Pulse recriar ou atualizar o app.</p>
      )}
      {error && <p className="text-xs text-red-400 mt-1.5">{error}</p>}
    </div>
  )
}

// ─── Icon (any app, including ones started by compose in a terminal) ──────────
function imageFileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Não consegui ler a imagem'))
    reader.onload = () => {
      const src = reader.result
      if (file.type === 'image/svg+xml') {
        if (src.length > 140 * 1024) reject(new Error('SVG grande demais (máximo ~100 KB)'))
        else resolve(src)
        return
      }
      const img = new window.Image()
      img.onerror = () => reject(new Error('Arquivo não é uma imagem válida'))
      img.onload = () => {
        const max = 128
        const scale = Math.min(1, max / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/png'))
      }
      img.src = src
    }
    reader.readAsDataURL(file)
  })
}

function IconSection({ container, onChanged }) {
  const key = container.icon_key || container.labels?.['com.docker.compose.project'] || container.name
  const current = container.labels?.['pulse.icon'] || ''
  const [url, setUrl]       = useState(current.startsWith('data:') ? '' : current)
  const [preview, setPreview] = useState(current)
  const [busy, setBusy]     = useState(false)
  const [error, setError]   = useState('')
  const [imgErr, setImgErr] = useState(false)
  const [isCustom, setIsCustom] = useState(!!container.custom_icon)
  const fileRef = useRef(null)

  useEffect(() => { setImgErr(false) }, [preview])

  async function save(icon) {
    setBusy(true); setError('')
    try {
      await api.system.setIcon(key, icon)
      setPreview(icon)
      setIsCustom(!!icon)
      bust('dash_groups', 'store_installed')
      window.dispatchEvent(new Event('pulse-apps-changed'))
      onChanged?.()
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }

  async function onFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try { await save(await imageFileToDataUrl(file)) } catch (err) { setError(err.message) }
  }

  if (!auth.isAdmin()) return null

  return (
    <div>
      <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">
        Ícone {key !== container.name && <span className="normal-case tracking-normal text-[#475569]">(do app {key})</span>}
      </label>
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-xl bg-[#0f1117] border border-[#2a2d3e] flex items-center justify-center overflow-hidden flex-shrink-0">
          {preview && !imgErr
            ? <img src={preview} alt="" onError={() => setImgErr(true)} className="w-10 h-10 object-contain" />
            : <ImageIcon size={18} className="text-[#475569]" />}
        </div>
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…/icone.png"
          className="flex-1 min-w-0 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2" />
        <button disabled={busy || !url.trim()} onClick={() => save(url.trim())}
          className="px-3 py-2 text-xs bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-40">Usar</button>
        <button disabled={busy} onClick={() => fileRef.current?.click()} title="Enviar imagem"
          className="p-2 text-xs bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white disabled:opacity-40"><Upload size={13} /></button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
      </div>
      {isCustom && (
        <button disabled={busy} onClick={() => { setUrl(''); save('') }}
          className="text-[11px] text-[#64748b] hover:text-white mt-1.5">Voltar ao ícone padrão</button>
      )}
      {error && <p className="text-xs text-red-400 mt-1.5">{error}</p>}
    </div>
  )
}

function ConfigTab({ container, onSaved }) {
  const [config, setConfig]     = useState(null)
  const [loadErr, setLoadErr]   = useState('')
  const [envRows, setEnvRows]   = useState([])
  const [restart, setRestart]   = useState('unless-stopped')
  const [volRows, setVolRows]   = useState([])
  const [volsDirty, setVolsDirty] = useState(false)
  const [picker, setPicker]     = useState(null) // { index } — index null adds a new volume
  const [saving, setSaving]     = useState(false)
  const [saveError, setSaveError] = useState('')
  const isCore = container.labels?.['pulse.core'] === 'true' || container.name === 'pulse_backend'
  const canEditVolumes = !isCore && auth.isAdmin()

  useEffect(() => {
    let cancelled = false
    setConfig(null); setLoadErr('')
    api.containers.config(container.id)
      .then(cfg => {
        if (cancelled) return
        setConfig(cfg)
        setEnvRows(Object.entries(cfg.env || {}).map(([k, v]) => ({ k, v })))
        setRestart(cfg.restart_policy || 'unless-stopped')
        setVolRows((cfg.volumes || []).map(v => ({ ...v })))
        setVolsDirty(false)
      })
      .catch(e => { if (!cancelled) setLoadErr(e.message) })
    return () => { cancelled = true }
  }, [container.id])

  function setRow(i, field, val) {
    setEnvRows(rows => rows.map((r, idx) => idx === i ? { ...r, [field]: val } : r))
  }

  function setVol(i, patch) {
    setVolRows(rows => rows.map((r, idx) => idx === i ? { ...r, ...patch } : r))
    setVolsDirty(true)
  }

  function removeVol(i) {
    setVolRows(rows => rows.filter((_, idx) => idx !== i))
    setVolsDirty(true)
  }

  function pickFolder(hostPath) {
    const index = picker?.index
    setVolRows(rows => {
      if (index === null || index === undefined) {
        return [...rows, { type: 'bind', source: hostPath, target: suggestTarget(hostPath, rows), mode: 'rw' }]
      }
      return rows.map((r, idx) => idx === index
        ? { ...r, type: 'bind', source: hostPath, target: r.target.trim() || suggestTarget(hostPath, rows, idx) }
        : r)
    })
    setVolsDirty(true)
    setPicker(null)
  }

  async function save() {
    setSaveError('')
    let volumes
    if (volsDirty) {
      volumes = volRows.map(r => ({ source: r.source.trim(), target: r.target.trim(), mode: r.mode || 'rw' }))
      if (volumes.some(v => !v.source || !v.target)) {
        setSaveError('Preencha a origem e o caminho no container de todos os volumes.')
        return
      }
      if (volumes.some(v => !v.target.startsWith('/'))) {
        setSaveError('O caminho no container precisa começar com “/” (ex.: /data/minha-pasta).')
        return
      }
    }
    setSaving(true)
    try {
      const env = {}
      envRows.forEach(({ k, v }) => { if (k.trim()) env[k.trim()] = v })
      await api.containers.updateConfig(container.id, env, restart, volumes)
      bust('dash_groups', 'store_installed')
      window.dispatchEvent(new Event('pulse-apps-changed'))
      onSaved()
    } catch (e) {
      setSaveError(e.message)
    } finally {
      setSaving(false)
    }
  }

  if (loadErr) return <div className="p-8 text-center text-red-400 text-sm">{loadErr}</div>
  if (!config) return <div className="p-8 text-center text-[#64748b] text-sm">Carregando...</div>

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-auto p-5 space-y-5">
        <div>
          <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-1">Imagem</label>
          <p className="text-xs text-[#94a3b8] font-mono bg-[#0f1117] border border-[#2a2d3e] rounded-lg px-3 py-2">{config.image}</p>
        </div>

        <div>
          <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Restart Policy</label>
          <select value={restart} onChange={e => setRestart(e.target.value)} disabled={isCore}
            className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 disabled:opacity-50">
            <option value="no">no</option>
            <option value="always">always</option>
            <option value="unless-stopped">unless-stopped</option>
            <option value="on-failure">on-failure</option>
          </select>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">Variáveis de Ambiente</label>
            {!isCore && (
              <button onClick={() => setEnvRows(r => [...r, { k: '', v: '' }])}
                className="text-xs text-indigo-400 hover:text-indigo-300">+ Adicionar</button>
            )}
          </div>
          <div className="space-y-2">
            {envRows.map((row, i) => (
              <div key={i} className="flex gap-2">
                <input value={row.k} onChange={e => setRow(i, 'k', e.target.value)} readOnly={isCore}
                  placeholder="VARIAVEL"
                  className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                <input value={row.v} onChange={e => setRow(i, 'v', e.target.value)} readOnly={isCore}
                  placeholder="valor"
                  className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                {!isCore && (
                  <button onClick={() => setEnvRows(r => r.filter((_, idx) => idx !== i))}
                    className="text-[#64748b] hover:text-red-400 px-1"><X size={14} /></button>
                )}
              </div>
            ))}
            {envRows.length === 0 && <p className="text-xs text-[#475569]">Nenhuma variável configurada.</p>}
          </div>
        </div>

        {(canEditVolumes || volRows.length > 0) && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">Volumes</label>
              {canEditVolumes && (
                <button onClick={() => setPicker({ index: null })}
                  className="text-xs text-indigo-400 hover:text-indigo-300">+ Adicionar volume</button>
              )}
            </div>

            {canEditVolumes ? (
              <div className="space-y-2">
                {volRows.length > 0 && (
                  <div className="flex gap-2 text-[10px] text-[#475569] uppercase tracking-wider px-1">
                    <span className="flex-1">Origem no Raspberry</span>
                    <span className="flex-1">Caminho no container</span>
                    <span className="w-[4.5rem]">Acesso</span>
                    <span className="w-5" />
                  </div>
                )}
                {volRows.map((row, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <div className="flex-1 min-w-0 flex items-center bg-[#0f1117] border border-[#2a2d3e] rounded-lg">
                      <input value={row.source} onChange={e => setVol(i, { source: e.target.value, type: !e.target.value || e.target.value.startsWith('/') ? 'bind' : 'volume' })}
                        placeholder="/caminho/no/raspberry"
                        title={row.type === 'volume' ? 'Volume Docker (nome)' : 'Pasta do Raspberry'}
                        className="flex-1 min-w-0 bg-transparent text-white text-xs px-3 py-2 font-mono outline-none" />
                      {row.type === 'volume' && (
                        <span className="text-[10px] text-[#64748b] border border-[#2a2d3e] rounded px-1 mr-1 flex-shrink-0">volume</span>
                      )}
                      <button onClick={() => setPicker({ index: i })} title="Escolher pasta"
                        className="px-2 text-[#64748b] hover:text-indigo-300 flex-shrink-0"><FolderOpen size={14} /></button>
                    </div>
                    <input value={row.target} onChange={e => setVol(i, { target: e.target.value })}
                      placeholder="/data/pasta"
                      className="flex-1 min-w-0 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                    <select value={isReadOnlyMode(row.mode) ? 'ro' : 'rw'}
                      onChange={e => setVol(i, { mode: withAccess(row.mode, e.target.value === 'ro') })}
                      className="w-[4.5rem] bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-2 py-2">
                      <option value="rw">rw</option>
                      <option value="ro">ro</option>
                    </select>
                    <button onClick={() => removeVol(i)} title="Remover volume"
                      className="w-5 text-[#64748b] hover:text-red-400"><X size={14} /></button>
                  </div>
                ))}
                {volRows.length === 0 && <p className="text-xs text-[#475569]">Nenhum volume configurado.</p>}
                {volsDirty && (
                  <p className="text-[11px] text-[#64748b]">
                    As mudanças valem ao clicar em “Salvar e Recriar”. Remover um volume só o desmonta: os arquivos continuam no Raspberry.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                {volRows.map((v, i) => (
                  <p key={i} className="text-xs text-[#94a3b8] font-mono bg-[#0f1117] border border-[#2a2d3e] rounded px-3 py-1.5 break-all">
                    {v.source}:{v.target}{v.mode && v.mode !== 'rw' ? `:${v.mode}` : ''}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}

        {picker && <FolderPicker onPick={pickFolder} onClose={() => setPicker(null)} />}

        <NetworksSection container={container} />

        <IconSection container={container} />

        {Object.keys(config.ports).length > 0 && (
          <div>
            <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Portas</label>
            <div className="space-y-1">
              {Object.entries(config.ports).map(([k, v]) => (
                <p key={k} className="text-xs text-[#94a3b8] font-mono bg-[#0f1117] border border-[#2a2d3e] rounded px-3 py-1.5">{v} → {k}</p>
              ))}
            </div>
          </div>
        )}
      </div>
      {!isCore && auth.isAdmin() && (
        <div className="px-5 py-4 border-t border-[#2a2d3e] flex items-center justify-end gap-3 flex-shrink-0">
          {saveError && <p className="flex-1 min-w-0 text-xs text-red-400 break-words">{saveError}</p>}
          <button onClick={save} disabled={saving}
            className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">
            {saving ? 'Salvando...' : 'Salvar e Recriar'}
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Terminal tab ──────────────────────────────────────────────────────────────
function TerminalTab({ container }) {
  const divRef = useRef(null)

  useEffect(() => {
    if (!divRef.current) return
    let disposed = false

    const term = new XTerm({
      theme: { background: '#0f1117', foreground: '#e2e8f0', cursor: '#6366f1', selectionBackground: '#6366f133' },
      fontFamily: '"JetBrains Mono", "Fira Code", monospace',
      fontSize: 13,
      cursorBlink: true,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(divRef.current)
    try { fit.fit() } catch {}

    const ws = containerTerminalSocket(container.id)
    ws.binaryType = 'arraybuffer'

    function sendResize() {
      if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
      }
    }

    ws.onopen = () => {
      if (disposed) return
      try { fit.fit() } catch {}
      sendResize()
      term.focus()
    }
    ws.onmessage = e => {
      if (disposed) return
      if (e.data instanceof ArrayBuffer) term.write(new Uint8Array(e.data))
      else term.write(e.data)
    }
    ws.onclose = () => {
      if (!disposed) term.write('\r\n\x1b[33m[Terminal] Conexão encerrada.\x1b[0m\r\n')
    }

    term.onData(data => { if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(data)) })
    term.onBinary(data => { if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array([...data].map(c => c.charCodeAt(0)))) })

    const obs = new ResizeObserver(() => {
      if (disposed) return
      try { fit.fit(); sendResize() } catch {}
    })
    obs.observe(divRef.current)

    return () => {
      disposed = true
      obs.disconnect()
      ws.onclose = null
      ws.onerror = null
      ws.onmessage = null
      try { ws.close() } catch {}
      term.dispose()
    }
  }, [container.id])

  return (
    <div className="flex flex-col h-full bg-[#0f1117]">
      <div className="px-4 py-2 border-b border-[#2a2d3e] flex-shrink-0">
        <span className="text-xs text-[#64748b]">docker exec → {container.name}</span>
      </div>
      <div ref={divRef} className="flex-1 p-2 overflow-hidden" />
    </div>
  )
}

// ─── Local domain tab ──────────────────────────────────────────────────────────
function LocalDomainTab({ container }) {
  const deriveSlug = (name) => name.replace(/^pulse_/, '').replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase()
  const [subdomain, setSubdomain] = useState(() => deriveSlug(container.name))
  const defaultIp = /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) ? location.hostname : ''
  const [ip, setIp] = useState(defaultIp)
  const [copied, setCopied] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applyStatus, setApplyStatus] = useState(null)
  const [applyMsg, setApplyMsg] = useState('')
  const [dnsModal, setDnsModal] = useState(false)

  useEffect(() => {
    setSubdomain(deriveSlug(container.name))
    setApplyStatus(null)
  }, [container.id, container.name])

  const ports = Object.values(container.ports || {}).flat().filter(Boolean)
  const hostname = `${subdomain}.local`
  const hostsEntry = `${ip || '<IP-DO-PI>'}  ${hostname}`

  function copy() {
    navigator.clipboard?.writeText(hostsEntry)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  async function applyOnPi() {
    if (!ip.trim()) {
      setApplyStatus('error')
      setApplyMsg('Informe o endereço IP do servidor Pi.')
      return
    }
    setApplying(true)
    setApplyStatus(null)
    try {
      await api.files.applyHostsEntry(hostname, ip.trim())
      setApplyStatus('ok')
      setApplyMsg(`${hostsEntry} adicionado ao /etc/hosts do Pi`)
    } catch (e) {
      setApplyStatus('error')
      setApplyMsg(e.message)
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="p-5 space-y-5">
      <div>
        <label className="text-xs text-[#64748b] block mb-1">Nome local</label>
        <div className="flex gap-2 items-center">
          <input value={subdomain} onChange={e => setSubdomain(e.target.value.replace(/[^a-z0-9-]/g, '').toLowerCase())}
            className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 font-mono" />
          <span className="text-sm text-[#64748b] font-mono">.local</span>
        </div>
      </div>

      <div>
        <label className="text-xs text-[#64748b] block mb-1">IP do Servidor (LAN)</label>
        <div className="flex gap-2">
          <input value={ip} onChange={e => setIp(e.target.value)} placeholder="192.168.1.10"
            className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 font-mono" />
          <button onClick={copy} title="Copiar entrada /etc/hosts"
            className="px-3 py-2 bg-[#2a2d3e] text-[#94a3b8] hover:text-white rounded-lg text-xs flex items-center gap-1.5">
            {copied ? <Check size={13} className="text-green-400" /> : <Copy size={13} />}
            {copied ? 'Copiado' : 'Copiar'}
          </button>
        </div>
      </div>

      {ports.length > 0 && (
        <div>
          <p className="text-xs text-[#64748b] mb-2">URLs resultantes</p>
          <div className="space-y-1">
            {ports.map(p => (
              <p key={p} className="text-sm text-indigo-400 font-mono bg-[#0f1117] border border-[#2a2d3e] rounded-lg px-3 py-2">
                http://{hostname}:{p}
              </p>
            ))}
          </div>
        </div>
      )}

      <div className="border border-[#2a2d3e] rounded-xl p-4 space-y-3">
        <div>
          <p className="text-sm font-medium text-white">Aplicar no Pi</p>
          <p className="text-xs text-[#64748b] mt-0.5">Adiciona ao <code className="text-indigo-400">/etc/hosts</code> do servidor — útil para containers e DNS local</p>
        </div>
        <button onClick={applyOnPi} disabled={applying || !subdomain || !ip.trim()}
          className="w-full py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-sm rounded-lg disabled:opacity-40 transition-colors">
          {applying ? 'Aplicando...' : `Aplicar ${hostname} no Pi`}
        </button>
        {applyStatus === 'ok' && <p className="text-xs text-green-400">{applyMsg}</p>}
        {applyStatus === 'error' && <p className="text-xs text-red-400">{applyMsg}</p>}
      </div>

      <button onClick={() => setDnsModal(true)}
        className="w-full py-2.5 border border-dashed border-[#2a2d3e] text-[#64748b] hover:text-white hover:border-indigo-400/40 text-xs rounded-xl transition-colors">
        Configurar DNS da rede (.local para todos os dispositivos) →
      </button>

      {dnsModal && <DnsSetupModal onClose={() => setDnsModal(false)} />}
    </div>
  )
}

// ─── Container drawer ──────────────────────────────────────────────────────────
function ContainerDrawer({ container, onClose, onSaved }) {
  const [tab, setTab] = useState('logs')
  const isAdmin = auth.isAdmin()
  const canExec = isAdmin && container.status === 'running'

  const tabs = [
    { id: 'logs',     label: 'Logs',     icon: FileText },
    { id: 'config',   label: 'Config',   icon: Settings },
    ...(canExec ? [{ id: 'terminal', label: 'Terminal', icon: TerminalSquare }] : []),
    { id: 'domain',   label: 'Domínio',  icon: Globe },
  ]

  useEffect(() => {
    if (tab === 'terminal' && !canExec) setTab('logs')
  }, [canExec, tab])

  return (
    <div className="fixed inset-0 z-50 flex justify-end" onClick={onClose}>
      <div
        className="w-full max-w-2xl h-full bg-[#13151f] border-l border-[#2a2d3e] flex flex-col shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#2a2d3e] flex items-start justify-between flex-shrink-0">
          <div>
            <h2 className="text-sm font-semibold text-white">{container.name}</h2>
            <p className="text-xs text-[#64748b] font-mono mt-0.5">{container.image}</p>
          </div>
          <button onClick={onClose} className="text-[#64748b] hover:text-white mt-0.5"><X size={18} /></button>
        </div>

        <div className="flex border-b border-[#2a2d3e] flex-shrink-0">
          {tabs.map(t => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium transition-colors border-b-2 -mb-px ${
                tab === t.id
                  ? 'border-[#6366f1] text-white'
                  : 'border-transparent text-[#64748b] hover:text-[#94a3b8]'
              }`}>
              <t.icon size={13} />
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-hidden flex flex-col min-h-0">
          {tab === 'logs'     && <LogsTab container={container} />}
          {tab === 'config'   && <ConfigTab container={container} onSaved={onSaved} />}
          {tab === 'terminal' && canExec && <TerminalTab container={container} />}
          {tab === 'domain'   && <div className="flex-1 overflow-y-auto"><LocalDomainTab container={container} /></div>}
        </div>
      </div>
    </div>
  )
}

// ─── Group row ─────────────────────────────────────────────────────────────────
function GroupRow({ group, onOpenDrawer, onContainerAction, onReload, busy, autoExpand }) {
  const [expanded, setExpanded] = useState(Boolean(autoExpand))
  const [groupBusy, setGroupBusy] = useState(false)

  useEffect(() => {
    if (autoExpand) setExpanded(true)
  }, [autoExpand])

  async function doGroupAction(fn) {
    setGroupBusy(true)
    try {
      await fn()
      bust('dash_groups', 'store_installed')
      window.dispatchEvent(new Event('pulse-apps-changed'))
      await onReload()
    } catch (e) {
      showError(e.message)
    } finally {
      setGroupBusy(false)
    }
  }

  async function dismissPending() {
    if (!group.app_id) return
    setGroupBusy(true)
    try {
      await api.apps.uninstall(group.app_id, false)
      bust('dash_groups', 'store_installed')
      window.dispatchEvent(new Event('pulse-apps-changed'))
      await onReload()
    } catch (e) {
      showError(e.message)
    } finally {
      setGroupBusy(false)
    }
  }

  const runningCount = group.containers.filter(c => c.status === 'running').length
  const dotColor = group.status === 'running'
    ? 'bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]'
    : group.status === 'partial' ? 'bg-yellow-400'
    : group.status === 'installing' ? 'bg-indigo-400 animate-pulse'
    : group.status === 'error' ? 'bg-red-400' : 'bg-[#475569]'

  return (
    <>
      <tr className="hover:bg-[#2a2d3e]/30 cursor-pointer transition-colors" onClick={() => !group.is_pending && setExpanded(e => !e)}>
        <td className="px-5 py-3">
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full flex-shrink-0 ${dotColor}`} />
            {!group.is_pending && (expanded ? <ChevronDown size={14} className="text-[#64748b]" /> : <ChevronRight size={14} className="text-[#64748b]" />)}
            <span className="font-semibold text-white">{group.display_name || group.name}</span>
            {group.source === 'compose' && <Layers size={12} className="text-[#475569]" />}
          </div>
          {group.is_pending && group.error && (
            <p className="text-[11px] text-red-400/80 mt-1 pl-4 truncate max-w-md" title={group.error}>{group.error}</p>
          )}
        </td>
        <td className="px-5 py-3 text-[#64748b] text-xs">
          {group.is_pending ? '—' : `${group.containers.length} container${group.containers.length !== 1 ? 's' : ''}`}
        </td>
        <td className="px-5 py-3"><GroupBadge status={group.status} count={runningCount} /></td>
        <td className="px-5 py-3 text-[#64748b] text-xs">
          {Object.entries(group.ports || {}).slice(0, 3).map(([k, v]) => (
            <span key={k} className="mr-2">{Array.isArray(v) ? v[0] : v}:{k.split('/')[0]}</span>
          ))}
        </td>
        <td className="px-5 py-3">
          <div className="flex items-center justify-end gap-1" onClick={e => e.stopPropagation()}>
            {group.is_pending ? (
              group.status === 'error' && group.app_id ? (
                <button onClick={dismissPending} disabled={groupBusy}
                  className="p-1.5 rounded-lg text-red-400 hover:bg-red-500/10 disabled:opacity-40" title="Limpar instalação com erro">
                  <Trash2 size={14} />
                </button>
              ) : null
            ) : (
              <>
                {group.status !== 'running' && (
                  <button onClick={() => doGroupAction(() => api.groups.start(group.id))} disabled={groupBusy}
                    className="p-1.5 rounded-lg text-green-400 hover:bg-green-500/10 disabled:opacity-40" title="Iniciar todos">
                    <Play size={14} />
                  </button>
                )}
                {!group.is_core && group.status !== 'stopped' && (
                  <button onClick={() => doGroupAction(() => api.groups.stop(group.id))} disabled={groupBusy}
                    className="p-1.5 rounded-lg text-red-400 hover:bg-red-500/10 disabled:opacity-40" title="Parar todos">
                    <Square size={14} />
                  </button>
                )}
                {!group.is_core && (
                  <button onClick={() => doGroupAction(() => api.groups.restart(group.id))} disabled={groupBusy}
                    className="p-1.5 rounded-lg text-yellow-400 hover:bg-yellow-500/10 disabled:opacity-40" title="Reiniciar todos">
                    <RotateCw size={14} />
                  </button>
                )}
              </>
            )}
          </div>
        </td>
      </tr>

      {expanded && group.containers.map(c => {
        const isCore = c.labels?.['pulse.core'] === 'true' || c.name === 'pulse_backend'
        return (
          <tr key={c.id} className="bg-[#0f1117]/40 hover:bg-[#2a2d3e]/20 transition-colors cursor-pointer"
            onClick={() => onOpenDrawer(c)}>
            <td className="px-5 py-2.5 pl-14">
              <div className="flex items-center gap-2">
                <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                  c.status === 'running' ? 'bg-green-400' : c.status === 'exited' ? 'bg-red-400' : 'bg-yellow-400'
                }`} />
                <span className="text-sm text-[#94a3b8]">{c.name}</span>
                {isCore && <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300">core</span>}
              </div>
            </td>
            <td className="px-5 py-2.5 text-[#475569] font-mono text-xs">{c.image}</td>
            <td className="px-5 py-2.5"><StatusBadge status={c.status} /></td>
            <td className="px-5 py-2.5 text-[#64748b] text-xs">
              {Object.entries(c.ports || {}).map(([k, v]) => (
                <span key={k} className="mr-2">{Array.isArray(v) ? v.join(',') : v}:{k.split('/')[0]}</span>
              ))}
            </td>
            <td className="px-5 py-2.5">
              <div className="flex items-center justify-end gap-1" onClick={e => e.stopPropagation()}>
                {c.status !== 'running' && (
                  <button onClick={() => onContainerAction(c.id, () => api.containers.start(c.id))}
                    disabled={busy[c.id]}
                    className="p-1.5 rounded-lg text-green-400 hover:bg-green-500/10 disabled:opacity-40" title="Start">
                    <Play size={13} />
                  </button>
                )}
                {!isCore && c.status === 'running' && (
                  <button onClick={() => onContainerAction(c.id, () => api.containers.stop(c.id))}
                    disabled={busy[c.id]}
                    className="p-1.5 rounded-lg text-red-400 hover:bg-red-500/10 disabled:opacity-40" title="Stop">
                    <Square size={13} />
                  </button>
                )}
                {!isCore && (
                  <button onClick={() => onContainerAction(c.id, () => api.containers.restart(c.id))}
                    disabled={busy[c.id]}
                    className="p-1.5 rounded-lg text-yellow-400 hover:bg-yellow-500/10 disabled:opacity-40" title="Restart">
                    <RotateCw size={13} />
                  </button>
                )}
                <button onClick={() => onOpenDrawer(c)}
                  className="p-1.5 rounded-lg text-indigo-400 hover:bg-indigo-500/10" title="Abrir painel">
                  <Settings size={13} />
                </button>
                {!isCore && (
                  <button
                    onClick={async () => {
                      if (await confirmAction({ title: `Remover o container "${c.name}"?`, message: 'O container é parado e apagado. Os volumes dele continuam.', confirmLabel: 'Remover', danger: true }))
                        onContainerAction(c.id, () => api.containers.remove(c.id, true))
                    }}
                    disabled={busy[c.id]}
                    className="p-1.5 rounded-lg text-[#64748b] hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40" title="Remove">
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </td>
          </tr>
        )
      })}
    </>
  )
}

// ─── Main ──────────────────────────────────────────────────────────────────────
export default function Containers() {
  const location = useLocation()
  const focusGroup = location.state?.group || null
  const highlightId = location.state?.highlight || null
  const [groups, setGroups]     = useState([])
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState('')
  const [drawer, setDrawer]     = useState(null)
  const [busy, setBusy]         = useState({})

  async function load(silent = false) {
    if (!silent) setLoading(true)
    setError('')
    try {
      const list = await api.groups.list()
      setGroups(list)
      if (highlightId) {
        for (const g of list) {
          const found = g.containers.find(c => c.id === highlightId || c.full_id === highlightId)
          if (found) {
            setDrawer(found)
            break
          }
        }
      }
    } catch (e) {
      setError(e.message || 'Erro ao carregar containers')
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => { load(false) }, []) // eslint-disable-line

  useEffect(() => {
    if (!highlightId || groups.length === 0) return
    for (const g of groups) {
      const found = g.containers.find(c => c.id === highlightId || c.full_id === highlightId)
      if (found) {
        setDrawer(found)
        break
      }
    }
  }, [highlightId]) // eslint-disable-line

  function containerAction(id, fn) {
    setBusy(b => ({ ...b, [id]: true }))
    fn()
      .then(() => {
        bust('dash_groups', 'store_installed')
        window.dispatchEvent(new Event('pulse-apps-changed'))
        return load(true)
      })
      .catch(e => showError(e.message))
      .finally(() => setBusy(b => ({ ...b, [id]: false })))
  }

  const totalContainers   = groups.reduce((s, g) => s + g.containers.length, 0)
  const runningContainers = groups.reduce((s, g) => s + g.containers.filter(c => c.status === 'running').length, 0)

  return (
    <div className="p-6 space-y-4 h-full overflow-y-auto">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white">Containers</h1>
          <p className="text-sm text-[#94a3b8] mt-0.5">
            {groups.length} apps · {runningContainers}/{totalContainers} rodando
          </p>
        </div>
        <button onClick={() => load(false)}
          className="flex items-center gap-2 px-3 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white hover:bg-[#3a3d4e] transition-colors text-sm">
          <RefreshCw size={14} />
          Atualizar
        </button>
      </div>

      {error && (
        <div className="px-4 py-3 bg-red-500/10 border border-red-500/20 rounded-xl text-xs text-red-400">
          {error}
        </div>
      )}

      {loading ? (
        <div className="text-center text-[#64748b] py-16">Carregando...</div>
      ) : (
        <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#2a2d3e]">
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">App / Container</th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Imagem</th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Status</th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Portas</th>
                <th className="text-right px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2a2d3e]">
              {groups.map(g => (
                <GroupRow key={g.id} group={g} busy={busy}
                  onOpenDrawer={setDrawer}
                  onContainerAction={containerAction}
                  onReload={() => load(true)}
                  autoExpand={focusGroup === g.id || g.containers.some(c => c.id === highlightId)}
                />
              ))}
              {groups.length === 0 && (
                <tr><td colSpan={5} className="px-5 py-12 text-center text-[#64748b]">Nenhum container encontrado</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {drawer && (
        <ContainerDrawer
          container={drawer}
          onClose={() => setDrawer(null)}
          onSaved={() => { load(true); setDrawer(null) }}
        />
      )}
    </div>
  )
}
