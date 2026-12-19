import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, AlertCircle, CheckCircle2, X } from 'lucide-react'

// In-app confirmations and messages, in place of the browser's confirm(), alert() and prompt().
// Any code can call askConfirm()/confirmAction()/showError()/showNotice(); <FeedbackHost /> draws
// them in the app's own window style.

let state = { confirm: null, toasts: [] }
const listeners = new Set()
let seq = 0

function emit() { listeners.forEach(l => l(state)) }

/**
 * Ask before doing something. Resolves to { ok, checked } (checked = the optional checkbox).
 * opts: { title, message, confirmLabel, danger, checkbox: { label } }
 */
export function askConfirm(opts) {
  return new Promise(resolve => {
    if (state.confirm) state.confirm.resolve({ ok: false, checked: false })
    state = { ...state, confirm: { confirmLabel: 'Confirmar', ...opts, id: ++seq, resolve } }
    emit()
  })
}

/** Same as askConfirm, resolving to true or false. */
export async function confirmAction(opts) {
  return (await askConfirm(opts)).ok
}

export function showError(message) { pushToast('error', message, 8000) }
export function showNotice(message) { pushToast('info', message, 3000) }

function pushToast(kind, message, ms) {
  const id = ++seq
  const text = (message && String(message)) || (kind === 'error' ? 'Algo deu errado' : '')
  state = { ...state, toasts: [...state.toasts, { id, kind, text }].slice(-4) }
  emit()
  setTimeout(() => dismissToast(id), ms)
}

function dismissToast(id) {
  if (!state.toasts.some(t => t.id === id)) return
  state = { ...state, toasts: state.toasts.filter(t => t.id !== id) }
  emit()
}

function closeConfirm(result) {
  const c = state.confirm
  if (!c) return
  state = { ...state, confirm: null }
  emit()
  c.resolve(result)
}

function ConfirmWindow({ c }) {
  const [checked, setChecked] = useState(false)
  const okRef = useRef(null)

  useEffect(() => {
    okRef.current?.focus()
    const onKey = e => { if (e.key === 'Escape') closeConfirm({ ok: false, checked: false }) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const Icon = c.danger ? AlertTriangle : AlertCircle
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={() => closeConfirm({ ok: false, checked: false })}>
      <div role="dialog" aria-modal="true"
        className="bg-[#13151f] border border-[#2a2d3e] rounded-2xl w-full max-w-sm shadow-2xl p-5 space-y-4"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <span className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
            c.danger ? 'bg-red-500/15 text-red-400' : 'bg-indigo-500/15 text-indigo-300'}`}>
            <Icon size={16} />
          </span>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold text-white break-words">{c.title}</p>
            {c.message && <p className="text-xs text-[#94a3b8] whitespace-pre-line break-words">{c.message}</p>}
          </div>
        </div>
        {c.checkbox && (
          <label className="flex items-start gap-2 text-xs text-[#cbd5e1] cursor-pointer select-none bg-[#0f1117] border border-[#2a2d3e] rounded-lg px-3 py-2">
            <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)}
              className="mt-0.5 accent-red-500" />
            <span>{c.checkbox.label}</span>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button onClick={() => closeConfirm({ ok: false, checked: false })}
            className="px-3 py-1.5 rounded-lg text-xs text-[#94a3b8] border border-[#2a2d3e] hover:text-white">
            Cancelar
          </button>
          <button ref={okRef} onClick={() => closeConfirm({ ok: true, checked })}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium text-white ${
              c.danger ? 'bg-red-600 hover:bg-red-500' : 'bg-[#6366f1] hover:bg-[#4f46e5]'}`}>
            {c.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function FeedbackHost() {
  const [s, setS] = useState(state)
  useEffect(() => {
    listeners.add(setS)
    return () => listeners.delete(setS)
  }, [])

  return (
    <>
      {s.confirm && <ConfirmWindow key={s.confirm.id} c={s.confirm} />}
      <div className="fixed bottom-4 right-4 z-[110] flex flex-col gap-2 w-[min(22rem,calc(100vw-2rem))] pointer-events-none">
        {s.toasts.map(t => (
          <div key={t.id}
            className={`pointer-events-auto flex items-start gap-2 rounded-xl border px-3 py-2 text-xs shadow-xl ${
              t.kind === 'error'
                ? 'bg-[#1f1315] border-red-500/40 text-red-200'
                : 'bg-[#13151f] border-[#2a2d3e] text-[#e2e8f0]'}`}>
            {t.kind === 'error'
              ? <AlertCircle size={14} className="flex-shrink-0 mt-0.5 text-red-400" />
              : <CheckCircle2 size={14} className="flex-shrink-0 mt-0.5 text-green-400" />}
            <p className="flex-1 min-w-0 whitespace-pre-wrap break-words max-h-40 overflow-auto">{t.text}</p>
            <button onClick={() => dismissToast(t.id)} className="flex-shrink-0 text-[#64748b] hover:text-white">
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </>
  )
}
