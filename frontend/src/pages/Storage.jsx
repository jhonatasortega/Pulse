import { useEffect, useState, useRef, useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api } from '../api'
import { auth } from '../auth'
import { openTerminalAt } from './Terminal'
import {
  RefreshCw, HardDrive, Database, Folder, File, FileText, ChevronRight,
  Upload, FolderPlus, Trash2, Edit2, Download, ArrowLeft,
  LayoutGrid, LayoutList, X, Save, Copy, Scissors,
  FilePlus, ArrowLeft as Back, AlertTriangle, TerminalSquare, Link2, Check,
} from 'lucide-react'
import { askConfirm, confirmAction, showError as toastError, showNotice } from '../components/Feedback'

// ─── helpers ──────────────────────────────────────────────────────────────────
// Clipboard that also works over plain http on the local network (no navigator.clipboard there)
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch {}
  document.body.removeChild(ta)
  return ok
}

function fmt(bytes) {
  if (bytes == null) return '—'
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1)} TB`
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)} KB`
  return `${bytes} B`
}
function fmtDate(ts) {
  if (!ts) return ''
  return new Date(ts * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
}
const TEXT_EXTS = new Set([
  'txt','md','json','yaml','yml','toml','ini','conf','cfg','env',
  'sh','bash','py','js','ts','jsx','tsx','html','css','xml','log',
  'dockerfile','gitignore','sql','csv','service','properties',
])
function isText(name) {
  if (!name) return false
  const lower = name.toLowerCase()
  if (lower === 'dockerfile' || lower === 'makefile' || lower.startsWith('.env') || lower === '.gitignore') return true
  if (!lower.includes('.')) return false
  const ext = lower.split('.').pop()
  return TEXT_EXTS.has(ext)
}

function validateSimpleName(raw) {
  const n = (raw || '').trim()
  if (!n) return 'Informe um nome'
  if (n === '.' || n === '..' || n.includes('/') || n.includes('\\')) return 'Nome inválido (não use / ou ..)'
  return ''
}

function Bar({ percent, warn = 70, crit = 85 }) {
  const color = percent > crit ? 'bg-red-500' : percent > warn ? 'bg-yellow-500' : 'bg-indigo-500'
  return (
    <div className="w-full bg-[#2a2d3e] rounded-full h-1.5 mt-2">
      <div className={`h-1.5 rounded-full transition-all ${color}`} style={{ width: `${Math.min(Math.max(percent || 0, 0), 100)}%` }} />
    </div>
  )
}

// ─── modals ───────────────────────────────────────────────────────────────────
function RenameModal({ entry, onClose, onDone }) {
  const [name, setName] = useState(entry.name)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  async function save() {
    const vErr = validateSimpleName(name)
    if (vErr) { setErr(vErr); return }
    setSaving(true); setErr('')
    try { await api.files.rename(entry.path, name.trim()); onDone(); onClose() }
    catch (e) { setErr(e.message) }
    finally { setSaving(false) }
  }
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
      <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl w-full max-w-sm p-6 space-y-4">
        <h2 className="text-sm font-semibold text-white">Renomear</h2>
        <input value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && save()}
          className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2"
          autoFocus />
        {err && <p className="text-xs text-red-400">{err}</p>}
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
          <button onClick={save} disabled={saving || !name.trim()}
            className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">Renomear</button>
        </div>
      </div>
    </div>
  )
}

function MkdirModal({ currentPath, onClose, onDone }) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  async function save() {
    const vErr = validateSimpleName(name)
    if (vErr) { setErr(vErr); return }
    setSaving(true); setErr('')
    try { await api.files.mkdir(`${currentPath.replace(/\/$/, '')}/${name.trim()}`); onDone(); onClose() }
    catch (e) { setErr(e.message) }
    finally { setSaving(false) }
  }
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
      <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl w-full max-w-sm p-6 space-y-4">
        <h2 className="text-sm font-semibold text-white">Nova Pasta</h2>
        <input value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && save()}
          placeholder="Nome da pasta"
          className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2" autoFocus />
        {err && <p className="text-xs text-red-400">{err}</p>}
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
          <button onClick={save} disabled={saving || !name.trim()}
            className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">Criar</button>
        </div>
      </div>
    </div>
  )
}

function NewFileModal({ currentPath, onClose, onDone }) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  async function save() {
    const vErr = validateSimpleName(name)
    if (vErr) { setErr(vErr); return }
    setSaving(true); setErr('')
    try { await api.files.writeText(`${currentPath.replace(/\/$/, '')}/${name.trim()}`, '', false); onDone(); onClose() }
    catch (e) { setErr(e.message) }
    finally { setSaving(false) }
  }
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
      <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl w-full max-w-sm p-6 space-y-4">
        <h2 className="text-sm font-semibold text-white">Novo Arquivo</h2>
        <input value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && save()}
          placeholder="nome.txt"
          className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2" autoFocus />
        {err && <p className="text-xs text-red-400">{err}</p>}
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
          <button onClick={save} disabled={saving || !name.trim()}
            className="px-4 py-2 text-sm bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-50">Criar</button>
        </div>
      </div>
    </div>
  )
}

function EditorModal({ entry, onClose, onSaved }) {
  const [content, setContent]     = useState('')
  const [loading, setLoading]     = useState(true)
  const [saving, setSaving]       = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [err, setErr]             = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true); setErr('')
    api.files.read(entry.path)
      .then(res => {
        if (cancelled) return
        setContent(res.content || '')
        setTruncated(Boolean(res.truncated))
      })
      .catch(e => { if (!cancelled) setErr(e.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [entry.path])

  async function handleSave() {
    if (truncated || saving) return
    setSaving(true); setErr('')
    try {
      await api.files.writeText(entry.path, content, true)
      onSaved()
      onClose()
    } catch (e) {
      setErr(e.message)
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      handleSave()
    }
  }

  return (
    <div className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-[#1a1d27] border border-[#2a2d3e] rounded-2xl w-full max-w-3xl h-[80vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[#2a2d3e] flex items-center justify-between flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white truncate">{entry.name}</h2>
            <p className="text-[11px] text-[#64748b] font-mono truncate">{entry.path}</p>
          </div>
          <div className="flex items-center gap-2">
            {!truncated && !loading && (
              <button
                onClick={handleSave}
                disabled={saving}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#6366f1] hover:bg-[#4f46e5] text-white rounded-lg text-xs font-medium disabled:opacity-50"
              >
                <Save size={13} /> {saving ? 'Salvando...' : 'Salvar'}
              </button>
            )}
            <button onClick={onClose} className="p-1.5 text-[#94a3b8] hover:text-white"><X size={16} /></button>
          </div>
        </div>

        {truncated && (
          <div className="px-5 py-2 bg-yellow-500/10 border-b border-yellow-500/20 flex items-center gap-2 text-xs text-yellow-300 flex-shrink-0">
            <AlertTriangle size={14} />
            Arquivo maior que 512 KB — exibindo pré-visualização somente leitura para evitar perda de dados.
          </div>
        )}

        {err && (
          <div className="px-5 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-400 flex-shrink-0">
            {err}
          </div>
        )}

        <div className="flex-1 min-h-0 flex flex-col">
          {loading ? (
            <div className="flex-1 flex items-center justify-center text-sm text-[#64748b]">Carregando arquivo...</div>
          ) : (
            <textarea
              value={content}
              readOnly={truncated}
              onChange={e => setContent(e.target.value)}
              onKeyDown={onKeyDown}
              spellCheck={false}
              className="flex-1 w-full bg-[#0f1117] text-[#e2e8f0] font-mono text-xs p-4 resize-none focus:outline-none leading-relaxed"
            />
          )}
        </div>
      </div>
    </div>
  )
}

function MountModal({ disk, onClose, onDone }) {
  const safeSlug = String(disk.label || disk.name || 'disk').trim().replace(/\s+/g, '-').replace(/[^a-zA-Z0-9_.-]/g, '') || 'disk'
  const [mountpoint, setMountpoint] = useState(`/mnt/${safeSlug}`)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  async function mount() {
    const mp = mountpoint.trim()
    if (/\s/.test(mp)) {
      setErr('O ponto de montagem não pode conter espaços.')
      return
    }
    setSaving(true); setErr('')
    try {
      await api.storage.mount(disk.uuid, mp, disk.fstype, disk.device)
      onDone()
      onClose()
    } catch (e) {
      setErr(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
      <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl w-full max-w-sm p-6 space-y-4">
        <h2 className="text-sm font-semibold text-white">Montar Disco</h2>
        <div className="space-y-1">
          <p className="text-[10px] text-[#64748b] uppercase font-bold">DISCO</p>
          <p className="text-xs text-white bg-[#0f1117] p-2 rounded border border-[#2a2d3e]">
            {disk.label || disk.name} ({disk.device}) <br/>
            <span className="text-[#64748b]">{disk.uuid || 'Sem UUID (usará dispositivo)'}</span>
          </p>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] text-[#64748b] uppercase font-bold">PONTO DE MONTAGEM</label>
          <input value={mountpoint} onChange={e => setMountpoint(e.target.value)}
            className="w-full bg-[#0f1117] border border-[#2a2d3e] text-white text-sm rounded-lg px-3 py-2"
            autoFocus />
          <p className="text-[10px] text-[#64748b]">Use /mnt/... ou /media/... (sem espaços). Será persistido no /etc/fstab.</p>
        </div>
        {err && <p className="text-xs text-red-400">{err}</p>}
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-[#94a3b8] hover:text-white">Cancelar</button>
          <button onClick={mount} disabled={saving || !mountpoint.trim()}
            className="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-500 disabled:opacity-50">
            {saving ? 'Montando...' : 'Confirmar Montagem'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── context menu ─────────────────────────────────────────────────────────────
function ContextMenu({ x, y, entry, clipboard, onAction, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    function handler(e) { if (ref.current && !ref.current.contains(e.target)) onClose() }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onClose])

  const items = entry
    ? [
        ...(entry.type === 'dir' || isText(entry.name)
          ? [{ label: entry.type === 'dir' ? 'Abrir pasta' : 'Editar texto', action: 'open', icon: entry.type === 'dir' ? '📁' : '📄' }]
          : []),
        { label: 'Copiar', action: 'copy', icon: '📋' },
        { label: 'Recortar', action: 'cut', icon: '✂️' },
        { label: 'Copiar caminho', action: 'copypath', icon: '🔗' },
        ...(entry.type === 'dir' && auth.isAdmin() ? [{ label: 'Abrir terminal aqui', action: 'terminal', icon: '⌨️' }] : []),
        ...(clipboard ? [{ label: 'Colar aqui', action: 'paste', icon: '📌' }] : []),
        null,
        { label: 'Renomear', action: 'rename', icon: '✏️' },
        entry.type === 'file' ? { label: 'Download', action: 'download', icon: '⬇️' } : null,
        null,
        { label: 'Excluir', action: 'delete', icon: '🗑️', danger: true },
      ].filter((item, idx, arr) => item !== null || (idx > 0 && arr[idx - 1] !== null))
    : [
        { label: 'Nova Pasta', action: 'mkdir', icon: '📁' },
        { label: 'Novo Arquivo', action: 'newfile', icon: '📄' },
        { label: 'Copiar caminho', action: 'copypath', icon: '🔗' },
        ...(auth.isAdmin() ? [{ label: 'Abrir terminal aqui', action: 'terminal', icon: '⌨️' }] : []),
        ...(clipboard ? [{ label: 'Colar', action: 'paste', icon: '📌' }] : []),
      ]

  return (
    <div ref={ref}
      className="fixed z-[999] bg-[#1a1d27] border border-[#2a2d3e] rounded-xl shadow-2xl py-1.5 min-w-[180px]"
      style={{ left: x, top: y }}>
      {items.map((item, i) =>
        item === null ? (
          <div key={i} className="my-1 border-t border-[#2a2d3e]" />
        ) : (
          <button key={item.action} onClick={() => { onAction(item.action, entry); onClose() }}
            className={`w-full text-left px-4 py-2 text-xs flex items-center gap-2.5 hover:bg-[#2a2d3e] transition-colors ${item.danger ? 'text-red-400' : 'text-[#94a3b8]'}`}>
            <span>{item.icon}</span>{item.label}
          </button>
        )
      )}
    </div>
  )
}

// ─── file browser ──────────────────────────────────────────────────────────────
// Window to choose the folder that copied or moved items go to
function DestinationPicker({ mode, startPath, count, onPick, onClose }) {
  const [listing, setListing] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function open(p) {
    setLoading(true); setError('')
    try { setListing(await api.files.browse(p)) } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { open(startPath) }, [startPath]) // eslint-disable-line

  const dirs = (listing?.entries || []).filter(e => e.type === 'dir')
  const verb = mode === 'copy' ? 'Copiar' : 'Mover'

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true"
        className="bg-[#13151f] border border-[#2a2d3e] rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[80vh]"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2d3e] flex-shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white">{verb} {count === 1 ? '1 item' : `${count} itens`} para…</p>
            <p className="text-xs text-[#64748b] mt-0.5">Clique numa pasta para entrar; depois use “{verb} aqui”.</p>
          </div>
          <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={16} /></button>
        </div>
        <div className="px-5 pt-3 flex items-center gap-2 text-xs flex-shrink-0">
          <button disabled={!listing?.parent || loading} onClick={() => open(listing.parent)}
            className="p-1.5 rounded-lg bg-[#2a2d3e] text-[#94a3b8] hover:text-white disabled:opacity-40" title="Pasta de cima">
            <ArrowLeft size={13} />
          </button>
          <span className="font-mono text-[#94a3b8] truncate" title={listing?.path}>{listing?.path || startPath}</span>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3 min-h-[160px]">
          {loading ? <p className="text-xs text-[#64748b]">Carregando…</p>
            : error ? <p className="text-xs text-red-400">{error}</p>
            : dirs.length === 0 ? <p className="text-xs text-[#475569]">Nenhuma pasta aqui dentro.</p>
            : (
              <div className="space-y-1">
                {dirs.map(d => (
                  <button key={d.path} onClick={() => open(d.path)}
                    className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left text-xs text-white hover:bg-[#2a2d3e]">
                    <Folder size={14} className="text-indigo-400 flex-shrink-0" /><span className="truncate">{d.name}</span>
                  </button>
                ))}
              </div>
            )}
        </div>
        <div className="px-5 py-4 border-t border-[#2a2d3e] flex justify-end gap-2 flex-shrink-0">
          <button onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs text-[#94a3b8] border border-[#2a2d3e] hover:text-white">Cancelar</button>
          <button disabled={!listing || loading} onClick={() => onPick(listing.path)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-[#6366f1] hover:bg-[#4f46e5] disabled:opacity-40">
            {verb} aqui
          </button>
        </div>
      </div>
    </div>
  )
}

function FileBrowser({ initialPath, onBack, clipboard, setClipboard }) {
  const [dir, setDir] = useState(null)
  const [path, setPath] = useState(initialPath)
  const [loading, setLoading] = useState(false)
  const [fatalError, setFatalError] = useState('')
  const [error, setError] = useState('')
  const [viewMode, setViewMode] = useState('list')
  const [contextMenu, setContextMenu] = useState(null)
  const [renameTarget, setRenameTarget] = useState(null)
  const [mkdirOpen, setMkdirOpen] = useState(false)
  const [newFileOpen, setNewFileOpen] = useState(false)
  const [editorTarget, setEditorTarget] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [deleting, setDeleting] = useState(false)
  const [pickDest, setPickDest] = useState(null) // 'copy' | 'move': choosing where the selection goes
  const anchorRef = useRef(null)
  const uploadRef = useRef(null)
  const errTimerRef = useRef(null)
  const copiedTimerRef = useRef(null)
  const [copied, setCopied] = useState(false)
  const navigate = useNavigate()
  const isAdmin = auth.isAdmin()

  async function copyPath(p) {
    if (await copyText(p)) {
      setCopied(true)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopied(false), 1500)
    } else {
      showError(`O navegador não deixou copiar. O caminho é: ${p}`)
    }
  }

  function openTerminalHere(p) {
    openTerminalAt(p)
    navigate('/terminal')
  }

  useEffect(() => {
    return () => {
      if (errTimerRef.current) clearTimeout(errTimerRef.current)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }
  }, [])

  function showError(msg) {
    if (errTimerRef.current) clearTimeout(errTimerRef.current)
    setError(msg)
    errTimerRef.current = setTimeout(() => setError(''), 5000)
  }

  const browse = useCallback(async (p) => {
    setLoading(true)
    setFatalError('')
    try {
      const data = await api.files.browse(p)
      setDir(data)
      setPath(data.path)
      setSelected(new Set())
      anchorRef.current = null
    } catch (e) {
      if (!dir) setFatalError(e.message)
      else showError(e.message)
    } finally {
      setLoading(false)
    }
  }, [dir])

  useEffect(() => { browse(initialPath) }, [initialPath]) // eslint-disable-line

  // ─── Selection: one click selects, Ctrl/⌘ adds or removes, Shift selects a range ───────
  function clickEntry(e, entry, index) {
    const list = dir?.entries || []
    setSelected(prev => {
      if (e.shiftKey && anchorRef.current != null) {
        const from = list.findIndex(x => x.path === anchorRef.current)
        if (from >= 0) {
          const [a, b] = from < index ? [from, index] : [index, from]
          const next = (e.ctrlKey || e.metaKey) ? new Set(prev) : new Set()
          list.slice(a, b + 1).forEach(x => next.add(x.path))
          return next
        }
      }
      anchorRef.current = entry.path
      if (e.ctrlKey || e.metaKey) {
        const next = new Set(prev)
        next.has(entry.path) ? next.delete(entry.path) : next.add(entry.path)
        return next
      }
      return new Set([entry.path])
    })
  }

  function toggleEntry(entry) {
    anchorRef.current = entry.path
    setSelected(prev => {
      const next = new Set(prev)
      next.has(entry.path) ? next.delete(entry.path) : next.add(entry.path)
      return next
    })
  }

  function toggleAll() {
    const list = dir?.entries || []
    setSelected(prev => (prev.size === list.length ? new Set() : new Set(list.map(x => x.path))))
  }

  // The item right-clicked, or the whole selection when that item is part of it
  function actionTargets(entry) {
    if (entry && selected.has(entry.path) && selected.size > 1) return entries.filter(x => selected.has(x.path))
    return entry ? [entry] : []
  }

  // Copy or move items into destDir. Asks first only when names already exist there.
  async function transfer(op, items, destDir) {
    if (!items.length) return false
    const verb = op === 'copy' ? 'Copiar' : 'Mover'
    const parentOf = p => p.replace(/\/[^/]+\/?$/, '') || '/'
    let existing = new Set()
    try {
      const listing = await api.files.browse(destDir)
      existing = new Set((listing.entries || []).map(x => x.name))
      destDir = listing.path || destDir
    } catch (e) { showError(e.message); return false }
    // Same folder: a copy becomes "name (cópia)" and a move does nothing, so neither is a conflict
    const conflicts = items.filter(x => existing.has(x.name) && parentOf(x.path) !== destDir)
    let overwrite = false
    if (conflicts.length) {
      const names = conflicts.slice(0, 5).map(x => `• ${x.name}${x.type === 'dir' ? '/' : ''}`).join('\n')
      const more = conflicts.length > 5 ? `\ne mais ${conflicts.length - 5}` : ''
      const res = await askConfirm({
        title: `${verb} ${items.length === 1 ? `"${items[0].name}"` : `${items.length} itens`} para ${destDir}?`,
        message: `${conflicts.length === 1 ? 'Já existe lá um item com esse nome' : `Já existem lá ${conflicts.length} itens com os mesmos nomes`}:\n${names}${more}`,
        confirmLabel: verb,
        checkbox: { label: conflicts.length === 1
          ? 'Substituir o que já existe (sem marcar, ele fica como está e não é trocado)'
          : `Substituir os ${conflicts.length} que já existem (sem marcar, eles ficam como estão e não são trocados)` },
      })
      if (!res.ok) return false
      overwrite = res.checked
    }
    const conflictPaths = new Set(conflicts.map(x => x.path))
    let done = 0, skipped = 0
    const failed = []
    for (const item of items) {
      const isConflict = conflictPaths.has(item.path)
      if (isConflict && !overwrite) { skipped++; continue }
      if (op === 'move' && parentOf(item.path) === destDir) continue  // already in that folder
      try {
        if (op === 'copy') await api.files.copy(item.path, destDir, isConflict)
        else await api.files.move(item.path, destDir, isConflict)
        done++
      } catch (e) { failed.push(`${item.name}: ${e.message}`) }
    }
    const past = op === 'copy' ? 'copiado' : 'movido'
    if (failed.length) showError(`Não consegui ${verb.toLowerCase()} ${failed.length} de ${items.length}: ${failed.slice(0, 3).join('; ')}`)
    else if (done) showNotice(`${done} ${done === 1 ? `item ${past}` : `itens ${past}s`} para ${destDir}${skipped ? ` (${skipped} pulado${skipped === 1 ? '' : 's'})` : ''}`)
    if (op === 'move') setSelected(new Set())
    browse(path)
    return !failed.length
  }

  async function deleteSelected() {
    const list = (dir?.entries || []).filter(x => selected.has(x.path))
    if (!list.length || deleting) return
    const names = list.slice(0, 5).map(x => `• ${x.name}${x.type === 'dir' ? '/' : ''}`).join('\n')
    const more = list.length > 5 ? `\ne mais ${list.length - 5}` : ''
    const dirs = list.filter(x => x.type === 'dir').length
    const ok = await confirmAction({
      title: list.length === 1 ? `Apagar "${list[0].name}"?` : `Apagar ${list.length} itens?`,
      message: `${names}${more}${dirs ? `\n\n${dirs === 1 ? 'A pasta é apagada' : 'As pastas são apagadas'} com tudo o que tem dentro.` : ''}`,
      confirmLabel: list.length === 1 ? 'Apagar' : `Apagar ${list.length}`,
      danger: true,
    })
    if (!ok) return
    setDeleting(true)
    const failed = []
    for (const item of list) {
      try { await api.files.delete(item.path) } catch (e) { failed.push(`${item.name}: ${e.message}`) }
    }
    setDeleting(false)
    if (failed.length) showError(`Não consegui apagar ${failed.length} de ${list.length}: ${failed.slice(0, 3).join('; ')}`)
    browse(path)
  }

  // Esc limpa a seleção, Delete apaga (com confirmação), Ctrl/⌘+A seleciona tudo
  useEffect(() => {
    function onKey(e) {
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (renameTarget || mkdirOpen || newFileOpen || editorTarget || document.querySelector('[role="dialog"]')) return
      if (e.key === 'Escape' && selected.size) { setSelected(new Set()); return }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size && isAdmin) { e.preventDefault(); deleteSelected(); return }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && (dir?.entries || []).length) {
        e.preventDefault()
        setSelected(new Set((dir?.entries || []).map(x => x.path)))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render so it sees the current selection

  function handleContextMenu(e, entry = null) {
    e.preventDefault()
    e.stopPropagation()
    if (entry && !selected.has(entry.path)) { setSelected(new Set([entry.path])); anchorRef.current = entry.path }
    const margin = 8
    const menuW = 190, menuH = 320
    let x = e.clientX, y = e.clientY
    if (x + menuW > window.innerWidth) x = Math.max(margin, window.innerWidth - menuW - margin)
    if (y + menuH > window.innerHeight) y = Math.max(margin, window.innerHeight - menuH - margin)
    setContextMenu({ x, y, entry })
  }

  async function handleAction(action, entry) {
    switch (action) {
      case 'open':
        if (!entry) break
        if (entry.type === 'dir') browse(entry.path)
        else if (isText(entry.name)) setEditorTarget(entry)
        break
      case 'copy': setClipboard({ entries: actionTargets(entry), op: 'copy' }); break
      case 'cut':  setClipboard({ entries: actionTargets(entry), op: 'cut' });  break
      case 'paste':
        if (!clipboard) break
        if (await transfer(clipboard.op === 'copy' ? 'copy' : 'move', clipboard.entries, path) && clipboard.op === 'cut') {
          setClipboard(null)
        }
        break
      case 'rename': setRenameTarget(entry); break
      case 'delete':
        if (entry && selected.has(entry.path) && selected.size > 1) { await deleteSelected(); break }
        if (!await confirmAction({ title: `Apagar "${entry.name}"?`, message: entry.type === 'dir' ? 'A pasta e tudo o que tem dentro serão apagados.' : 'O arquivo será apagado.', confirmLabel: 'Apagar', danger: true })) break
        try { await api.files.delete(entry.path); browse(path) } catch (e) { showError(e.message) }
        break
      case 'download':
        try { await api.files.download(entry.path) } catch (e) { showError(e.message) }
        break
      case 'copypath': copyPath(entry ? entry.path : path); break
      case 'terminal': openTerminalHere(entry && entry.type === 'dir' ? entry.path : path); break
      case 'mkdir': setMkdirOpen(true); break
      case 'newfile': setNewFileOpen(true); break
    }
  }

  async function handleUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await api.files.upload(path, file)
      browse(path)
    } catch (err) {
      showError(err.message)
    } finally {
      e.target.value = ''
    }
  }

  const entries = dir?.entries || []

  return (
    <div className="flex flex-col h-full" onContextMenu={e => handleContextMenu(e, null)}>
      {error && (
        <div className="mb-3 px-4 py-2.5 bg-red-500/10 border border-red-500/20 rounded-xl text-xs text-red-400 flex-shrink-0">
          {error}
        </div>
      )}
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4 flex-shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={onBack}
            className="p-1.5 rounded-lg text-[#64748b] hover:text-white hover:bg-[#2a2d3e]" title="Voltar ao Armazenamento">
            <Back size={16} />
          </button>
          {dir?.parent && (
            <button onClick={() => browse(dir.parent)}
              className="p-1.5 rounded-lg text-[#64748b] hover:text-white hover:bg-[#2a2d3e]" title="Pasta acima">
              <ArrowLeft size={16} />
            </button>
          )}
          {/* Breadcrumb */}
          <div className="flex items-center gap-1 text-sm flex-wrap">
            {(dir?.breadcrumb || []).map((crumb, i, arr) => (
              <span key={crumb.path} className="flex items-center gap-1">
                {i > 0 && <ChevronRight size={12} className="text-[#475569]" />}
                <button onClick={() => i < arr.length - 1 && browse(crumb.path)}
                  className={i === arr.length - 1 ? 'text-white font-medium text-xs' : 'text-[#64748b] hover:text-white text-xs'}>
                  {crumb.name}
                </button>
              </span>
            ))}
          </div>
          {clipboard && (
            <span className="text-xs text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full flex items-center gap-1">
              {clipboard.op === 'copy' ? <Copy size={10} /> : <Scissors size={10} />}
              {clipboard.entries.length === 1 ? clipboard.entries[0].name : `${clipboard.entries.length} itens`}
              <button onClick={() => handleAction('paste')} className="ml-1 underline hover:text-white">Colar</button>
              <button onClick={() => setClipboard(null)} className="ml-1 hover:text-white"><X size={10} /></button>
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={() => copyPath(path)} title={path}
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs">
            {copied ? <Check size={13} className="text-green-400" /> : <Link2 size={13} />}
            {copied ? 'Copiado' : 'Copiar caminho'}
          </button>
          {isAdmin && (
            <button onClick={() => openTerminalHere(path)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs">
              <TerminalSquare size={13} />Abrir terminal aqui
            </button>
          )}
          <button onClick={() => setMkdirOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs">
            <FolderPlus size={13} />Nova Pasta
          </button>
          <button onClick={() => setNewFileOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white text-xs">
            <FilePlus size={13} />Novo Arquivo
          </button>
          <button onClick={() => uploadRef.current?.click()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] text-xs">
            <Upload size={13} />Upload
          </button>
          <input ref={uploadRef} type="file" className="hidden" onChange={handleUpload} />
          <button onClick={() => browse(path)} className="p-1.5 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white" title="Atualizar">
            <RefreshCw size={13} />
          </button>
          <div className="flex rounded-lg overflow-hidden border border-[#2a2d3e]">
            <button onClick={() => setViewMode('list')}
              className={`p-1.5 ${viewMode === 'list' ? 'bg-[#6366f1] text-white' : 'bg-[#1a1d27] text-[#64748b] hover:text-white'}`}>
              <LayoutList size={14} />
            </button>
            <button onClick={() => setViewMode('grid')}
              className={`p-1.5 ${viewMode === 'grid' ? 'bg-[#6366f1] text-white' : 'bg-[#1a1d27] text-[#64748b] hover:text-white'}`}>
              <LayoutGrid size={14} />
            </button>
          </div>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex items-center gap-3 px-3 py-2 bg-indigo-500/10 border border-indigo-500/30 rounded-xl text-xs text-indigo-200 flex-shrink-0">
          <span className="font-medium">{selected.size} {selected.size === 1 ? 'item selecionado' : 'itens selecionados'}</span>
          <button onClick={() => setPickDest('copy')} disabled={deleting}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#2a2d3e] text-white hover:bg-[#3a3d4e] disabled:opacity-50">
            <Copy size={12} />Copiar para…
          </button>
          <button onClick={() => setPickDest('move')} disabled={deleting}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#2a2d3e] text-white hover:bg-[#3a3d4e] disabled:opacity-50">
            <Scissors size={12} />Mover para…
          </button>
          {isAdmin && (
            <button onClick={deleteSelected} disabled={deleting}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-600/90 text-white hover:bg-red-500 disabled:opacity-50">
              <Trash2 size={12} />{deleting ? 'Apagando…' : 'Excluir'}
            </button>
          )}
          <button onClick={() => setSelected(new Set())} className="ml-auto text-[#94a3b8] hover:text-white">Limpar seleção</button>
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center text-[#64748b]">Carregando...</div>
      ) : fatalError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center">
          <p className="text-sm text-red-400">{fatalError}</p>
          <button onClick={onBack} className="px-4 py-2 bg-[#2a2d3e] text-white rounded-lg text-xs hover:bg-[#3a3d4e]">
            Voltar ao Armazenamento
          </button>
        </div>
      ) : viewMode === 'list' ? (
        <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl overflow-auto flex-1 min-h-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#2a2d3e]">
                <th className="w-8 pl-4 py-3">
                  <input type="checkbox" aria-label="Selecionar tudo" className="accent-indigo-500 cursor-pointer"
                    checked={entries.length > 0 && selected.size === entries.length}
                    ref={el => { if (el) el.indeterminate = selected.size > 0 && selected.size < entries.length }}
                    onChange={toggleAll} />
                </th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Nome</th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Tamanho</th>
                <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Modificado</th>
                <th className="text-right px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2a2d3e]">
              {entries.map((entry, index) => (
                <tr key={entry.path}
                  className={`transition-colors cursor-pointer select-none ${selected.has(entry.path) ? 'bg-indigo-500/15 hover:bg-indigo-500/20' : 'hover:bg-[#2a2d3e]/30'}`}
                  onClick={e => clickEntry(e, entry, index)}
                  onDoubleClick={() => {
                    if (entry.type === 'dir') browse(entry.path)
                    else if (isText(entry.name)) setEditorTarget(entry)
                  }}
                  onContextMenu={e => handleContextMenu(e, entry)}>
                  <td className="w-8 pl-4 py-3" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Selecionar ${entry.name}`} className="accent-indigo-500 cursor-pointer"
                      checked={selected.has(entry.path)} onChange={() => toggleEntry(entry)} />
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      {entry.type === 'dir'
                        ? <Folder size={16} className="text-indigo-400 flex-shrink-0" />
                        : <File size={16} className="text-[#64748b] flex-shrink-0" />}
                      <span className={entry.type === 'dir' ? 'text-white font-medium text-sm' : 'text-[#94a3b8] text-sm'}>
                        {entry.name}
                      </span>
                    </div>
                  </td>
                  <td className="px-5 py-3 text-[#64748b] text-xs">{entry.type === 'dir' ? '—' : fmt(entry.size)}</td>
                  <td className="px-5 py-3 text-[#64748b] text-xs">{fmtDate(entry.modified)}</td>
                  <td className="px-5 py-3">
                    <div className="flex items-center justify-end gap-1" onClick={e => e.stopPropagation()}>
                      {isText(entry.name) && entry.type === 'file' && (
                        <button onClick={() => setEditorTarget(entry)}
                          className="p-1.5 rounded-lg text-[#64748b] hover:text-indigo-400 hover:bg-indigo-500/10" title="Editar texto">
                          <FileText size={13} />
                        </button>
                      )}
                      {entry.type === 'file' && (
                        <button onClick={() => api.files.download(entry.path).catch(e => showError(e.message))}
                          className="p-1.5 rounded-lg text-[#64748b] hover:text-indigo-400 hover:bg-indigo-500/10" title="Download">
                          <Download size={13} />
                        </button>
                      )}
                      <button onClick={() => setRenameTarget(entry)}
                        className="p-1.5 rounded-lg text-[#64748b] hover:text-yellow-400 hover:bg-yellow-500/10" title="Renomear">
                        <Edit2 size={13} />
                      </button>
                      <button onClick={() => handleAction('delete', entry)}
                        className="p-1.5 rounded-lg text-[#64748b] hover:text-red-400 hover:bg-red-500/10" title="Excluir">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr><td colSpan={5} className="px-5 py-12 text-center text-[#64748b]">Pasta vazia</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex-1 overflow-auto min-h-0">
          {entries.length === 0 ? (
            <p className="text-center text-[#64748b] py-12">Pasta vazia</p>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-6 xl:grid-cols-8 gap-3">
              {entries.map((entry, index) => (
                <div key={entry.path}
                  className={`group relative flex flex-col items-center gap-1.5 p-2 rounded-xl cursor-pointer transition-colors select-none ${
                    selected.has(entry.path) ? 'bg-indigo-500/20 ring-1 ring-indigo-500/50' : 'hover:bg-[#2a2d3e]/60'}`}
                  onClick={e => clickEntry(e, entry, index)}
                  onDoubleClick={() => {
                    if (entry.type === 'dir') browse(entry.path)
                    else if (isText(entry.name)) setEditorTarget(entry)
                  }}
                  onContextMenu={e => handleContextMenu(e, entry)}>
                  <input type="checkbox" aria-label={`Selecionar ${entry.name}`}
                    className={`absolute top-1.5 left-1.5 accent-indigo-500 cursor-pointer ${selected.has(entry.path) ? '' : 'opacity-0 group-hover:opacity-100'}`}
                    checked={selected.has(entry.path)}
                    onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
                    onChange={() => toggleEntry(entry)} />
                  <div className="w-12 h-12 flex items-center justify-center">
                    {entry.type === 'dir'
                      ? <Folder size={40} className="text-indigo-400" />
                      : <File size={40} className="text-[#64748b]" />}
                  </div>
                  <p className="text-[10px] text-center text-[#94a3b8] leading-tight break-all line-clamp-2 w-full">
                    {entry.name}
                  </p>
                  {entry.type === 'file' && (
                    <p className="text-[9px] text-[#475569]">{fmt(entry.size)}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      {renameTarget && <RenameModal entry={renameTarget} onClose={() => setRenameTarget(null)} onDone={() => browse(path)} />}
      {mkdirOpen && <MkdirModal currentPath={path} onClose={() => setMkdirOpen(false)} onDone={() => browse(path)} />}
      {newFileOpen && <NewFileModal currentPath={path} onClose={() => setNewFileOpen(false)} onDone={() => browse(path)} />}
      {editorTarget && <EditorModal entry={editorTarget} onClose={() => setEditorTarget(null)} onSaved={() => browse(path)} />}
      {pickDest && (
        <DestinationPicker mode={pickDest} startPath={path} count={selected.size}
          onClose={() => setPickDest(null)}
          onPick={async dest => {
            const op = pickDest
            setPickDest(null)
            await transfer(op, entries.filter(x => selected.has(x.path)), dest)
          }} />
      )}
      {contextMenu && (
        <ContextMenu {...contextMenu} clipboard={clipboard}
          onAction={handleAction} onClose={() => setContextMenu(null)} />
      )}
    </div>
  )
}

// ─── main Storage page ─────────────────────────────────────────────────────────
export default function Storage() {
  const location = useLocation()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [browsePath, setBrowsePath] = useState(location.state?.browsePath || null)
  const [clipboard, setClipboard] = useState(null)
  const [mountTarget, setMountTarget] = useState(null)

  useEffect(() => {
    if (location.state?.browsePath) {
      setBrowsePath(location.state.browsePath)
    }
  }, [location.state?.browsePath])

  async function load() {
    setLoading(true)
    try { setData(await api.storage.info()) }
    catch (e) { console.error(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [])

  async function handleUnmount(mp) {
    if (!await confirmAction({ title: `Desmontar ${mp}?`, message: 'O disco sai do Pulse e do fstab do Pi. Os arquivos dele não são apagados.', confirmLabel: 'Desmontar', danger: true })) return
    try {
      await api.storage.unmount(mp)
      load()
    } catch (e) {
      toastError(e.message)
    }
  }

  if (browsePath) {
    return (
      <div className="p-6 h-full flex flex-col overflow-y-auto">
        <FileBrowser
          key={browsePath}
          initialPath={browsePath}
          onBack={() => setBrowsePath(null)}
          clipboard={clipboard}
          setClipboard={setClipboard}
        />
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-white">Armazenamento</h1>
          <p className="text-sm text-[#94a3b8] mt-0.5">Discos e volumes Docker · clique em um disco para explorar</p>
        </div>
        <button onClick={load}
          className="flex items-center gap-2 px-3 py-2 bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white hover:bg-[#3a3d4e] transition-colors text-sm">
          <RefreshCw size={14} />Atualizar
        </button>
      </div>

      {loading ? (
        <div className="text-center text-[#64748b] py-16">Carregando...</div>
      ) : !data ? (
        <div className="text-center text-red-400 py-16">Erro ao carregar dados de armazenamento</div>
      ) : (
        <>
          {/* Disks */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <HardDrive size={16} className="text-[#64748b]" />
              <h2 className="text-sm font-semibold text-white uppercase tracking-wider">Discos Montados</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {data.disks.map((disk, i) => (
                <div key={i}
                  className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl p-5 group flex flex-col relative overflow-hidden">
                  <div className="flex-1 cursor-pointer" onClick={() => setBrowsePath(disk.mountpoint)}>
                    <div className="flex items-start justify-between mb-1">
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
                    <Bar percent={disk.percent} />
                    <div className="flex justify-between mt-3 text-xs text-[#64748b]">
                      <span>{fmt(disk.used)} usado</span>
                      <span>{fmt(disk.free)} livre</span>
                      <span>{fmt(disk.total)} total</span>
                    </div>
                  </div>
                  {(disk.mountpoint.startsWith('/mnt/') || disk.mountpoint.startsWith('/media/')) && (
                     <button
                       onClick={() => handleUnmount(disk.mountpoint)}
                       className="absolute top-2 right-2 p-1.5 opacity-0 group-hover:opacity-100 hover:text-red-400 bg-[#0f1117]/80 rounded-lg transition-opacity" title="Desmontar e remover do fstab">
                       <Trash2 size={12} />
                     </button>
                  )}
                </div>
              ))}
              {data.disks.length === 0 && <p className="text-[#64748b] text-sm">Nenhum disco montado.</p>}
            </div>
          </section>

          {/* Available */}
          {(data.available || []).length > 0 && (
          <section>
            <div className="flex items-center gap-2 mb-4">
              <HardDrive size={16} className="text-indigo-400" />
              <h2 className="text-sm font-semibold text-white uppercase tracking-wider">Discos Disponíveis (Não Montados)</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {data.available.map((disk, i) => (
                <div key={i} className="bg-[#1a1d27] border border-dashed border-[#2a2d3e] rounded-xl p-4 flex items-center justify-between">
                   <div>
                      <p className="text-sm font-medium text-white">{disk.label || disk.name}</p>
                      <p className="text-[10px] text-[#64748b] uppercase font-mono">{disk.device} · {disk.size}</p>
                   </div>
                   <button
                     onClick={() => setMountTarget(disk)}
                     className="px-3 py-1.5 bg-indigo-500/10 text-indigo-400 hover:bg-indigo-500 hover:text-white rounded-lg text-xs font-medium transition-all">
                     Montar
                   </button>
                </div>
              ))}
            </div>
          </section>
          )}

          <section>
            <div className="flex items-center gap-2 mb-4">
              <Database size={16} className="text-[#64748b]" />
              <h2 className="text-sm font-semibold text-white uppercase tracking-wider">
                Volumes Docker
                <span className="ml-2 text-xs font-normal text-[#64748b]">({data.volumes.length})</span>
              </h2>
            </div>
            <div className="bg-[#1a1d27] border border-[#2a2d3e] rounded-xl overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#2a2d3e]">
                    <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Nome</th>
                    <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Driver</th>
                    <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Tamanho</th>
                    <th className="text-left px-5 py-3 text-xs text-[#64748b] font-medium uppercase tracking-wider">Mount Point</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2a2d3e]">
                  {data.volumes.map((vol, i) => (
                    <tr key={i}
                      className={`transition-colors ${vol.mountpoint ? 'hover:bg-[#2a2d3e]/30 cursor-pointer' : 'opacity-60'}`}
                      onClick={() => vol.mountpoint && setBrowsePath(vol.mountpoint)}>
                      <td className="px-5 py-3 font-medium text-white text-xs truncate max-w-[200px]">{vol.name}</td>
                      <td className="px-5 py-3 text-[#64748b] text-xs">{vol.driver}</td>
                      <td className="px-5 py-3 text-[#94a3b8] text-xs">{fmt(vol.size)}</td>
                      <td className="px-5 py-3 text-[#475569] font-mono text-xs truncate max-w-[200px]">{vol.mountpoint || '—'}</td>
                    </tr>
                  ))}
                  {data.volumes.length === 0 && (
                    <tr><td colSpan={4} className="px-5 py-8 text-center text-[#64748b]">Nenhum volume</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {mountTarget && <MountModal disk={mountTarget} onClose={() => setMountTarget(null)} onDone={load} />}
    </div>
  )
}
