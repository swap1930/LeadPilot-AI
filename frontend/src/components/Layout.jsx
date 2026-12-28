import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Search,
  Users,
  Send,
  Sparkles,
  Inbox,
  Clock,
  BarChart3,
  Settings,
  LogOut,
  Compass,
  PanelLeft,
  CircleUserRound,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'

const NAV_ITEMS = [
  { to: '/search', label: 'Search', icon: Search },
  { to: '/prospects', label: 'Prospects', icon: Users },
  { to: '/campaigns', label: 'Campaigns', icon: Send },
  { to: '/composer', label: 'Composer', icon: Sparkles },
  { to: '/inbox', label: 'Inbox', icon: Inbox },
  { to: '/follow-ups', label: 'Follow-ups', icon: Clock },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
]

const SETTINGS_ITEM = { to: '/settings', label: 'Settings', icon: Settings }

export default function Layout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [desktopOpen, setDesktopOpen] = useState(true)
  const [profileOpen, setProfileOpen] = useState(false)
  const [headerProfileOpen, setHeaderProfileOpen] = useState(false)
  const sidebarProfileRef = useRef(null)
  const mobileProfileRef = useRef(null)
  const desktopHeaderProfileRef = useRef(null)

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname])

  useEffect(() => {
    if (!mobileOpen) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [mobileOpen])

  useEffect(() => {
    const handleOutsideClick = (event) => {
      if (
        profileOpen &&
        !sidebarProfileRef.current?.contains(event.target) &&
        !mobileProfileRef.current?.contains(event.target)
      ) {
        setProfileOpen(false)
      }
      if (
        headerProfileOpen &&
        !desktopHeaderProfileRef.current?.contains(event.target)
      ) {
        setHeaderProfileOpen(false)
      }
    }

    document.addEventListener('pointerdown', handleOutsideClick)
    return () => document.removeEventListener('pointerdown', handleOutsideClick)
  }, [profileOpen, headerProfileOpen])

  useEffect(() => {
    if (!profileOpen && !headerProfileOpen) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setProfileOpen(false)
        setHeaderProfileOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [profileOpen, headerProfileOpen])

  const handleLogout = async () => {
    await logout()
    navigate('/login')
  }

  const toggleSidebar = () => {
    if (window.matchMedia('(min-width: 1024px)').matches) {
      setDesktopOpen((open) => !open)
      return
    }
    setMobileOpen((open) => !open)
  }

  return (
    <div className="min-h-screen bg-slate-50 lg:flex">
      {mobileOpen && (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-slate-950/40 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation menu"
        />
      )}

      <aside
        id="primary-sidebar"
        className={`fixed inset-y-0 left-0 z-50 flex h-screen w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-white transition-[transform,width] duration-200 lg:sticky lg:top-0 lg:z-20 lg:h-screen lg:max-w-none lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        } ${
          desktopOpen
            ? 'lg:w-64'
            : 'lg:w-16'
        }`}
      >
        <div className={`relative flex h-16 shrink-0 items-center gap-1 border-b border-slate-200 ${desktopOpen ? 'px-4' : 'px-2 justify-center lg:justify-center'}`}>
          <NavLink to="/search" className={`flex min-w-0 items-center gap-2 text-lg font-semibold text-slate-900 ${desktopOpen ? 'flex-1' : 'hidden lg:hidden'}`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Compass className="h-5 w-5" />
            </span>
            <span className="truncate">LeadPilot AI</span>
          </NavLink>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={desktopOpen ? 'Close sidebar' : 'Open sidebar'}
            aria-controls="primary-sidebar"
            className={`hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:inline-flex ${desktopOpen ? '' : 'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2'}`}
          >
            <PanelLeft className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Main navigation" className={`flex-1 space-y-1 overflow-y-auto px-3 py-5 ${desktopOpen ? '' : 'lg:hidden'}`}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-blue-50 text-blue-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </NavLink>
            )
          })}
        </nav>

        <div className={`shrink-0 border-t border-slate-200 p-3 lg:border-t-0 ${desktopOpen ? '' : 'lg:mt-auto'}`}>
          <NavLink
            to={SETTINGS_ITEM.to}
            onClick={() => setMobileOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                isActive
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              } ${desktopOpen ? '' : 'lg:justify-center lg:px-2'}`
            }
            aria-label={desktopOpen ? undefined : 'Settings'}
            title={desktopOpen ? undefined : 'Settings'}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span className={desktopOpen ? '' : 'lg:hidden'}>Settings</span>
          </NavLink>
        </div>

        <div ref={sidebarProfileRef} className={`relative hidden shrink-0 border-t border-slate-200 p-3 lg:block ${desktopOpen ? 'mt-auto' : 'mt-0'}`}>
          {profileOpen && (
            <div className="absolute bottom-full left-3 mb-2 w-56 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
              <div className="truncate text-sm font-medium text-slate-800">{user?.name}</div>
              <div className="truncate text-xs text-slate-500">{user?.email}</div>
            </div>
          )}
          {desktopOpen ? (
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setProfileOpen((open) => !open)}
                aria-label="Profile"
                aria-expanded={profileOpen}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <CircleUserRound className="h-5 w-5 shrink-0" />
                Profile
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center">
              <button
                type="button"
                onClick={() => setProfileOpen((open) => !open)}
                aria-label="Profile"
                className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
              >
                <CircleUserRound className="h-5 w-5" />
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 hidden h-16 items-center justify-end border-b border-slate-200 bg-white px-6 lg:flex">
          <div ref={desktopHeaderProfileRef} className="relative flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setHeaderProfileOpen((open) => !open)}
                aria-label="Profile"
                aria-expanded={headerProfileOpen}
                className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              >
                <CircleUserRound className="h-5 w-5" />
              </button>
              {headerProfileOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-56 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
                  <div className="truncate text-sm font-medium text-slate-800">{user?.name}</div>
                  <div className="truncate text-xs text-slate-500">{user?.email}</div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign out</span>
            </button>
          </div>
        </header>

        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6 lg:hidden">
          <NavLink
            to="/search"
            className="mr-auto ml-3 flex items-center gap-2 font-semibold text-slate-900 lg:hidden"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Compass className="h-4 w-4" />
            </span>
            LeadPilot AI
          </NavLink>

          <div ref={mobileProfileRef} className="relative flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setProfileOpen((open) => !open)}
              aria-label="Profile"
              aria-expanded={profileOpen}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
            >
              <CircleUserRound className="h-5 w-5" />
            </button>
            {profileOpen && (
              <div className="absolute right-0 top-full z-40 mt-2 block w-56 rounded-xl border border-slate-200 bg-white p-3 shadow-lg lg:hidden">
                <div className="truncate text-sm font-medium text-slate-800">{user?.name}</div>
                <div className="truncate text-xs text-slate-500">{user?.email}</div>
              </div>
            )}
            <button
              type="button"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              onClick={toggleSidebar}
              aria-label="Toggle sidebar"
              aria-controls="primary-sidebar"
            >
              <PanelLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sign out"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
              <span className="sr-only">Sign out</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl px-3 py-5 sm:px-6 sm:py-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
