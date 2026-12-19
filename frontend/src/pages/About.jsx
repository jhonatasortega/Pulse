import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { auth } from '../auth'
import { RefreshCw, ExternalLink, ChevronDown, ChevronRight, ArrowUpCircle, Tag, WifiOff, X, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react'
import { confirmAction } from '../components/Feedback'

// ─── Markdown mínimo para as notas de versão (sem HTML cru) ───────────────────
const INLINE_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g

function Inline({ text }) {
  return text.split(INLINE_RE).map((part, i) => {
    if (!part) return null
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="text-white font-semibold">{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="px-1 py-0.5 rounded bg-[#0f1117] text-indigo-300 text-[11px]">{part.slice(1, -1)}</code>
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)
    if (link) {
      return /^https:\/\//.test(link[2])
        ? <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-indigo-300 hover:underline">{link[1]}</a>
        : <span key={i}>{link[1]}</span>
    }
    return <span key={i}>{part}</span>
  })
}

function ReleaseNotes({ text }) {
  if (!text) return <p className="text-xs text-[#64748b] italic">Sem notas para esta versão.</p>

  const blocks = []
  let list = null
  let code = null
  const flushList = () => { if (list) { blocks.push({ type: 'ul', items: list }); list = null } }

  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (code) {
      if (raw.trim().startsWith('```')) { blocks.push({ type: 'pre', text: code.join('\n') }); code = null }
      else code.push(raw)
      continue
    }
    const line = raw.trim()
    if (line.startsWith('```')) { flushList(); code = []; continue }
    if (!line) { flushList(); continue }
    const h = line.match(/^#{1,6}\s+(.*)$/)
    if (h) { flushList(); blocks.push({ type: 'h', text: h[1] }); continue }
    const li = line.match(/^[-*]\s+(.*)$/)
    if (li) { (list ||= []).push(li[1]); continue }
    flushList()
    blocks.push({ type: 'p', text: line })
  }
  flushList()
  if (code) blocks.push({ type: 'pre', text: code.join('\n') })

  return (
    <div className="space-y-2 text-xs text-[#94a3b8] leading-relaxed">
      {blocks.map((b, i) => {
        if (b.type === 'h') return <p key={i} className="text-[11px] font-semibold text-white/80 uppercase tracking-wider pt-1">{b.text}</p>
        if (b.type === 'ul') return (
          <ul key={i} className="space-y-1 list-disc pl-4 marker:text-[#475569]">
            {b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}
          </ul>
        )
        if (b.type === 'pre') return <pre key={i} className="bg-[#0f1117] border border-[#2a2d3e] rounded-lg p-2 text-[11px] text-[#cbd5e1] overflow-x-auto">{b.text}</pre>
        return <p key={i}><Inline text={b.text} /></p>
      })}
    </div>
  )
}

function fmtDate(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return d && m && y ? `${d}/${m}/${y}` : iso
}

// ─── Atualizar o próprio Pulse ───────────────────────────────────────────────
// The backend pulls the release image and a helper container swaps Pulse; while that happens the
// API goes away for a few seconds, so this polls /api/health until the new version answers.
const STEP_LABEL = {
  pulling:  'Baixando a imagem nova…',
  starting: 'Preparando a troca…',
  swapping: 'Trocando o container do Pulse…',
  checking: 'Esperando o Pulse novo responder…',
}

// The four steps on the bar; "starting" and "swapping" are both the swap
const STEPS = [
  { label: 'Baixar',    states: ['pulling'] },
  { label: 'Trocar',    states: ['starting', 'swapping'] },
  { label: 'Verificar', states: ['checking'] },
  { label: 'Pronto',    states: ['done'] },
]

function fmtMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`
}

function UpdateProgress({ step, progress, downloaded, total, message }) {
  const current = Math.max(0, STEPS.findIndex(s => s.states.includes(step)))
  const pulling = step === 'pulling'
  const pct = Math.max(0, Math.min(100, progress || 0))
  return (
    <div className="space-y-2 text-xs text-indigo-200 bg-indigo-500/10 border border-indigo-500/30 rounded-xl px-3 py-2.5">
      <ol className="flex items-center gap-1">
        {STEPS.map((s, i) => (
          <li key={s.label} className="flex-1 flex items-center gap-1 min-w-0">
            <span className={`flex-shrink-0 w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-semibold ${
              i < current ? 'bg-indigo-500 text-white' : i === current ? 'border border-indigo-300 text-indigo-100' : 'border border-[#334155] text-[#64748b]'
            }`}>
              {i < current ? <CheckCircle2 size={10} /> : i + 1}
            </span>
            <span className={`truncate text-[11px] ${i <= current ? 'text-indigo-100' : 'text-[#64748b]'}`}>{s.label}</span>
          </li>
        ))}
      </ol>
      <div className="h-1.5 rounded-full bg-[#1e2130] overflow-hidden">
        {pulling
          ? <div className="h-full bg-indigo-500 transition-[width] duration-700" style={{ width: `${pct}%` }} />
          : <div className="h-full w-full bg-indigo-500/70 animate-pulse" />}
      </div>
      <p className="flex items-center gap-2">
        <Loader2 size={12} className="animate-spin flex-shrink-0" />
        <span className="truncate">
          {pulling
            ? `Baixando a imagem: ${pct}%${total > 0 ? ` (${fmtMB(Math.min(downloaded || 0, total))} de ${fmtMB(total)})` : ''}`
            : message}
        </span>
      </p>
    </div>
  )
}

function UpdateBox({ latestTag, currentTag }) {
  const target = (latestTag || '').replace(/^v/, '')
  const [phase, setPhase] = useState('idle') // idle | running | done | failed
  const [message, setMessage] = useState('')
  const [logs, setLogs] = useState('')
  const [step, setStep] = useState('pulling')
  const [pull, setPull] = useState({ progress: 0, downloaded: 0, total: 0 })
  const timer = useRef(null)
  const startedAt = useRef(0)

  useEffect(() => {
    // An update started before this panel was opened (or before a reload)
    api.system.updateStatus().then(s => {
      if (['pulling', 'starting', 'swapping', 'checking'].includes(s.state) && s.target === target) {
        setPhase('running'); setStep(s.state); setMessage(STEP_LABEL[s.state] || ''); startedAt.current = Date.now(); poll()
      } else if (s.state === 'failed' && s.target === target) {
        setPhase('failed'); setMessage(s.message || ''); setLogs(s.logs || '')
      }
    }).catch(() => {})
    return () => { if (timer.current) clearTimeout(timer.current) }
  }, []) // eslint-disable-line

  // Each check gives up after 5 s: while the container is swapped, a request to the old Pulse can
  // hang forever, and a hung request used to leave this screen stuck on "atualizando".
  function withTimeout(promise, ms = 5000) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])
  }

  function finish() {
    setStep('done'); setPhase('done'); setMessage(`Pulse atualizado para v${target}. Recarregando…`)
    setTimeout(() => window.location.reload(), 2500)
  }

  function poll() {
    timer.current = setTimeout(async () => {
      if (Date.now() - startedAt.current > 10 * 60 * 1000) {
        setPhase('failed')
        setMessage('A atualização passou de 10 minutos sem o Pulse novo responder. Confira no Pi com "docker ps" e "docker logs pulse_backend".')
        return
      }
      try {
        const h = await withTimeout(api.health())
        if (h.version === target) { finish(); return }
      } catch {
        // Pulse is down for a moment while the container is swapped
        setStep('swapping')
        setMessage(STEP_LABEL.swapping)
        poll()
        return
      }
      try {
        const s = await withTimeout(api.system.updateStatus())
        if (s.state === 'failed') {
          setPhase('failed'); setMessage(s.message || 'A atualização falhou'); setLogs(s.logs || '')
          return
        }
        if (s.state === 'done' && s.current_version === target) { finish(); return }
        if (s.state) setStep(s.state)
        if (s.state === 'pulling') {
          setPull({ progress: s.progress || 0, downloaded: s.downloaded_bytes || 0, total: s.total_bytes || 0 })
        }
        setMessage(STEP_LABEL[s.state] || 'Atualizando…')
      } catch {
        setStep('swapping')
        setMessage(STEP_LABEL.swapping)
      }
      poll()
    }, 3000)
  }

  async function start() {
    if (!await confirmAction({
      title: `Atualizar o Pulse de ${currentTag} para ${latestTag}?`,
      message: 'O Pulse fica fora do ar por alguns segundos durante a troca. Se a versão nova não subir, a atual volta sozinha.',
      confirmLabel: 'Atualizar',
    })) return
    setPhase('running'); setMessage(STEP_LABEL.pulling); setLogs('')
    setStep('pulling'); setPull({ progress: 0, downloaded: 0, total: 0 })
    startedAt.current = Date.now()
    try {
      await api.system.startUpdate(target)
      poll()
    } catch (e) {
      setPhase('failed'); setMessage(e.message)
    }
  }

  if (!auth.isAdmin()) return null

  return (
    <div className="space-y-2">
      {phase === 'idle' && (
        <button onClick={start}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-[#6366f1] text-white rounded-xl text-xs font-medium hover:bg-[#4f46e5]">
          <ArrowUpCircle size={14} />Atualizar para {latestTag}
        </button>
      )}
      {phase === 'running' && (
        <UpdateProgress step={step} message={message} {...pull} />
      )}
      {phase === 'done' && (
        <p className="flex items-center gap-2 text-xs text-green-300 bg-green-500/10 border border-green-500/30 rounded-xl px-3 py-2">
          <CheckCircle2 size={13} className="flex-shrink-0" />{message}
        </p>
      )}
      {phase === 'failed' && (
        <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl px-3 py-2 space-y-2">
          <p className="flex items-start gap-2"><AlertCircle size={13} className="flex-shrink-0 mt-0.5" />{message}</p>
          {logs && <pre className="max-h-32 overflow-auto bg-[#0f1117] rounded-lg p-2 text-[10px] text-[#94a3b8] whitespace-pre-wrap">{logs}</pre>}
          <button onClick={() => { setPhase('idle'); setMessage(''); setLogs('') }} className="text-[11px] underline hover:text-white">Tentar de novo</button>
        </div>
      )}
    </div>
  )
}

// Painel "Sobre" da tela inicial, aberto pelo botão ⓘ ao lado de Aparência.
export default function AboutPanel({ onClose }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null)

  async function load(refresh = false) {
    setLoading(true); setError('')
    try {
      const d = await api.system.about(refresh)
      setData(d)
      setOpen(o => o ?? (d.releases.some(r => r.tag === d.current_tag) ? d.current_tag : d.releases[0]?.tag ?? null))
    } catch (e) {
      setError(e.message || 'Não foi possível carregar as informações de versão')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  return (
    <div className="absolute top-12 right-0 z-50 w-96 max-w-[calc(100vw-32px)] max-h-[70vh] flex flex-col bg-[#1a1d27]/95 backdrop-blur-md border border-[#2a2d3e] rounded-2xl shadow-2xl">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <p className="text-sm font-semibold text-white">Sobre</p>
        <div className="flex items-center gap-2">
          <button onClick={() => load(true)} disabled={loading} title="Atualizar"
            className="text-[#64748b] hover:text-white disabled:opacity-50">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          <button onClick={onClose} className="text-[#64748b] hover:text-white"><X size={14} /></button>
        </div>
      </div>

      <div className="overflow-y-auto px-4 pb-4 space-y-3">
        {error && !data && (
          <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4 text-center space-y-2">
            <p className="text-xs text-red-400">{error}</p>
            <button onClick={() => load()} className="px-3 py-1.5 bg-[#2a2d3e] text-white rounded-lg text-xs hover:bg-[#3a3d4e]">Tentar novamente</button>
          </div>
        )}

        {!data && loading && <p className="text-center text-xs text-[#64748b] py-6">Carregando...</p>}

        {data && (
          <>
            <div className="flex items-center gap-3 bg-[#0f1117]/60 border border-[#2a2d3e] rounded-xl p-3">
              <img src="/logo.svg" alt="" className="w-10 h-10" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] text-[#64748b] uppercase tracking-wider">Versão em execução</p>
                <p className="text-lg font-bold text-white leading-tight">Pulse {data.current_tag}</p>
              </div>
              <a href={data.releases_url} target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-1 text-[11px] text-[#94a3b8] hover:text-white">
                GitHub <ExternalLink size={11} />
              </a>
            </div>

            {data.update_available && (
              <button onClick={() => setOpen(data.latest_tag)}
                className="w-full flex items-center gap-2 bg-indigo-500/10 border border-indigo-500/30 rounded-xl px-3 py-2 text-left hover:bg-indigo-500/20">
                <ArrowUpCircle size={15} className="text-indigo-300 flex-shrink-0" />
                <span className="text-xs text-indigo-100 flex-1">Nova versão disponível: <strong>{data.latest_tag}</strong></span>
                <span className="text-[11px] text-indigo-300">Ver novidades</span>
              </button>
            )}
            {data.update_available && <UpdateBox latestTag={data.latest_tag} currentTag={data.current_tag} />}

            {data.source === 'local' && (
              <p className="flex items-center gap-1.5 text-[11px] text-[#64748b]">
                <WifiOff size={11} className="flex-shrink-0" />
                Sem acesso ao GitHub agora. Mostrando as notas que vieram com esta versão.
              </p>
            )}

            <p className="text-[11px] text-[#64748b] uppercase tracking-wider pt-1">Notas de versão</p>
            {data.releases.length === 0 && <p className="text-xs text-[#64748b]">Nenhuma release encontrada.</p>}

            <div className="space-y-2">
              {data.releases.map(r => {
                const isOpen = open === r.tag
                const isCurrent = r.tag === data.current_tag
                return (
                  <div key={r.tag} className={`border rounded-xl overflow-hidden ${isCurrent ? 'border-indigo-500/40' : 'border-[#2a2d3e]'}`}>
                    <button onClick={() => setOpen(isOpen ? null : r.tag)}
                      className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-[#2a2d3e]/40">
                      {isOpen ? <ChevronDown size={13} className="text-[#64748b]" /> : <ChevronRight size={13} className="text-[#64748b]" />}
                      <Tag size={12} className="text-[#64748b]" />
                      <span className="text-xs font-semibold text-white">{r.tag}</span>
                      {isCurrent && <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[9px] font-semibold">EM USO</span>}
                      {r.prerelease && <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9px] font-semibold">PRÉ-RELEASE</span>}
                      <span className="ml-auto text-[11px] text-[#64748b] flex-shrink-0">{fmtDate(r.date)}</span>
                    </button>
                    {isOpen && (
                      <div className="px-3 pb-3 pt-2 border-t border-[#2a2d3e] space-y-2">
                        <ReleaseNotes text={r.notes} />
                        <a href={r.url} target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-[#64748b] hover:text-white">
                          Ver no GitHub <ExternalLink size={10} />
                        </a>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}