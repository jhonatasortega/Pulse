import { useRef, useState, useEffect, useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Box, Store, Activity, HardDrive, Database, TerminalSquare, Users as UsersIcon } from 'lucide-react'
import Dashboard from './pages/Dashboard'
import Containers from './pages/Containers'
import AppStore from './pages/AppStore'
import Metrics from './pages/Metrics'
import System from './pages/System'
import Storage from './pages/Storage'
import Terminal from './pages/Terminal'
import Users from './pages/Users'
import { auth } from './auth'

// ─── Nav definition ──────────────────────────────────────────────────────────
const NAV = [
  { path: '/containers', label: 'Containers', icon: Box },
  { path: '/store',      label: 'App Store',  icon: Store },
  { path: '/storage',    label: 'Storage',    icon: Database },
  { path: '/metrics',    label: 'Métricas',   icon: Activity },
  { path: '/system',     label: 'Sistema',    icon: HardDrive },
  { path: '/terminal',   label: 'Terminal',   icon: TerminalSquare, adminOnly: true },
  { path: '/users',      label: 'Usuários',   icon: UsersIcon },
]

function pageFor(pathname) {
  if (pathname.startsWith('/containers')) return 'containers'
  if (pathname.startsWith('/store'))      return 'store'
  if (pathname.startsWith('/storage'))    return 'storage'
  if (pathname.startsWith('/metrics'))    return 'metrics'
  if (pathname.startsWith('/system'))     return 'system'
  if (pathname.startsWith('/terminal'))   return 'terminal'
  if (pathname.startsWith('/users'))      return 'users'
  return null
}

function pathForId(id) {
  return NAV.find(n => pageFor(n.path) === id)?.path ?? '/'
}

function PageContent({ id }) {
  if (id === 'containers') return <Containers />
  if (id === 'store')      return <AppStore />
  if (id === 'storage')    return <Storage />
  if (id === 'metrics')    return <Metrics />
  if (id === 'system')     return <System />
  if (id === 'terminal')   return <Terminal />
  if (id === 'users')      return <Users />
  return null
}

// ─── Draggable Window ─────────────────────────────────────────────────────────
const DEFAULT_W = 920
const DEFAULT_H = 620
const DOCK_CLEARANCE = 96

function Window({ id, label, zIndex, minimized, isFocused, onFocus, onMinimize, onClose }) {
  const winRef    = useRef(null)
  const dragClean = useRef(null)
  const [maximized, setMaximized] = useState(false)
  const [prevGeom, setPrevGeom]   = useState(null)
  const [mounted, setMounted]     = useState(false)

  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true))
    return () => {
      cancelAnimationFrame(raf)
      if (dragClean.current) dragClean.current()
    }
  }, [])

  // Initial responsive centered position
  useEffect(() => {
    const el = winRef.current
    if (!el || maximized) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const w = Math.max(320, Math.min(DEFAULT_W, vw - 24))
    const h = Math.max(240, Math.min(DEFAULT_H, vh - DOCK_CLEARANCE - 24))
    el.style.width  = `${w}px`
    el.style.height = `${h}px`
    el.style.left   = `${Math.max(12, (vw - w) / 2)}px`
    el.style.top    = `${Math.max(12, (vh - DOCK_CLEARANCE - h) / 2)}px`
  }, []) // eslint-disable-line

  function startDrag(e) {
    onFocus()
    if (maximized) return
    if (e.button !== 0) return
    const el = winRef.current
    if (!el) return
    const startX = e.clientX - el.offsetLeft
    const startY = e.clientY - el.offsetTop

    function onMove(ev) {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const maxLeft = Math.max(0, vw - 120)
      const maxTop  = Math.max(0, vh - DOCK_CLEARANCE - 44)
      const nextLeft = Math.min(maxLeft, Math.max(-el.offsetWidth + 120, ev.clientX - startX))
      const nextTop  = Math.min(maxTop, Math.max(0, ev.clientY - startY))
      el.style.left = `${nextLeft}px`
      el.style.top  = `${nextTop}px`
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup',   onUp)
      dragClean.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup',   onUp)
    dragClean.current = onUp
  }

  function toggleMaximize() {
    const el = winRef.current
    if (!el) return
    if (!maximized) {
      setPrevGeom({ left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height })
      setMaximized(true)
    } else {
      if (prevGeom) {
        el.style.left   = prevGeom.left
        el.style.top    = prevGeom.top
        el.style.width  = prevGeom.width
        el.style.height = prevGeom.height
      }
      setMaximized(false)
    }
  }

  return (
    <div
      ref={winRef}
      onMouseDown={onFocus}
      className={[
        'fixed flex flex-col overflow-hidden',
        'bg-[#0f1117]/95 backdrop-blur-2xl',
        isFocused ? 'border border-white/20 shadow-2xl' : 'border border-white/10 shadow-xl',
        'rounded-2xl transition-opacity duration-150',
        // Avoid keeping CSS transform active once mounted so fixed modals inside windows align to viewport
        mounted ? 'opacity-100' : 'opacity-0 scale-95',
        maximized ? '!left-0 !top-0 !w-screen !h-[calc(100vh-88px)] !rounded-none' : '',
        minimized ? 'pointer-events-none opacity-0 invisible' : '',
      ].join(' ')}
      style={{ minWidth: 320, minHeight: 240, zIndex }}
    >
      {/* Title bar */}
      <div
        className="flex items-center gap-2 px-4 py-3 border-b border-white/10 flex-shrink-0 select-none"
        onMouseDown={startDrag}
        onDoubleClick={toggleMaximize}
        style={{ cursor: maximized ? 'default' : 'grab' }}
      >
        {/* macOS-style traffic lights */}
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onClose}
          className="w-3 h-3 rounded-full bg-[#ff5f57] hover:brightness-110 transition-all flex-shrink-0"
          title="Fechar"
        />
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onMinimize}
          className="w-3 h-3 rounded-full bg-[#febc2e] hover:brightness-110 transition-all flex-shrink-0"
          title="Minimizar"
        />
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={toggleMaximize}
          className="w-3 h-3 rounded-full bg-[#28c840] hover:brightness-110 transition-all flex-shrink-0"
          title={maximized ? 'Restaurar' : 'Maximizar'}
        />
        <span className="flex-1 text-center text-sm font-medium text-white/70 pointer-events-none">
          {label}
        </span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden min-h-0 relative">
        <PageContent id={id} />
      </div>
    </div>
  )
}

// ─── Dock ─────────────────────────────────────────────────────────────────────
function Dock({ active, openWindows, minimizedWindows, onNavigate }) {
  const isAdmin = auth.isAdmin()
  const items = NAV.filter(n => !n.adminOnly || isAdmin)

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-end gap-1.5 px-4 py-2.5 bg-black/40 backdrop-blur-xl rounded-2xl border border-white/15 shadow-2xl max-w-[calc(100vw-16px)] overflow-x-auto">
      <DockItem
        label="Início"
        isActive={active === null}
        isOpen={false}
        onClick={() => onNavigate('/')}
      >
        <img src="/logo.svg" alt="Pulse" className="w-7 h-7" />
      </DockItem>

      <div className="w-px h-8 bg-white/10 mx-1 flex-shrink-0" />

      {items.map(({ path, label, icon: Icon }) => {
        const id = pageFor(path)
        const isOpen = openWindows.includes(id)
        const isMin = minimizedWindows.includes(id)
        return (
          <DockItem
            key={path}
            label={label}
            isActive={active === id && !isMin}
            isOpen={isOpen}
            onClick={() => onNavigate(path)}
          >
            <Icon size={20} />
          </DockItem>
        )
      })}
    </div>
  )
}

function DockItem({ label, isActive, isOpen, onClick, children }) {
  const [hovered, setHovered] = useState(false)

  return (
    <div className="relative flex flex-col items-center flex-shrink-0">
      {hovered && (
        <div className="absolute bottom-full mb-2 px-2 py-1 rounded-md bg-black/80 backdrop-blur text-white text-xs whitespace-nowrap pointer-events-none">
          {label}
        </div>
      )}

      <button
        onClick={onClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className={[
          'w-11 h-11 flex items-center justify-center rounded-xl transition-all duration-150',
          isActive
            ? 'bg-white/20 text-white scale-105'
            : 'text-white/60 hover:bg-white/10 hover:text-white hover:scale-105',
        ].join(' ')}
      >
        {children}
      </button>

      <span
        className={[
          'mt-1 w-1 h-1 rounded-full transition-all duration-150',
          isActive ? 'bg-indigo-400' : isOpen ? 'bg-white/50' : 'bg-transparent',
        ].join(' ')}
      />
    </div>
  )
}

// ─── Wallpaper helpers ────────────────────────────────────────────────────────
function getWallpaperStyle() {
  const url    = localStorage.getItem('pulse_wallpaper_url') || ''
  const preset = localStorage.getItem('pulse_wallpaper_preset') || ''
  if (url)     return { backgroundImage: `url(${url})`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }
  if (preset)  return { background: preset }
  return {}
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const location  = useLocation()
  const navigate  = useNavigate()
  const [wallpaper, setWallpaper] = useState(getWallpaperStyle)

  useEffect(() => {
    function onWallpaperChange() { setWallpaper(getWallpaperStyle()) }
    window.addEventListener('wallpaper-change', onWallpaperChange)
    return () => window.removeEventListener('wallpaper-change', onWallpaperChange)
  }, [])

  const active = pageFor(location.pathname)

  const [openWindows, setOpenWindows] = useState(() => {
    const id = pageFor(location.pathname)
    return id ? [id] : []
  })
  const [windowStack, setWindowStack] = useState(() => {
    const id = pageFor(location.pathname)
    return id ? [id] : []
  })
  const [minimizedWindows, setMinimizedWindows] = useState([])

  const bringToFront = useCallback((id) => {
    setWindowStack(prev => [...prev.filter(w => w !== id), id])
  }, [])

  // Sync URL navigation with window open/restore/focus or Home minimize-all
  useEffect(() => {
    const id = pageFor(location.pathname)
    if (id) {
      if (id === 'terminal' && !auth.isAdmin()) {
        navigate('/')
        return
      }
      setOpenWindows(prev => (prev.includes(id) ? prev : [...prev, id]))
      setMinimizedWindows(prev => prev.filter(w => w !== id))
      bringToFront(id)
    } else {
      // Navigating to '/' minimizes all open windows so Dashboard is visible
      setMinimizedWindows(openWindows)
    }
  }, [location.pathname]) // eslint-disable-line

  function focusWindow(id) {
    bringToFront(id)
    if (active !== id) {
      navigate(pathForId(id))
    }
  }

  function minimizeWindow(id) {
    const nextMin = minimizedWindows.includes(id) ? minimizedWindows : [...minimizedWindows, id]
    setMinimizedWindows(nextMin)
    const remainingVisible = windowStack.filter(w => openWindows.includes(w) && !nextMin.includes(w) && w !== id)
    if (remainingVisible.length > 0) {
      navigate(pathForId(remainingVisible[remainingVisible.length - 1]))
    } else {
      navigate('/')
    }
  }

  function closeWindow(id) {
    const nextOpen = openWindows.filter(w => w !== id)
    const nextStack = windowStack.filter(w => w !== id)
    const nextMin = minimizedWindows.filter(w => w !== id)
    setOpenWindows(nextOpen)
    setWindowStack(nextStack)
    setMinimizedWindows(nextMin)

    if (active === id) {
      const remainingVisible = nextStack.filter(w => nextOpen.includes(w) && !nextMin.includes(w))
      if (remainingVisible.length > 0) {
        navigate(pathForId(remainingVisible[remainingVisible.length - 1]))
      } else {
        navigate('/')
      }
    }
  }

  function handleNavigate(path) {
    const id = pageFor(path)
    if (!id) {
      // Home button: minimize all floating windows to reveal Dashboard
      setMinimizedWindows(openWindows)
      navigate('/')
      return
    }
    const topVisible = [...windowStack].reverse().find(w => openWindows.includes(w) && !minimizedWindows.includes(w))
    if (openWindows.includes(id) && !minimizedWindows.includes(id) && topVisible === id && active === id) {
      minimizeWindow(id)
    } else {
      setMinimizedWindows(prev => prev.filter(w => w !== id))
      bringToFront(id)
      navigate(path)
    }
  }

  const labelFor = useCallback((id) => {
    return NAV.find(n => pageFor(n.path) === id)?.label ?? id
  }, [])

  const topVisible = [...windowStack].reverse().find(w => openWindows.includes(w) && !minimizedWindows.includes(w))

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0f1117]" style={wallpaper}>
      {/* Dashboard always fills background */}
      <div className="absolute inset-0 overflow-y-auto pb-24">
        <Dashboard isVisible={active === null} />
      </div>

      {/* Floating windows */}
      {openWindows.map(id => {
        const stackIdx = Math.max(0, windowStack.indexOf(id))
        return (
          <Window
            key={id}
            id={id}
            label={labelFor(id)}
            zIndex={30 + stackIdx}
            minimized={minimizedWindows.includes(id)}
            isFocused={topVisible === id}
            onFocus={() => focusWindow(id)}
            onMinimize={() => minimizeWindow(id)}
            onClose={() => closeWindow(id)}
          />
        )
      })}

      {/* Bottom dock */}
      <Dock
        active={active}
        openWindows={openWindows}
        minimizedWindows={minimizedWindows}
        onNavigate={handleNavigate}
      />
    </div>
  )
}
