import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'
import { memCache, bust } from '../cache'
import {
  Download, Trash2, Play, Square, RefreshCw, Package,
  Settings, ArrowUpCircle, X, Search, Plus, PlusCircle,
  Store, ToggleLeft, ToggleRight, Loader2, AlertCircle,
} from 'lucide-react'
import { askConfirm, confirmAction, showError } from '../components/Feedback'
import { IconField } from '../components/IconField'
import { PortsEditor, portsFromConfig, samePorts } from '../components/PortsEditor'

const categoryColors = {
  web: 'bg-blue-500/10 text-blue-400',
  management: 'bg-purple-500/10 text-purple-400',
  monitoring: 'bg-green-500/10 text-green-400',
  tools: 'bg-orange-500/10 text-orange-400',
  media: 'bg-pink-500/10 text-pink-400',
  store: 'bg-cyan-500/10 text-cyan-400',
  tmc: 'bg-cyan-500/10 text-cyan-400',
  custom: 'bg-indigo-500/10 text-indigo-400',
}

const emojiMap = {
  plex: '🎬', nginx: '🌐', portainer: '🐳', jellyfin: '🎵',
  nextcloud: '☁️', sonarr: '📺', radarr: '🎥', prowlarr: '🔍',
  filebrowser: '📁', 'uptime-kuma': '📊', adguard: '🛡️',
  transmission: '⬇️', ghost: '👻', watchtower: '🔭', bazarr: '💬',
  lidarr: '🎧', speedtest: '⚡', stirling: '📄', changedetection: '🔔',
  chatpad: '💬', unmanic: '🔄', pihole: '🛡️', traefik: '⚖️',
}

function splitEnvPair(str) {
  const idx = str.indexOf('=')
  if (idx === -1) return null
  return [str.slice(0, idx), str.slice(idx + 1)]
}

function getEmoji(template) {
  const id = (template.id || '').toLowerCase()
  const name = (template.name || '').toLowerCase()
  const key = Object.keys(emojiMap).find(k => id.includes(k) || name.includes(k))
  return emojiMap[key] || template.icon || '📦'
}

function AppIcon({ template, size = 'lg' }) {
  const [imgErr, setImgErr] = useState(false)
  useEffect(() => { setImgErr(false) }, [template.icon_url])
  const s = size === 'lg' ? 'w-14 h-14 text-3xl' : 'w-10 h-10 text-xl'
  if (template.icon_url && !imgErr) {
    return (
      <img src={template.icon_url} alt={template.name} onError={() => setImgErr(true)}
        loading="lazy" decoding="async"
        className={`${s} rounded-2xl object-cover bg-[#2a2d3e]`} />
    )
  }
  return (
    <div className={`${s} rounded-2xl bg-gradient-to-br from-[#2a2d3e] to-[#1a1d27] flex items-center justify-center`}>
      {getEmoji(template)}
    </div>
  )
}

// ─── generic modal wrapper ────────────────────────────────────────────────────
function Modal({ title, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div className={`bg-[#1a1d27] border border-[#2a2d3e] rounded-xl w-full ${wide ? 'max-w-2xl' : 'max-w-md'} my-4 flex-shrink-0 shadow-2xl`} onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-[#2a2d3e] flex items-center justify-between sticky top-0 bg-[#1a1d27] rounded-t-xl z-10">
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          <button onClick={onClose} className="text-[#94a3b8] hover:text-white"><X size={18} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  )
}

function templateToComposeYaml(template) {
  const d = template.docker || {}
  const svcName = (template.name || 'app').toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_') || 'app'
  const ports   = (d.ports  || []).map(p => `      - "${p}"`).join('\n')
  const volumes = (d.volumes|| []).map(v => `      - ${v}`).join('\n')
  const envLines = (d.env   || []).map(e => `      - ${e}`).join('\n')
  return [
    `services:`,
    `  ${svcName}:`,
    `    image: ${d.image || 'image:latest'}`,
    `    container_name: ${svcName}`,
    `    restart: ${d.restart || 'unless-stopped'}`,
    ports   ? `    ports:\n${ports}`   : null,
    volumes ? `    volumes:\n${volumes}` : null,
    envLines? `    environment:\n${envLines}` : null,
  ].filter(Boolean).join('\n')
}

function notifyAppsChanged() {
  bust('dash_groups', 'store_installed')
  window.dispatchEvent(new Event('pulse-apps-changed'))
}

// Service names of a docker-compose text (keys right under the top-level "services:")
function composeServiceNames(text) {
  const names = []
  let inServices = false
  let childIndent = -1
  for (const line of (text || '').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const indent = line.search(/\S/)
    if (indent === 0) {
      inServices = /^services:\s*$/.test(line.trim())
      childIndent = -1
      continue
    }
    if (!inServices) continue
    if (childIndent < 0) childIndent = indent
    const m = indent === childIndent && line.trim().match(/^([A-Za-z0-9._-]+):\s*$/)
    if (m) names.push(m[1])
  }
  return names
}

const SECRET_NAME_RE = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS)/i

// ─── stack (several services): install from a template ───────────────────────
function StackInstallForm({ template, onDone, onClose }) {
  const navigate = useNavigate()
  const stack = template.stack || {}
  const secretNames = stack.secrets || []
  const [env, setEnv] = useState(() => ({ ...(stack.env || {}) }))
  const [showCompose, setShowCompose] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const services = composeServiceNames(stack.compose)

  async function submit(e) {
    e.preventDefault(); setLoading(true); setError('')
    try {
      await api.apps.install(template.id, env)
      notifyAppsChanged()
      onDone()
      navigate('/')
    } catch (err) { setError(err.message); setLoading(false) }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-xs text-[#94a3b8]">
        {services.length} serviços instalados juntos: <span className="font-mono text-[#cbd5e1]">{services.join(', ')}</span>
      </p>
      {Object.keys(env).length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-[#64748b]">Configuração</p>
          {Object.entries(env).map(([k, v]) => (
            <div key={k}>
              <label className="text-xs text-[#94a3b8] font-mono block mb-1">{k}</label>
              <input value={v} onChange={ev => setEnv(x => ({ ...x, [k]: ev.target.value }))}
                className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 font-mono" />
            </div>
          ))}
        </div>
      )}
      {secretNames.length > 0 && (
        <div className="bg-[#0f1117] border border-[#2a2d3e] rounded-lg p-3">
          <p className="text-xs text-[#94a3b8] mb-1">Chaves geradas na instalação (aleatórias, guardadas só no Pi):</p>
          <p className="text-[11px] font-mono text-indigo-300 break-words">{secretNames.join(' · ')}</p>
          <p className="text-[11px] text-[#475569] mt-1">Depois você vê e copia em Configurar.</p>
        </div>
      )}
      {stack.notes && <pre className="text-[11px] text-[#94a3b8] whitespace-pre-wrap bg-[#0f1117] border border-[#2a2d3e] rounded-lg p-3">{stack.notes}</pre>}
      <button type="button" onClick={() => setShowCompose(v => !v)} className="text-xs text-indigo-400 hover:text-indigo-300">
        {showCompose ? 'Esconder docker-compose' : 'Ver docker-compose'}
      </button>
      {showCompose && (
        <pre className="max-h-64 overflow-auto text-[11px] text-[#cbd5e1] bg-[#0f1117] border border-[#2a2d3e] rounded-lg p-3">{stack.compose}</pre>
      )}
      {error && <p className="text-xs text-red-400 whitespace-pre-wrap">{error}</p>}
      <div className="flex justify-end gap-3">
        <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
        <button type="submit" disabled={loading}
          className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">
          {loading ? 'Instalando...' : 'Instalar'}
        </button>
      </div>
    </form>
  )
}

// ─── stack (several services): edit the saved compose + .env ─────────────────
function StackEditModal({ installed, onClose, onDone }) {
  const [compose, setCompose] = useState('')
  const [rows, setRows]       = useState([])
  const [secretNames, setSecretNames] = useState([])
  const [folder, setFolder]   = useState('')
  const [notes, setNotes]     = useState('')
  const [shown, setShown]     = useState({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving]   = useState(false)
  const [error, setError]     = useState('')

  useEffect(() => {
    api.apps.stack(installed.id)
      .then(d => {
        setCompose(d.compose || '')
        setRows(Object.entries(d.env || {}).map(([k, v]) => ({ k, v })))
        setSecretNames(d.secret_names || [])
        setFolder(d.folder || '')
        setNotes(d.notes || '')
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [installed.id])

  const isSecret = (k) => secretNames.includes(k) || SECRET_NAME_RE.test(k)

  async function save() {
    setSaving(true); setError('')
    try {
      const env = {}
      rows.forEach(({ k, v }) => { if (k.trim()) env[k.trim()] = v })
      await api.apps.saveStack(installed.id, compose, env)
      notifyAppsChanged()
      onDone()
    } catch (e) { setError(e.message); setSaving(false) }
  }

  return (
    <Modal title={`Configurar ${installed.name || installed.id}`} onClose={onClose} wide>
      {loading ? <p className="text-sm text-[#64748b] py-6 text-center">Carregando...</p> : (
        <div className="space-y-4">
          <p className="text-[11px] text-[#64748b]">
            Arquivos guardados pelo Pulse em <span className="font-mono text-[#94a3b8]">{folder}</span> (docker-compose.yml e .env).
            Ao salvar, o Pulse reaplica o app inteiro com <span className="font-mono">docker compose up -d</span>.
          </p>
          {notes && <pre className="text-[11px] text-[#94a3b8] whitespace-pre-wrap bg-[#0f1117] border border-[#2a2d3e] rounded-lg p-3">{notes}</pre>}
          <IconField iconKey={installed.project || installed.id}
            defaultIcon={installed.default_icon_url || installed.template?.icon_url || installed.icon_url || ''} />
          <p className="text-[11px] text-[#64748b]">As portas de um app de vários serviços ficam no <span className="font-mono">ports:</span> de cada serviço no docker-compose.yml abaixo.</p>
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">Variáveis (.env)</label>
              <button onClick={() => setRows(r => [...r, { k: '', v: '' }])} className="text-xs text-indigo-400 hover:text-indigo-300">+ Adicionar</button>
            </div>
            <div className="space-y-2">
              {rows.map((row, i) => {
                const secret = isSecret(row.k)
                return (
                  <div key={i} className="flex gap-2 items-center">
                    <input value={row.k} onChange={e => setRows(r => r.map((x, j) => j === i ? { ...x, k: e.target.value } : x))}
                      className="w-56 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                    <input type={secret && !shown[i] ? 'password' : 'text'} value={row.v}
                      onChange={e => setRows(r => r.map((x, j) => j === i ? { ...x, v: e.target.value } : x))}
                      placeholder={secret ? 'vazio = gerar uma nova' : ''}
                      className="flex-1 min-w-0 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                    {secret && (
                      <button onClick={() => setShown(s => ({ ...s, [i]: !s[i] }))} className="text-[11px] text-[#64748b] hover:text-white w-12">
                        {shown[i] ? 'ocultar' : 'mostrar'}
                      </button>
                    )}
                    <button onClick={() => setRows(r => r.filter((_, j) => j !== i))} className="text-[#64748b] hover:text-red-400 px-1"><X size={14} /></button>
                  </div>
                )
              })}
              {secretNames.length > 0 && (
                <p className="text-[11px] text-[#475569]">As chaves geradas na instalação continuam as mesmas ao salvar. Apague o valor de uma para o Pulse gerar outra.</p>
              )}
            </div>
          </div>
          <div>
            <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">docker-compose.yml</label>
            <textarea value={compose} onChange={e => setCompose(e.target.value)} rows={18} spellCheck={false}
              className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-xs font-mono rounded-lg px-3 py-3 focus:outline-none focus:border-[#6366f1]" />
          </div>
          {error && <p className="text-xs text-red-400 whitespace-pre-wrap">{error}</p>}
          <div className="flex justify-end gap-3">
            <button onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
            <button onClick={save} disabled={saving || !compose.trim()}
              className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">
              {saving ? 'Salvando...' : 'Salvar e reaplicar'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

// ─── install modal (template-based) ──────────────────────────────────────────
function InstallModal({ template, onClose, onDone }) {
  const navigate = useNavigate()
  const [mode, setMode]     = useState('form')
  const [fields, setFields] = useState(() => {
    const init = {}
    ;(template.docker?.env || []).forEach(e => {
      const pair = splitEnvPair(e)
      if (pair) init[pair[0]] = pair[1]
    })
    return init
  })
  const [composeYaml, setComposeYaml] = useState(() => templateToComposeYaml(template))
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState('')
  const envDefs = template.docker?.env || []

  async function submitForm(e) {
    e.preventDefault(); setLoading(true); setError('')
    try {
      await api.apps.install(template.id, fields)
      notifyAppsChanged()
      onDone()
      navigate('/')
    } catch (err) { setError(err.message); setLoading(false) }
  }

  async function submitCompose(e) {
    e.preventDefault()
    const parsed = parseCompose(composeYaml)
    if (!parsed.image) { setError('Imagem não encontrada no compose'); return }
    setLoading(true); setError('')
    try {
      await api.apps.customInstall({
        app_id: template.id,
        image: parsed.image,
        tag: parsed.tag || 'latest',
        name: template.name || parsed.name,
        hostname: parsed.hostname || null,
        icon_url: template.icon_url || '',
        network: parsed.network || 'bridge',
        restart: parsed.restart || 'unless-stopped',
        webui_scheme: 'http',
        webui_port: String(template.webui_port || template.links?.[0]?.port || parsed.ports[0]?.host || ''),
        webui_path: String(template.webui_path || template.links?.[0]?.path || '/'),
        ports:   parsed.ports.map(p => ({ host: p.host, container: p.container, protocol: p.protocol || 'tcp' })),
        volumes: parsed.volumes.map(v => ({ host: v.host, container: v.container, mode: v.mode || 'rw' })),
        env:     parsed.env.map(ev => ({ key: ev.key, value: ev.value })),
        healthcheck: parsed.healthcheck?.test?.length ? parsed.healthcheck : null,
      })
      notifyAppsChanged()
      onDone()
      navigate('/')
    } catch (err) { setError(err.message); setLoading(false) }
  }

  if (template.stack) {
    return (
      <Modal title={`Instalar ${template.name}`} onClose={onClose} wide>
        <StackInstallForm template={template} onDone={onDone} onClose={onClose} />
      </Modal>
    )
  }

  return (
    <Modal title={`Instalar ${template.name}`} onClose={onClose} wide>
      <div className="flex gap-1 bg-[#0f1117] border border-[#2a2d3e] rounded-xl p-1 mb-4 w-fit">
        {[{ id: 'form', label: 'Configurar' }, { id: 'compose', label: 'Editar docker-compose' }].map(t => (
          <button key={t.id} type="button" onClick={() => setMode(t.id)}
            className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${mode === t.id ? 'bg-[#6366f1] text-white' : 'text-[#94a3b8] hover:text-white'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {mode === 'form' ? (
        <form onSubmit={submitForm} className="space-y-4">
          {envDefs.length > 0 ? (
            <>
              <p className="text-xs text-[#64748b]">Variáveis de ambiente</p>
              {envDefs.map(e => {
                const pair = splitEnvPair(e)
                if (!pair) return null
                const [k] = pair
                return (
                  <div key={k}>
                    <label className="text-xs text-[#94a3b8] mb-1 block font-mono">{k}</label>
                    <input value={fields[k] ?? ''} onChange={ev => setFields(f => ({ ...f, [k]: ev.target.value }))}
                      className="w-full bg-[#0f1117] border border-[#2a2d3e] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#6366f1]" />
                  </div>
                )
              })}
            </>
          ) : (
            <p className="text-xs text-[#64748b]">Este app não requer configuração adicional. Clique em "Editar docker-compose" se desejar personalizar portas ou volumes.</p>
          )}
          {error && <p className="text-xs text-red-400">{error}</p>}
          <button type="submit" disabled={loading}
            className="w-full py-2.5 bg-[#6366f1] text-white rounded-lg text-sm font-medium hover:bg-[#4f46e5] disabled:opacity-40">
            {loading ? 'Instalando...' : 'Instalar'}
          </button>
        </form>
      ) : (
        <form onSubmit={submitCompose} className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-[#64748b]">Edite o docker-compose abaixo antes de instalar.</p>
            <button type="button" onClick={() => setComposeYaml(templateToComposeYaml(template))}
              className="text-xs text-indigo-400 hover:underline">Restaurar padrão</button>
          </div>
          <textarea value={composeYaml} onChange={e => setComposeYaml(e.target.value)}
            rows={18}
            className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-xs font-mono rounded-lg px-3 py-3 resize-none focus:outline-none focus:border-[#6366f1] leading-relaxed"
          />
          {error && <p className="text-xs text-red-400">{error}</p>}
          <button type="submit" disabled={loading}
            className="w-full py-2.5 bg-[#6366f1] text-white rounded-lg text-sm font-medium hover:bg-[#4f46e5] disabled:opacity-40">
            {loading ? 'Instalando...' : 'Instalar com este compose'}
          </button>
        </form>
      )}
    </Modal>
  )
}

// ─── reconfigure modal (syncs container + installed app state) ───────────────
function ReconfigureModal({ installed, onClose, onDone }) {
  const [envRows, setEnvRows] = useState([])
  const [restart, setRestart] = useState('unless-stopped')
  const [ports, setPorts]     = useState([])
  const [origPorts, setOrigPorts] = useState(null) // null: ports not known (container missing), not editable
  const [hostNet, setHostNet] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving]   = useState(false)
  const [error, setError]     = useState('')

  useEffect(() => {
    let cancelled = false
    function loadFallback() {
      const rows = []
      const baseEnv = installed.template?.docker?.env || []
      if (baseEnv.length > 0) {
        baseEnv.forEach(e => {
          const pair = splitEnvPair(e)
          if (pair) rows.push({ k: pair[0], v: installed.env_overrides?.[pair[0]] ?? pair[1] })
        })
      } else if (installed.env_overrides) {
        Object.entries(installed.env_overrides).forEach(([k, v]) => rows.push({ k, v }))
      }
      if (!cancelled) {
        setEnvRows(rows)
        setRestart(installed.restart_policy || installed.config?.restart || 'unless-stopped')
        setLoading(false)
      }
    }

    if (!installed.container_name) {
      loadFallback()
      return () => { cancelled = true }
    }

    api.containers.config(installed.container_name)
      .then(cfg => {
        if (cancelled) return
        setEnvRows(Object.entries(cfg.env || {}).map(([k, v]) => ({ k, v })))
        setRestart(cfg.restart_policy || 'unless-stopped')
        const p = portsFromConfig(cfg)
        setPorts(p); setOrigPorts(p); setHostNet(cfg.network_mode === 'host')
        setLoading(false)
      })
      .catch(loadFallback)
    return () => { cancelled = true }
  }, [installed])

  function setRow(i, field, val) {
    setEnvRows(rows => rows.map((r, idx) => idx === i ? { ...r, [field]: val } : r))
  }

  async function save() {
    setSaving(true); setError('')
    try {
      const env = {}
      envRows.forEach(({ k, v }) => { if (k.trim()) env[k.trim()] = v })
      const changedPorts = origPorts && !samePorts(ports, origPorts)
      if (changedPorts && ports.some(p => !p.host_port || !p.container_port)) {
        throw new Error('Preencha as duas portas de cada linha (no Raspberry e no container).')
      }
      await api.apps.reconfigure(installed.id, env, restart, changedPorts ? ports : undefined)
      notifyAppsChanged()
      onDone()
      onClose()
    } catch (e) { setError(e.message) }
    finally { setSaving(false) }
  }

  return (
    <Modal title={`Configurar ${installed.name}`} onClose={onClose}>
      {loading ? (
        <div className="py-8 text-center text-[#64748b] text-sm">Carregando configuração...</div>
      ) : (
        <div className="space-y-5">
          <IconField iconKey={installed.container_name || installed.id}
            defaultIcon={installed.default_icon_url || installed.template?.icon_url || installed.icon_url || ''} />
          {origPorts && <PortsEditor rows={ports} onChange={setPorts} hostNetwork={hostNet} />}
          <div>
            <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Restart Policy</label>
            <select value={restart} onChange={e => setRestart(e.target.value)}
              className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2">
              <option value="no">no</option>
              <option value="always">always</option>
              <option value="unless-stopped">unless-stopped</option>
              <option value="on-failure">on-failure</option>
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">Variáveis de Ambiente</label>
              <button onClick={() => setEnvRows(r => [...r, { k: '', v: '' }])}
                className="text-xs text-indigo-400 hover:text-indigo-300">+ Adicionar</button>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {envRows.map((row, i) => (
                <div key={i} className="flex gap-2">
                  <input value={row.k} onChange={e => setRow(i, 'k', e.target.value)} placeholder="KEY"
                    className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                  <input value={row.v} onChange={e => setRow(i, 'v', e.target.value)} placeholder="value"
                    className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2 font-mono" />
                  <button onClick={() => setEnvRows(r => r.filter((_, idx) => idx !== i))}
                    className="text-[#64748b] hover:text-red-400 px-1"><X size={14} /></button>
                </div>
              ))}
              {envRows.length === 0 && <p className="text-xs text-[#475569]">Nenhuma variável.</p>}
            </div>
          </div>
          {error && <p className="text-xs text-red-400">{error}</p>}
          <p className="text-xs text-yellow-400/80">⚠ O container será recriado mantendo os volumes{origPorts && !samePorts(ports, origPorts) ? ', com as portas novas' : ' e as portas'}.</p>
          <div className="flex gap-3">
            <button onClick={onClose} className="flex-1 py-2.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg text-sm hover:text-white">Cancelar</button>
            <button onClick={save} disabled={saving}
              className="flex-1 py-2.5 bg-[#6366f1] text-white rounded-lg text-sm hover:bg-[#4f46e5] disabled:opacity-40">
              {saving ? 'Salvando...' : 'Aplicar e Recriar'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

// ─── manual install modal ────────────────────────────────────────────────────
function ListField({ label, items, onChange, fields, placeholders }) {
  function add() { onChange([...items, Object.fromEntries(fields.map(f => [f, '']))]) }
  function remove(i) { onChange(items.filter((_, idx) => idx !== i)) }
  function set(i, field, val) { onChange(items.map((item, idx) => idx === i ? { ...item, [field]: val } : item)) }
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">{label}</label>
        <button type="button" onClick={add} className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300">
          <Plus size={12} />Add
        </button>
      </div>
      <div className="space-y-2">
        {items.map((item, i) => (
          <div key={i} className="flex gap-2 items-center">
            {fields.map(f => (
              <input key={f} value={item[f] || ''} onChange={e => set(i, f, e.target.value)}
                placeholder={placeholders?.[f] || f}
                className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-2 py-1.5 font-mono" />
            ))}
            <button type="button" onClick={() => remove(i)} className="text-[#64748b] hover:text-red-400"><X size={13} /></button>
          </div>
        ))}
        {items.length === 0 && <p className="text-xs text-[#475569]">Nenhum configurado.</p>}
      </div>
    </div>
  )
}

// ─── docker-compose parser ────────────────────────────────────────────────────
function parseCompose(text) {
  const result = {
    image: '', tag: 'latest', name: '', hostname: '',
    ports: [], volumes: [], env: [], network: 'bridge', networks: [], restart: 'unless-stopped',
    healthcheck: { test: [], interval: '30s', timeout: '10s', retries: 3, start_period: '0s' },
  }
  if (!text) return result

  const lines = text.split('\n')
  let currentSection = null
  let sectionIndent = -1
  let netItemIndent = -1
  let seenFirstImage = false
  let serviceIndent = -1

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim() || line.trim().startsWith('#')) continue

    const indent = line.search(/\S/)
    const trimmed = line.trim()

    // Stop after the first service block ends so multi-service files don't overwrite the main service
    if (seenFirstImage && serviceIndent >= 0 && indent <= serviceIndent && trimmed.endsWith(':')) {
      break
    }

    if (currentSection && indent <= sectionIndent && trimmed.includes(':')) {
      currentSection = null
      sectionIndent = -1
    }

    if (!currentSection) {
      if (trimmed.startsWith('image:')) {
        if (!seenFirstImage) {
          seenFirstImage = true
          serviceIndent = Math.max(0, indent - 2)
        }
        const full = trimmed.replace('image:', '').trim().replace(/["']/g, '')
        const colonIdx = full.lastIndexOf(':')
        if (colonIdx > 0 && (!full.includes('/') || colonIdx > full.lastIndexOf('/'))) {
          result.image = full.substring(0, colonIdx)
          result.tag   = full.substring(colonIdx + 1)
        } else {
          result.image = full
        }
      } else if (trimmed.startsWith('container_name:')) {
        result.name = trimmed.replace('container_name:', '').trim().replace(/["']/g, '')
      } else if (trimmed.startsWith('hostname:')) {
        result.hostname = trimmed.replace('hostname:', '').trim().replace(/["']/g, '')
      } else if (trimmed.startsWith('restart:')) {
        result.restart = trimmed.replace('restart:', '').trim().replace(/["']/g, '')
      } else if (trimmed.startsWith('network_mode:')) {
        const nm = trimmed.replace('network_mode:', '').trim().replace(/["']/g, '')
        if (nm) result.network = nm
      } else if (trimmed === 'ports:') {
        currentSection = 'ports'; sectionIndent = indent
      } else if (trimmed === 'volumes:') {
        currentSection = 'volumes'; sectionIndent = indent
      } else if (trimmed === 'environment:') {
        currentSection = 'environment'; sectionIndent = indent
      } else if (trimmed === 'healthcheck:') {
        currentSection = 'healthcheck'; sectionIndent = indent
      } else if (trimmed === 'networks:' && indent > 0) {
        currentSection = 'networks'; sectionIndent = indent; netItemIndent = -1
      }
      continue
    }

    if (currentSection === 'networks') {
      // List form "- pulse_default" or map form "pulse_default:" (aliases etc. below it are skipped)
      if (netItemIndent < 0) netItemIndent = indent
      if (indent === netItemIndent) {
        const nm = trimmed.replace(/^-\s*/, '').replace(/:.*$/, '').replace(/["']/g, '').trim()
        if (nm && !result.networks.includes(nm)) result.networks.push(nm)
      }
      continue
    }

    if (currentSection === 'ports') {
      const resp = trimmed.match(/^-\s*["']?(?:[\d.]+:)?(\d+):(\d+)(?:\/(tcp|udp))?["']?/)
      if (resp) result.ports.push({ host: resp[1], container: resp[2], protocol: resp[3] || 'tcp' })
    } else if (currentSection === 'volumes') {
      const resv = trimmed.match(/^-\s*["']?([^:'"]+):([^:'"#\s]+)(?::(ro|rw))?["']?/)
      if (resv) result.volumes.push({ host: resv[1].trim(), container: resv[2].trim(), mode: resv[3] || 'rw' })
    } else if (currentSection === 'healthcheck') {
      if (trimmed.startsWith('test:')) {
        const testStr = trimmed.replace('test:', '').trim()
        if (testStr.startsWith('[') && testStr.endsWith(']')) {
          try { result.healthcheck.test = JSON.parse(testStr.replace(/'/g, '"')) } catch {}
        } else if (testStr) {
          const clean = testStr.replace(/^["']|["']$/g, '')
          result.healthcheck.test = clean.startsWith('CMD-SHELL ')
            ? ['CMD-SHELL', clean.slice(10).trim()]
            : clean.startsWith('CMD ')
              ? ['CMD', ...clean.slice(4).trim().split(/\s+/)]
              : ['CMD-SHELL', clean]
        }
      } else if (trimmed.startsWith('interval:')) result.healthcheck.interval = trimmed.replace('interval:', '').trim()
      else if (trimmed.startsWith('timeout:')) result.healthcheck.timeout = trimmed.replace('timeout:', '').trim()
      else if (trimmed.startsWith('retries:')) result.healthcheck.retries = parseInt(trimmed.replace('retries:', '').trim(), 10) || 3
      else if (trimmed.startsWith('start_period:')) result.healthcheck.start_period = trimmed.replace('start_period:', '').trim()
    } else if (currentSection === 'environment') {
      const ml = trimmed.match(/^-\s*([\w.-]+)=(.*)/)
      if (ml) {
        result.env.push({ key: ml[1].trim(), value: ml[2].trim().replace(/^["']|["']$/g, '') })
      } else {
        const mm = trimmed.match(/^([\w.-]+):\s*(.*)/)
        if (mm && !['image', 'ports', 'volumes', 'environment', 'restart', 'networks', 'healthcheck', 'hostname', 'container_name'].includes(mm[1])) {
          result.env.push({ key: mm[1].trim(), value: mm[2].trim().replace(/^["']|["']$/g, '') })
        }
      }
    }
  }

  return result
}

function parseHealthcheckInput(raw) {
  const clean = (raw || '').trim()
  if (!clean) return []
  if (clean.startsWith('CMD-SHELL ')) return ['CMD-SHELL', clean.slice(10).trim()]
  if (clean.startsWith('CMD ')) return ['CMD', ...clean.slice(4).trim().split(/\s+/)]
  return ['CMD-SHELL', clean]
}

function ManualInstallModal({ onClose, onDone }) {
  const navigate = useNavigate()
  const [tab, setTab] = useState('form')
  const [composeText, setComposeText] = useState('')
  const [form, setForm] = useState({
    image: '', tag: 'latest', name: '', hostname: '', icon_url: '',
    network: 'bridge', restart: 'unless-stopped',
    webui_scheme: 'http', webui_port: '', webui_path: '/',
  })
  const [healthcheck, setHealthcheck] = useState({
    test: '', interval: '30s', timeout: '10s', retries: 3, start_period: '0s',
  })
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [ports, setPorts] = useState([])
  const [volumes, setVolumes] = useState([])
  const [env, setEnv] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [iconErr, setIconErr] = useState(false)
  const [dockerNetworks, setDockerNetworks] = useState([])
  const [extraNetworks, setExtraNetworks] = useState([])

  useEffect(() => {
    api.system.networks()
      .then(list => setDockerNetworks(list.filter(n => !['bridge', 'host', 'none'].includes(n.name))))
      .catch(() => {})
  }, [])

  function setF(k, v) { setForm(f => ({ ...f, [k]: v })) }

  const composeServices = useMemo(() => composeServiceNames(composeText), [composeText])
  // ${VAR} / ${VAR:?msg} with no default whose name looks like a secret: Pulse generates them
  const composeSecrets = useMemo(() => {
    const found = []
    for (const m of composeText.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?\?[^}]*)?\}/g)) {
      if (SECRET_NAME_RE.test(m[1]) && !found.includes(m[1])) found.push(m[1])
    }
    return found
  }, [composeText])
  const [stackName, setStackName] = useState('')

  async function installWholeCompose() {
    setLoading(true); setError('')
    try {
      await api.apps.installStack({ name: stackName.trim(), compose: composeText, icon_url: form.icon_url || '' })
      notifyAppsChanged()
      onDone()
      navigate('/')
    } catch (err) { setError(err.message); setLoading(false) }
  }

  function toggleExtra(name) {
    setExtraNetworks(list => list.includes(name) ? list.filter(n => n !== name) : [...list, name])
  }
  const isolatedNetwork = form.network === 'host' || form.network === 'none'

  function applyCompose() {
    const parsed = parseCompose(composeText)
    // Service "networks:" list: first one is the main network, the rest join as extras
    const composeNets = parsed.network === 'bridge' ? parsed.networks : []
    if (composeNets.length) setExtraNetworks(composeNets.slice(1))
    setForm(f => ({
      ...f,
      image:      parsed.image    || f.image,
      tag:        parsed.tag      || f.tag,
      name:       parsed.name     || f.name,
      hostname:   parsed.hostname || f.hostname,
      network:    composeNets[0] || parsed.network || f.network,
      restart:    parsed.restart  || f.restart,
      webui_port: f.webui_port || parsed.ports[0]?.host || '',
    }))
    if (parsed.healthcheck && parsed.healthcheck.test.length) {
      const t = parsed.healthcheck.test
      const displayTest = t[0] === 'CMD-SHELL' ? t.slice(1).join(' ') : t.join(' ')
      setHealthcheck({
        test: displayTest,
        interval: parsed.healthcheck.interval,
        timeout: parsed.healthcheck.timeout,
        retries: parsed.healthcheck.retries || 3,
        start_period: parsed.healthcheck.start_period,
      })
      setAdvancedOpen(true)
    }
    if (parsed.ports.length)   setPorts(parsed.ports)
    if (parsed.volumes.length) setVolumes(parsed.volumes)
    if (parsed.env.length)     setEnv(parsed.env)
    setTab('form')
  }

  async function submit(e) {
    e.preventDefault()
    if (!form.image.trim() || !form.name.trim()) { setError('Imagem e nome são obrigatórios'); return }
    setLoading(true); setError('')
    try {
      const hcTest = parseHealthcheckInput(healthcheck.test)
      await api.apps.customInstall({
        ...form,
        extra_networks: isolatedNetwork ? [] : extraNetworks.filter(n => n !== form.network),
        ports: ports.map(p => ({ host: p.host, container: p.container, protocol: p.protocol || 'tcp' })),
        volumes: volumes.map(v => ({ host: v.host, container: v.container, mode: v.mode || 'rw' })),
        env: env.map(ev => ({ key: ev.key, value: ev.value })),
        healthcheck: hcTest.length ? {
          test: hcTest,
          interval: healthcheck.interval || '30s',
          timeout: healthcheck.timeout || '10s',
          retries: parseInt(healthcheck.retries, 10) || 3,
          start_period: healthcheck.start_period || '0s',
        } : null,
      })
      notifyAppsChanged()
      onDone()
      navigate('/')
    } catch (err) { setError(err.message); setLoading(false) }
  }

  const inp = "w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-[#6366f1]"

  return (
    <Modal title="Instalar app manualmente" onClose={onClose} wide>
      <div className="flex gap-1 bg-[#0f1117] border border-[#2a2d3e] rounded-xl p-1 mb-5 w-fit">
        {[{ id: 'form', label: 'Preencher manualmente' }, { id: 'compose', label: 'Colar docker-compose' }].map(t => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)}
            className={`px-4 py-1.5 rounded-lg text-sm transition-colors ${tab === t.id ? 'bg-[#6366f1] text-white' : 'text-[#94a3b8] hover:text-white'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'compose' ? (
        <div className="space-y-4">
          <p className="text-xs text-[#64748b]">Cole seu arquivo <code className="text-indigo-400">docker-compose.yml</code> abaixo. Os campos serão preenchidos automaticamente.</p>
          <textarea value={composeText} onChange={e => setComposeText(e.target.value)}
            rows={16}
            placeholder={`services:\n  myapp:\n    image: myimage:latest\n    container_name: myapp\n    ports:\n      - "8080:80"\n    volumes:\n      - ./data:/data\n    environment:\n      - MY_VAR=value\n    restart: unless-stopped`}
            className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-xs font-mono rounded-lg px-3 py-3 resize-none focus:outline-none focus:border-[#6366f1]"
          />
          <button onClick={applyCompose} disabled={!composeText.trim()}
            className="w-full py-2.5 bg-[#6366f1] text-white rounded-lg text-sm font-medium hover:bg-[#4f46e5] disabled:opacity-40">
            Importar e preencher formulário →
          </button>
          {composeServices.length > 1 && (
            <div className="border border-indigo-500/30 bg-indigo-500/5 rounded-xl p-3 space-y-2">
              <p className="text-xs text-indigo-200">
                Este compose tem {composeServices.length} serviços ({composeServices.join(', ')}). O formulário instala só um.
                Para subir todos juntos, como um app só:
              </p>
              <input value={stackName} onChange={e => setStackName(e.target.value)} placeholder="Nome do app (ex.: Serviços de IA)"
                className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2" />
              {composeSecrets.length > 0 && (
                <p className="text-[11px] text-[#94a3b8]">
                  Vou gerar valores aleatórios para: <span className="font-mono text-indigo-300">{composeSecrets.join(', ')}</span>
                </p>
              )}
              <button type="button" onClick={installWholeCompose} disabled={loading || !stackName.trim()}
                className="w-full py-2 bg-[#2a2d3e] text-white rounded-lg text-sm hover:bg-[#3a3d4e] disabled:opacity-40">
                {loading ? 'Instalando...' : `Instalar o compose inteiro (${composeServices.length} serviços)`}
              </button>
              {error && <p className="text-xs text-red-400 whitespace-pre-wrap">{error}</p>}
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <div className="flex gap-3">
            <div className="flex-1">
              <label className="text-xs text-[#64748b] block mb-1">Docker Image *</label>
              <input value={form.image} onChange={e => setF('image', e.target.value)}
                placeholder="ghcr.io/owner/app" className={inp} />
            </div>
            <div className="w-28">
              <label className="text-xs text-[#64748b] block mb-1">Tag</label>
              <input value={form.tag} onChange={e => setF('tag', e.target.value)}
                placeholder="latest" className={inp} />
            </div>
          </div>

          <div className="flex gap-3 items-end">
            <div className="flex-[2]">
              <label className="text-xs text-[#64748b] block mb-1">Nome do App *</label>
              <input value={form.name} onChange={e => setF('name', e.target.value)}
                placeholder="meu-app" className={inp} />
            </div>
            <div className="flex-1">
              <label className="text-xs text-[#64748b] block mb-1">Hostname</label>
              <input value={form.hostname} onChange={e => setF('hostname', e.target.value)}
                placeholder="meu-app" className={inp} />
            </div>
            <div className="flex items-center gap-2">
              {form.icon_url && !iconErr && (
                <img src={form.icon_url} alt="" onError={() => setIconErr(true)}
                  className="w-9 h-9 rounded-xl object-cover bg-[#2a2d3e]" />
              )}
            </div>
          </div>

          <div>
            <label className="text-xs text-[#64748b] block mb-1">Icon URL</label>
            <input value={form.icon_url} onChange={e => { setF('icon_url', e.target.value); setIconErr(false) }}
              placeholder="https://..." className={inp} />
          </div>

          <div>
            <label className="text-xs text-[#64748b] block mb-1">Web UI</label>
            <div className="flex gap-2">
              <select value={form.webui_scheme} onChange={e => setF('webui_scheme', e.target.value)}
                className="bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-2 py-2 w-24">
                <option value="http">http://</option>
                <option value="https">https://</option>
              </select>
              <input value={form.webui_port} onChange={e => setF('webui_port', e.target.value)}
                placeholder="Porta" className="w-24 bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2" />
              <input value={form.webui_path} onChange={e => setF('webui_path', e.target.value)}
                placeholder="/" className="flex-1 bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2" />
            </div>
          </div>

          <div className="flex gap-3">
            <div className="flex-1">
              <label className="text-xs text-[#64748b] block mb-1">Network</label>
              <select value={form.network} onChange={e => setF('network', e.target.value)}
                className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2">
                <option value="bridge">bridge</option>
                <option value="host">host</option>
                <option value="none">none</option>
                {dockerNetworks.map(n => <option key={n.name} value={n.name}>{n.name}</option>)}
                {form.network && !['bridge', 'host', 'none'].includes(form.network) && !dockerNetworks.some(n => n.name === form.network) && (
                  <option value={form.network}>{form.network} (não existe ainda)</option>
                )}
              </select>
            </div>
            <div className="flex-1">
              <label className="text-xs text-[#64748b] block mb-1">Restart</label>
              <select value={form.restart} onChange={e => setF('restart', e.target.value)}
                className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2">
                <option value="unless-stopped">unless-stopped</option>
                <option value="always">always</option>
                <option value="on-failure">on-failure</option>
                <option value="no">no</option>
              </select>
            </div>
          </div>

          {!isolatedNetwork && dockerNetworks.some(n => n.name !== form.network) && (
            <div>
              <label className="text-xs text-[#64748b] block mb-1">Redes extras</label>
              <div className="flex flex-wrap gap-1.5">
                {dockerNetworks.filter(n => n.name !== form.network).map(n => {
                  const on = extraNetworks.includes(n.name)
                  return (
                    <button key={n.name} type="button" onClick={() => toggleExtra(n.name)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition-colors ${on ? 'bg-[#6366f1]/20 border-[#6366f1] text-white' : 'bg-[#0f1117] border-[#2a2d3e] text-[#94a3b8] hover:text-white'}`}>
                      {on ? '✓ ' : ''}{n.name}
                    </button>
                  )
                })}
              </div>
              <p className="text-[11px] text-[#475569] mt-1">Para o app achar outros containers pelo nome (ex.: pulse_default). Depois dá para mudar na tela do container.</p>
            </div>
          )}

          <ListField label="Ports" items={ports} onChange={setPorts}
            fields={['host', 'container', 'protocol']}
            placeholders={{ host: 'Host', container: 'Container', protocol: 'tcp' }} />

          <ListField label="Volumes" items={volumes} onChange={setVolumes}
            fields={['host', 'container', 'mode']}
            placeholders={{ host: './data ou /host/path', container: '/container/path', mode: 'rw' }} />

          <ListField label="Environment Variables" items={env} onChange={setEnv}
            fields={['key', 'value']}
            placeholders={{ key: 'KEY', value: 'value' }} />

          <div className="pt-2">
            <button type="button" onClick={() => setAdvancedOpen(!advancedOpen)}
              className="flex items-center gap-1.5 text-xs text-[#64748b] hover:text-[#94a3b8] transition-colors">
              {advancedOpen ? <ToggleRight size={16} className="text-indigo-400" /> : <ToggleLeft size={16} />}
              Configurações Avançadas (Healthcheck)
            </button>
            {advancedOpen && (
              <div className="mt-4 p-4 bg-[#0f1117] border border-[#2a2d3e] rounded-xl space-y-4">
                <div>
                  <label className="text-xs text-[#64748b] block mb-1">Healthcheck Command (ex: wget -q -O - http://localhost:8000)</label>
                  <input value={healthcheck.test} onChange={e => setHealthcheck({ ...healthcheck, test: e.target.value })}
                    placeholder="curl -f http://localhost/ || exit 1" className={inp} />
                  <p className="text-[10px] text-[#475569] mt-1">Deixe vazio para desativar o healthcheck personalizado.</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[#64748b] block mb-1">Intervalo (ex: 30s)</label>
                    <input value={healthcheck.interval} onChange={e => setHealthcheck({ ...healthcheck, interval: e.target.value })}
                      className={inp} />
                  </div>
                  <div>
                    <label className="text-xs text-[#64748b] block mb-1">Timeout (ex: 10s)</label>
                    <input value={healthcheck.timeout} onChange={e => setHealthcheck({ ...healthcheck, timeout: e.target.value })}
                      className={inp} />
                  </div>
                  <div>
                    <label className="text-xs text-[#64748b] block mb-1">Retentativas</label>
                    <input type="number" min="1" value={healthcheck.retries} onChange={e => setHealthcheck({ ...healthcheck, retries: e.target.value })}
                      className={inp} />
                  </div>
                  <div>
                    <label className="text-xs text-[#64748b] block mb-1">Start Period (ex: 40s)</label>
                    <input value={healthcheck.start_period} onChange={e => setHealthcheck({ ...healthcheck, start_period: e.target.value })}
                      className={inp} />
                  </div>
                </div>
              </div>
            )}
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}
          <button type="submit" disabled={loading}
            className="w-full py-2.5 bg-[#6366f1] text-white rounded-lg text-sm font-medium hover:bg-[#4f46e5] disabled:opacity-40">
            {loading ? 'Instalando...' : 'Instalar'}
          </button>
        </form>
      )}
    </Modal>
  )
}

// ─── Store Manager Modal ──────────────────────────────────────────────────────
function StoreManagerModal({ onClose, onRefresh }) {
  const [stores, setStores]       = useState([])
  const [loading, setLoading]     = useState(true)
  const [addOpen, setAddOpen]     = useState(false)
  const [newStore, setNewStore]   = useState({ id: '', name: '', url: '' })
  const [addError, setAddError]   = useState('')
  const [refreshing, setRefreshing] = useState({})

  async function loadStores() {
    setLoading(true)
    try { setStores(await api.stores.list()) }
    catch (e) { console.error(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { loadStores() }, [])

  async function toggle(store) {
    try {
      await api.stores.toggle(store.id, !store.enabled)
      bust('store_templates')
      await loadStores()
      onRefresh()
    } catch (e) { showError(e.message) }
  }

  async function remove(id) {
    if (!await confirmAction({ title: `Remover a loja "${id}"?`, message: 'Os apps dela somem da lista. Apps já instalados continuam funcionando.', confirmLabel: 'Remover', danger: true })) return
    try {
      await api.stores.remove(id)
      bust('store_templates')
      await loadStores()
      onRefresh()
    } catch (e) { showError(e.message) }
  }

  async function refreshOne(id) {
    setRefreshing(r => ({ ...r, [id]: true }))
    try {
      await api.stores.refresh(id)
      bust('store_templates')
      onRefresh()
    } catch (e) { showError(e.message) }
    finally { setRefreshing(r => ({ ...r, [id]: false })) }
  }

  async function addStore(e) {
    e.preventDefault()
    const id = (newStore.id || newStore.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')).replace(/^-|-$/g, '') || `store-${Date.now()}`
    setAddError('')
    try {
      await api.stores.add({ ...newStore, id })
      setNewStore({ id: '', name: '', url: '' })
      setAddOpen(false)
      bust('store_templates')
      await loadStores()
      onRefresh()
    } catch (err) { setAddError(err.message) }
  }

  const inp = "w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2 focus:outline-none focus:border-[#6366f1]"

  return (
    <Modal title="Gerenciar Lojas" onClose={onClose} wide>
      <div className="space-y-3">
        {loading ? (
          <div className="py-8 text-center text-[#64748b] text-sm">Carregando...</div>
        ) : stores.map(store => (
          <div key={store.id} className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${store.enabled ? 'bg-[#0f1117] border-[#2a2d3e]' : 'bg-[#0f1117]/50 border-[#2a2d3e]/50 opacity-60'}`}>
            <Store size={16} className="text-indigo-400 flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white">{store.name}</p>
              <p className="text-[10px] text-[#64748b] truncate">{store.url}</p>
            </div>
            <button onClick={() => refreshOne(store.id)} disabled={refreshing[store.id]}
              title="Atualizar" className="p-1.5 text-[#64748b] hover:text-white disabled:opacity-40">
              <RefreshCw size={13} className={refreshing[store.id] ? 'animate-spin' : ''} />
            </button>
            <button onClick={() => toggle(store)} title={store.enabled ? 'Desativar' : 'Ativar'}>
              {store.enabled
                ? <ToggleRight size={20} className="text-indigo-400" />
                : <ToggleLeft size={20} className="text-[#64748b]" />}
            </button>
            <button onClick={() => remove(store.id)} className="p-1.5 text-[#64748b] hover:text-red-400">
              <X size={13} />
            </button>
          </div>
        ))}

        {addOpen ? (
          <form onSubmit={addStore} className="border border-indigo-500/30 rounded-xl p-3 space-y-2 bg-indigo-500/5">
            <p className="text-xs font-medium text-indigo-300">Nova loja (ZIP)</p>
            <input value={newStore.name} onChange={e => setNewStore(s => ({ ...s, name: e.target.value }))}
              placeholder="Nome da loja" className={inp} />
            <input value={newStore.url} onChange={e => setNewStore(s => ({ ...s, url: e.target.value }))}
              placeholder="https://.../store.zip" className={inp} />
            {addError && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{addError}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => { setAddOpen(false); setAddError('') }}
                className="flex-1 py-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg text-xs hover:text-white">Cancelar</button>
              <button type="submit" disabled={!newStore.name.trim() || !newStore.url.trim()}
                className="flex-1 py-1.5 bg-indigo-600 text-white rounded-lg text-xs hover:bg-indigo-500 disabled:opacity-40">Adicionar</button>
            </div>
          </form>
        ) : (
          <button onClick={() => setAddOpen(true)}
            className="w-full py-2 border border-dashed border-[#2a2d3e] rounded-xl text-xs text-[#64748b] hover:text-white hover:border-white/20 transition-colors flex items-center justify-center gap-2">
            <Plus size={13} />Adicionar loja
          </button>
        )}
      </div>
    </Modal>
  )
}

// ─── App Card ─────────────────────────────────────────────────────────────────
function AppCard({ template, installed, onInstall, onUninstall, onStart, onStop, onUpdate, onConfigure, busy }) {
  const isInstalled = !!installed
  const status = installed?.status
  const isInstalling = status === 'installing' || status === 'updating'
  const isError = status === 'error'
  const storeName = template.store_name || template.source || template.category || 'local'

  return (
    <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-2xl p-5 flex flex-col gap-4 hover:border-[#3a3d4e] transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <AppIcon template={template} />
          <div className="min-w-0">
            <h3 className="font-semibold text-white text-sm leading-tight truncate">{template.name || template.id}</h3>
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full mt-1 inline-block ${categoryColors[template.category] || 'bg-[#2a2d3e] text-[#94a3b8]'}`}>
              {storeName}
            </span>
          </div>
        </div>
        {isInstalled && (
          <div className={`w-2 h-2 rounded-full flex-shrink-0 mt-1 ${
            status === 'running' ? 'bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]' :
            isInstalling ? 'bg-indigo-400 animate-pulse' :
            (status === 'exited' || isError) ? 'bg-red-400' : 'bg-yellow-400'
          }`} />
        )}
      </div>

      {isError && installed?.error ? (
        <p className="text-xs text-red-400/90 leading-relaxed flex-1 line-clamp-2 flex items-start gap-1.5" title={installed.error}>
          <AlertCircle size={13} className="flex-shrink-0 mt-0.5" />
          <span>{installed.error}</span>
        </p>
      ) : (
        <p className="text-xs text-[#64748b] leading-relaxed flex-1 line-clamp-2">{template.description || 'Aplicação Docker gerenciada pelo Pulse.'}</p>
      )}

      <div className="flex items-center justify-between pt-1 border-t border-[#2a2d3e]">
        <span className="text-xs text-[#64748b]">v{template.version || 'latest'}</span>
        <div className="flex items-center gap-1">
          {!isInstalled ? (
            <button onClick={() => onInstall(template)} disabled={busy}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#6366f1] text-white text-xs rounded-lg hover:bg-[#4f46e5] disabled:opacity-40">
              <Download size={12} />Instalar
            </button>
          ) : isInstalling ? (
            <span className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-500/15 text-indigo-300 text-xs rounded-lg">
              <Loader2 size={12} className="animate-spin" />{status === 'updating' ? 'Aplicando...' : 'Instalando...'}
            </span>
          ) : isError ? (
            <>
              {!template.is_custom && (
                <button onClick={() => onInstall(template)} disabled={busy}
                  className="flex items-center gap-1 px-2.5 py-1.5 bg-[#6366f1] text-white text-xs rounded-lg hover:bg-[#4f46e5] disabled:opacity-40">
                  Tentar novamente
                </button>
              )}
              <button onClick={() => onUninstall(template.id, template.name)} disabled={busy}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-red-500/10 text-red-400 text-xs rounded-lg hover:bg-red-500/20 disabled:opacity-40">
                <Trash2 size={12} />Limpar
              </button>
            </>
          ) : (
            <>
              {status !== 'running' && (
                <button onClick={() => onStart(template.id)} disabled={busy} title="Iniciar"
                  className="p-1.5 rounded-lg text-green-400 hover:bg-green-500/10 disabled:opacity-40"><Play size={13} /></button>
              )}
              {status === 'running' && (
                <button onClick={() => onStop(template.id)} disabled={busy} title="Parar"
                  className="p-1.5 rounded-lg text-yellow-400 hover:bg-yellow-500/10 disabled:opacity-40"><Square size={13} /></button>
              )}
              <button onClick={() => onConfigure(installed)} disabled={busy} title="Configurar"
                className="p-1.5 rounded-lg text-[#94a3b8] hover:bg-[#2a2d3e] hover:text-white disabled:opacity-40"><Settings size={13} /></button>
              <button onClick={() => onUpdate(template.id, template.name)} disabled={busy} title="Atualizar imagem"
                className="p-1.5 rounded-lg text-blue-400 hover:bg-blue-500/10 disabled:opacity-40"><ArrowUpCircle size={13} /></button>
              <button onClick={() => onUninstall(template.id, template.name)} disabled={busy}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-red-500/10 text-red-400 text-xs rounded-lg hover:bg-red-500/20 disabled:opacity-40">
                <Trash2 size={12} />Remover
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── page ─────────────────────────────────────────────────────────────────────
const CACHE_TTL = 5 * 60 * 1000
const PAGE_SIZE = 48
// Last store list kept in the browser: shown at once on open, then refreshed in the background
const LS_TEMPLATES_KEY = 'pulse_store_templates_v1'

function readSavedTemplates() {
  try {
    const raw = localStorage.getItem(LS_TEMPLATES_KEY)
    if (!raw) return null
    const saved = JSON.parse(raw)
    return Array.isArray(saved?.data) ? saved.data : null
  } catch { return null }
}

function saveTemplates(data) {
  try {
    localStorage.setItem(LS_TEMPLATES_KEY, JSON.stringify({ t: Date.now(), data }))
  } catch {
    // Quota exceeded or private mode: just skip the browser copy
    try { localStorage.removeItem(LS_TEMPLATES_KEY) } catch {}
  }
}

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export default function AppStore() {
  const [templates, setTemplates]                 = useState(() => readSavedTemplates() || [])
  const [installed, setInstalled]                 = useState({})
  const [stores, setStores]                       = useState([])
  const [busy, setBusy]                           = useState({})
  const [loading, setLoading]                     = useState(() => !readSavedTemplates())
  const [query, setQuery]                         = useState('')
  const filter                                    = useDebounced(query, 200)
  const [visibleCount, setVisibleCount]           = useState(PAGE_SIZE)
  const [storeTab, setStoreTab]                   = useState('all')
  const [installModal, setInstallModal]           = useState(null)
  const [configModal, setConfigModal]             = useState(null)
  const [manualInstallOpen, setManualInstallOpen] = useState(false)
  const [storeManagerOpen, setStoreManagerOpen]   = useState(false)

  async function loadStores() {
    try { setStores(await api.stores.list()) } catch (e) { console.error(e) }
  }

  async function load(force = false, silent = false) {
    if (!silent) setLoading(true)
    try {
      if (force) bust('store_templates', 'store_installed')
      const [tmpl, inst] = await Promise.all([
        memCache('store_templates', CACHE_TTL, api.apps.templates),
        memCache('store_installed', 5000, api.apps.installed),
      ])
      setTemplates(tmpl)
      saveTemplates(tmpl)
      const map = {}
      inst.forEach(a => { map[a.id] = a })
      setInstalled(map)
    } catch (e) { console.error(e) }
    finally { if (!silent) setLoading(false) }
  }

  useEffect(() => {
    // With a saved list on screen, refresh quietly instead of showing the spinner
    load(false, templates.length > 0)
    loadStores()
    const onAppsChanged = () => load(true, true)
    window.addEventListener('pulse-apps-changed', onAppsChanged)
    return () => window.removeEventListener('pulse-apps-changed', onAppsChanged)
  }, [])

  // Auto-poll while any app is installing
  const hasInstalling = Object.values(installed).some(a => a.status === 'installing' || a.status === 'updating')
  useEffect(() => {
    if (!hasInstalling) return
    const timer = setInterval(() => {
      bust('store_installed')
      load(false, true)
    }, 3000)
    return () => clearInterval(timer)
  }, [hasInstalling])

  async function act(id, fn) {
    setBusy(b => ({ ...b, [id]: true }))
    try {
      await fn()
      notifyAppsChanged()
      await load(false, true)
    } catch (e) { showError(e.message) }
    finally { setBusy(b => ({ ...b, [id]: false })) }
  }

  async function handleUninstall(id, displayName) {
    const app = installed[id]
    if (app?.status === 'error') {
      act(id, () => api.apps.uninstall(id, false))
      return
    }
    const { ok, checked } = await askConfirm({
      title: `Remover "${displayName || id}"?`,
      message: 'Os containers do app são removidos.',
      confirmLabel: 'Remover',
      danger: true,
      checkbox: { label: 'Apagar também os dados do app (não dá para desfazer)' },
    })
    if (!ok) return
    act(id, () => api.apps.uninstall(id, checked))
  }

  const [refreshingAll, setRefreshingAll] = useState(false)
  async function handleRefreshAll() {
    if (refreshingAll) return
    // Keep the current list on screen; reload it only after the stores finished refreshing
    setRefreshingAll(true)
    if (templates.length === 0) setLoading(true)
    try {
      await api.stores.refreshAll()
      await load(true, templates.length > 0)
    } catch (e) {
      console.error(e)
      setLoading(false)
    } finally {
      setRefreshingAll(false)
    }
  }

  const fixedTabs = [
    { id: 'all',       label: 'Todos' },
    { id: 'installed', label: 'Instalados' },
    { id: 'local',     label: 'Local' },
  ]
  const storeTabs = stores.filter(s => s.enabled).map(s => ({ id: s.id, label: s.name }))
  const allTabs = [...fixedTabs, ...storeTabs]

  const filtered = useMemo(() => {
    // Merge custom / orphan installed apps so they appear in "Instalados"
    let catalog = templates
    if (storeTab === 'installed') {
      const templateIds = new Set(templates.map(t => t.id))
      const synthetic = Object.values(installed)
        .filter(a => !templateIds.has(a.id))
        .map(a => a.template || {
          id: a.id,
          name: a.name || a.id,
          description: a.kind === 'stack'
            ? `App de vários serviços (docker compose -p ${a.project || a.id})`
            : a.config?.image ? `Container customizado (${a.config.image})` : 'App instalado manualmente',
          version: a.version || 'latest',
          category: 'custom',
          source: 'custom',
          store_name: 'Custom',
          icon_url: a.icon_url || '',
          is_custom: true,
        })
      catalog = [...templates, ...synthetic]
    }
    const q = filter.trim().toLowerCase()
    return catalog.filter(t => {
      const match = !q || (t.name || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q)
      if (!match) return false
      if (storeTab === 'installed') return Boolean(installed[t.id])
      if (storeTab === 'local')     return !t.source
      if (storeTab === 'all')       return true
      return t.source === storeTab || t.category === storeTab
    })
  }, [templates, installed, storeTab, filter])

  // Draw the grid in pages: hundreds of cards at once make phones and the Pi's browser crawl
  useEffect(() => { setVisibleCount(PAGE_SIZE) }, [storeTab, filter])
  const visible = filtered.slice(0, visibleCount)

  return (
    <div className="h-full overflow-y-auto p-6 space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">App Store</h1>
          <p className="text-sm text-[#94a3b8] mt-0.5">
            {Object.keys(installed).length} instalados · {templates.length} disponíveis · {stores.filter(s => s.enabled).length} lojas
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setStoreManagerOpen(true)}
            className="flex items-center gap-2 px-3 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs transition-colors">
            <Store size={13} />Lojas
          </button>
          <button onClick={() => setManualInstallOpen(true)}
            className="flex items-center gap-2 px-3 py-2 bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] text-xs transition-colors">
            <PlusCircle size={13} />Instalar Manualmente
          </button>
          <button onClick={handleRefreshAll} disabled={refreshingAll}
            className="flex items-center gap-2 px-3 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs transition-colors disabled:opacity-60">
            <RefreshCw size={13} className={refreshingAll ? 'animate-spin' : ''} />{refreshingAll ? 'Atualizando...' : 'Atualizar'}
          </button>
        </div>
      </div>

      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748b]" />
        <input type="text" placeholder="Buscar apps..." value={query} onChange={e => setQuery(e.target.value)}
          className="w-full bg-[#1a1d27] border border-[#2a2d3e] rounded-lg pl-9 pr-4 py-2.5 text-sm text-white placeholder-[#64748b] focus:outline-none focus:border-[#6366f1]" />
      </div>

      <div className="flex gap-1 bg-[#1a1d27] border border-[#2a2d3e] rounded-xl p-1 overflow-x-auto">
        {allTabs.map(t => (
          <button key={t.id} onClick={() => setStoreTab(t.id)}
            className={`px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-colors flex-shrink-0 ${storeTab === t.id ? 'bg-[#6366f1] text-white' : 'text-[#94a3b8] hover:text-white'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex flex-col items-center gap-3 py-16 text-[#64748b]">
          <RefreshCw size={24} className="animate-spin opacity-40" />
          <p className="text-sm">Carregando lojas...</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visible.map(t => (
            <AppCard key={t.id} template={t} installed={installed[t.id]}
              onInstall={setInstallModal}
              onUninstall={handleUninstall}
              onStart={(id) => act(id, () => api.apps.start(id))}
              onStop={(id) => act(id, () => api.apps.stop(id))}
              onUpdate={async (id, name) => { if (await confirmAction({ title: `Atualizar "${name || id}"?`, message: 'Baixa a imagem mais recente e recria o app. Os dados continuam.', confirmLabel: 'Atualizar' })) act(id, () => api.apps.update(id)) }}
              onConfigure={setConfigModal}
              busy={busy[t.id]}
            />
          ))}
          {filtered.length === 0 && (
            <div className="col-span-full text-center text-[#64748b] py-12">
              <Package size={32} className="mx-auto mb-3 opacity-30" />
              Nenhum app encontrado
            </div>
          )}
          {filtered.length > visible.length && (
            <div className="col-span-full flex justify-center pt-2">
              <button onClick={() => setVisibleCount(c => c + PAGE_SIZE)}
                className="px-4 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs transition-colors">
                Carregar mais ({filtered.length - visible.length} restantes)
              </button>
            </div>
          )}
        </div>
      )}

      {installModal && (
        <InstallModal template={installModal} onClose={() => setInstallModal(null)}
          onDone={() => { setInstallModal(null); load(false, true) }} />
      )}
      {configModal && (configModal.kind === 'stack' ? (
        <StackEditModal installed={configModal} onClose={() => setConfigModal(null)}
          onDone={() => { setConfigModal(null); load(false, true) }} />
      ) : (
        <ReconfigureModal installed={configModal} onClose={() => setConfigModal(null)}
          onDone={() => { setConfigModal(null); load(false, true) }} />
      ))}
      {manualInstallOpen && (
        <ManualInstallModal onClose={() => setManualInstallOpen(false)}
          onDone={() => { setManualInstallOpen(false); load(false, true) }} />
      )}
      {storeManagerOpen && (
        <StoreManagerModal onClose={() => { setStoreManagerOpen(false); loadStores() }}
          onRefresh={() => load(true, true)} />
      )}
    </div>
  )
}
