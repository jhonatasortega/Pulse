import { X } from 'lucide-react'

// Published ports of a container: "porta no Raspberry" -> "porta no container". Saving them
// recreates the container (Docker can't change ports of a running container).

export function portsFromConfig(cfg) {
  return (cfg?.port_list || []).map(p => ({
    host_ip: p.host_ip || '', host_port: String(p.host_port || ''),
    container_port: String(p.container_port || ''), protocol: p.protocol || 'tcp',
  }))
}

export function samePorts(a, b) {
  const key = r => `${r.host_ip}|${r.host_port}|${r.container_port}|${r.protocol}`
  return JSON.stringify((a || []).map(key).sort()) === JSON.stringify((b || []).map(key).sort())
}

export function PortsEditor({ rows, onChange, disabled, hostNetwork }) {
  const inp = 'bg-[#0f1117] border border-[#2a2d3e] text-white text-xs rounded-lg px-2.5 py-2 font-mono disabled:opacity-50'
  const set = (i, field, val) => onChange(rows.map((r, j) => (j === i ? { ...r, [field]: val } : r)))

  if (hostNetwork) {
    return (
      <div>
        <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium block mb-2">Portas</label>
        <p className="text-xs text-[#64748b]">Este container usa a rede host: ele já usa as portas do próprio Raspberry, então não há portas para mapear.</p>
      </div>
    )
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs text-[#64748b] uppercase tracking-wider font-medium">Portas</label>
        {!disabled && (
          <button type="button" onClick={() => onChange([...rows, { host_ip: '', host_port: '', container_port: '', protocol: 'tcp' }])}
            className="text-xs text-indigo-400 hover:text-indigo-300">+ Adicionar</button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="grid grid-cols-[1fr_auto_1fr_auto_auto] gap-2 items-center text-[10px] text-[#475569] mb-1 px-0.5">
          <span>No Raspberry</span><span /><span>No container</span><span /><span />
        </div>
      )}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto_auto] gap-2 items-center">
            <input value={r.host_port} onChange={e => set(i, 'host_port', e.target.value.replace(/\D/g, ''))}
              placeholder="8080" inputMode="numeric" disabled={disabled} className={inp}
              title={r.host_ip ? `Só no IP ${r.host_ip}` : undefined} />
            <span className="text-[#475569] text-xs">→</span>
            <input value={r.container_port} onChange={e => set(i, 'container_port', e.target.value.replace(/\D/g, ''))}
              placeholder="80" inputMode="numeric" disabled={disabled} className={inp} />
            <select value={r.protocol} onChange={e => set(i, 'protocol', e.target.value)} disabled={disabled} className={inp}>
              <option value="tcp">tcp</option>
              <option value="udp">udp</option>
            </select>
            {!disabled
              ? <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} className="text-[#64748b] hover:text-red-400 px-1"><X size={14} /></button>
              : <span />}
          </div>
        ))}
        {rows.length === 0 && <p className="text-xs text-[#475569]">Nenhuma porta publicada.</p>}
      </div>
    </div>
  )
}
