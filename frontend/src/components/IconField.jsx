import { useEffect, useRef, useState } from 'react'
import { Image as ImageIcon, Upload } from 'lucide-react'
import { api } from '../api'
import { bust } from '../cache'

// Icon of an app, for the app's own settings windows (store app, compose app). The key is the
// container name or, for a compose app, its compose project: the same key the dashboard uses.

export function imageFileToDataUrl(file) {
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


export function IconField({ iconKey, defaultIcon = '', onChanged }) {
  const [custom, setCustom]   = useState('')
  const [url, setUrl]         = useState('')
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')
  const [imgErr, setImgErr]   = useState(false)
  const fileRef = useRef(null)
  const preview = custom || defaultIcon

  useEffect(() => {
    let cancelled = false
    api.system.icons()
      .then(all => {
        if (cancelled) return
        const icon = (all || {})[iconKey] || ''
        setCustom(icon)
        setUrl(icon.startsWith('data:') ? '' : icon)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [iconKey])

  useEffect(() => { setImgErr(false) }, [preview])

  async function save(icon) {
    setBusy(true); setError('')
    try {
      await api.system.setIcon(iconKey, icon)
      setCustom(icon)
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

  return (
    <div>
      <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Ícone</label>
      <div className="flex items-center gap-3">
        <div className="w-12 h-12 rounded-xl bg-[#0f1117] border border-[#2a2d3e] flex items-center justify-center overflow-hidden flex-shrink-0">
          {preview && !imgErr
            ? <img src={preview} alt="" onError={() => setImgErr(true)} className="w-10 h-10 object-contain" />
            : <ImageIcon size={18} className="text-[#475569]" />}
        </div>
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…/icone.png"
          className="flex-1 min-w-0 bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-3 py-2" />
        <button type="button" disabled={busy || !url.trim()} onClick={() => save(url.trim())}
          className="px-3 py-2 text-xs bg-[#6366f1] text-white rounded-lg hover:bg-[#4f46e5] disabled:opacity-40">Usar</button>
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} title="Enviar imagem"
          className="p-2 text-xs bg-[#2a2d3e] text-[#94a3b8] rounded-lg hover:text-white disabled:opacity-40"><Upload size={13} /></button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
      </div>
      {custom && (
        <button type="button" disabled={busy} onClick={() => { setUrl(''); save('') }}
          className="text-[11px] text-[#64748b] hover:text-white mt-1.5">Voltar ao ícone padrão</button>
      )}
      <p className="text-[11px] text-[#475569] mt-1">O ícone muda na hora, sem recriar o app.</p>
      {error && <p className="text-xs text-red-400 mt-1.5">{error}</p>}
    </div>
  )
}
