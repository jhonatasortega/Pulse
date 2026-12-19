import { useEffect, useRef } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { terminalSocket } from '../api'
import '@xterm/xterm/css/xterm.css'

// "Abrir terminal aqui" (file manager) leaves the folder here and fires TERMINAL_CD_EVENT
export const TERMINAL_CWD_KEY = 'pulse_terminal_cwd'
export const TERMINAL_CD_EVENT = 'pulse-terminal-cd'

export function openTerminalAt(path) {
  sessionStorage.setItem(TERMINAL_CWD_KEY, path)
  window.dispatchEvent(new CustomEvent(TERMINAL_CD_EVENT, { detail: path }))
}

function shellQuote(path) {
  return `'${String(path).replace(/'/g, `'\\''`)}'`
}

export default function Terminal() {
  const containerRef = useRef(null)

  useEffect(() => {
    if (!containerRef.current) return
    let disposed = false

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", monospace',
      theme: {
        background:    '#0a0c12',
        foreground:    '#e2e8f0',
        cursor:        '#818cf8',
        cursorAccent:  '#0a0c12',
        selectionBackground: 'rgba(99,102,241,0.3)',
        black:         '#1e2030',
        red:           '#ff5f57',
        green:         '#28c840',
        yellow:        '#febc2e',
        blue:          '#818cf8',
        magenta:       '#c084fc',
        cyan:          '#22d3ee',
        white:         '#e2e8f0',
        brightBlack:   '#475569',
        brightRed:     '#ff8080',
        brightGreen:   '#4ade80',
        brightYellow:  '#fde68a',
        brightBlue:    '#a5b4fc',
        brightMagenta: '#d8b4fe',
        brightCyan:    '#67e8f9',
        brightWhite:   '#f8fafc',
      },
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())

    term.open(containerRef.current)
    try { fitAddon.fit() } catch {}

    // A folder asked for before the terminal was open: start the shell there
    const startCwd = sessionStorage.getItem(TERMINAL_CWD_KEY) || undefined
    sessionStorage.removeItem(TERMINAL_CWD_KEY)
    let pendingCd = null

    const ws = terminalSocket(startCwd)
    ws.binaryType = 'arraybuffer'

    function cdTo(path) {
      if (!path) return
      sessionStorage.removeItem(TERMINAL_CWD_KEY)
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(`cd -- ${shellQuote(path)}\r`))
        term.focus()
      } else {
        pendingCd = path
      }
    }
    function onCdEvent(e) { if (!disposed) cdTo(e.detail) }
    window.addEventListener(TERMINAL_CD_EVENT, onCdEvent)

    function sendResize(cols, rows) {
      if (ws.readyState === WebSocket.OPEN && cols > 0 && rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }))
      }
    }

    ws.onopen = () => {
      if (disposed) return
      try { fitAddon.fit() } catch {}
      sendResize(term.cols, term.rows)
      term.focus()
      if (pendingCd) { const p = pendingCd; pendingCd = null; cdTo(p) }
    }

    ws.onmessage = (e) => {
      if (disposed) return
      const data = e.data instanceof ArrayBuffer
        ? new Uint8Array(e.data)
        : e.data
      term.write(data)
    }

    ws.onerror = () => {
      if (!disposed) {
        term.writeln('\r\n\x1b[31m[Terminal] Erro de conexão ao terminal.\x1b[0m')
      }
    }

    ws.onclose = () => {
      if (!disposed) {
        term.writeln('\r\n\x1b[33m[Terminal] Sessão encerrada.\x1b[0m')
      }
    }

    term.onData(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(data))
      }
    })

    term.onBinary(data => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(new Uint8Array([...data].map(c => c.charCodeAt(0))))
      }
    })

    const ro = new ResizeObserver(() => {
      if (disposed) return
      try {
        fitAddon.fit()
        sendResize(term.cols, term.rows)
      } catch {}
    })
    ro.observe(containerRef.current)

    return () => {
      disposed = true
      window.removeEventListener(TERMINAL_CD_EVENT, onCdEvent)
      ro.disconnect()
      ws.onclose = null
      ws.onerror = null
      ws.onmessage = null
      try { ws.close() } catch {}
      term.dispose()
    }
  }, [])

  return (
    <div className="flex flex-col h-full bg-[#0a0c12]">
      <div ref={containerRef} className="flex-1 p-2 overflow-hidden" />
    </div>
  )
}
