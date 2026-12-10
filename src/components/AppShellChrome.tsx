import React, { useEffect, useRef, useState } from 'react';
import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { auth } from '../firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { escribirPresenciaDashboard } from '../services/presenciaHub';
import { LayoutDashboard, BarChart3, LogOut, Tv, Sun, Moon } from 'lucide-react';
import { setAdminTheme, useAdminTheme } from '../hooks/useAdminTheme';
import { useUserSettings } from '../hooks/useUserSettings';
import { AdminSidebarSections, AdminMobileNav } from './admin/AdminNav';
import { NetworkStatusIndicator } from './NetworkStatusIndicator';
import { ScrollToTopButton } from './ScrollToTopButton';
import { Button } from './ui/button';

export default function AppShellChrome() {
  const [user, setUser] = useState(auth.currentUser);
  const location = useLocation();
  const navigate = useNavigate();
  const mainRef = useRef<HTMLElement | null>(null);
  const [theme, toggleTheme] = useAdminTheme();
  const account = useUserSettings();
  // El tema guardado en la cuenta se aplica una vez al cargar; después manda lo que se elija aquí.
  const themeApplied = useRef(false);
  useEffect(() => {
    if (!account.loaded || themeApplied.current) return;
    themeApplied.current = true;
    setAdminTheme(account.settings.appearance.theme);
  }, [account.loaded, account.settings.appearance.theme]);
  const onToggleTheme = () => {
    toggleTheme();
    if (account.loaded) {
      const next = theme === 'light' ? 'dark' : 'light';
      account.update({ appearance: { ...account.settings.appearance, theme: next } }).catch(() => undefined);
    }
  };
  const onAdmin = location.pathname === '/admin';
  const themed = onAdmin || location.pathname === '/stats';

  // El modo claro solo existe en /admin y /stats; en otras rutas se quita el atributo.
  useEffect(() => {
    if (!themed || theme !== 'light') return;
    document.documentElement.dataset.theme = 'light';
    return () => { delete document.documentElement.dataset.theme; };
  }, [themed, theme]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, setUser);
    return () => unsubscribe();
  }, []);

  const handleLogout = async () => {
    try {
      const actual = auth.currentUser;
      if (actual?.uid && actual.email) {
        await Promise.race([
          escribirPresenciaDashboard(actual.uid, actual.email, location.pathname, 'desconectado'),
          new Promise<void>((resolve) => setTimeout(resolve, 600)),
        ]).catch(() => undefined);
      }
      await signOut(auth);
    } catch {
      // Si falla revocar en red, redirigir al login igualmente para proteger la vista.
    } finally {
      navigate('/login');
    }
  };

  const navItem = (to: string, icon: React.ReactNode, label: string) => {
    const isActive = location.pathname === to;
    return (
      <Link
        to={to}
        className={`group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
          isActive
            ? 'bg-primary/12 text-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
        }`}
      >
        {isActive && (
          <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary" />
        )}
        <span className={isActive ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'}>
          {icon}
        </span>
        {label}
      </Link>
    );
  };

  return (
    <div className="relative flex h-dvh overflow-hidden bg-background text-foreground">
      <a
        href="#main-content"
        className="print:hidden sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[90] focus:rounded-xl focus:bg-primary focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-primary-foreground focus:shadow-overlay focus:outline-none"
      >
        Saltar al contenido principal
      </a>
      {/* Sidebar — oculto en móvil, visible en md+ */}
      <aside className="print:hidden relative z-20 hidden md:flex w-64 shrink-0 flex-col border-r border-border bg-card/70 backdrop-blur-xl">
        {/* Marca */}
        <div className="flex items-center gap-3 border-b border-border px-6 py-5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 ring-1 ring-primary/25">
            <Tv className="size-5 text-primary" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-base font-bold leading-none tracking-tight text-foreground">
              Fábrica Visual
            </h1>
            <p className="mt-1 text-xs text-muted-foreground">
              Panel de control
            </p>
          </div>
        </div>

        {/* Navegación */}
        <nav aria-label="Navegación principal" className="flex-1 space-y-1 px-3 py-5">
          <AdminSidebarSections />
          {navItem('/stats', <BarChart3 className="size-[18px]" />, 'Estadísticas')}

          <div className="mt-4 border-t border-border pt-4">
            <p className="mb-1 px-3 text-xs font-medium text-muted-foreground">
              Vistas en vivo
            </p>
            <Link
              to="/"
              className="group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Tv className="size-[18px] text-success" />
              <span>TV Dashboard</span>
              <span className="ml-auto flex items-center gap-1.5 text-xs font-medium text-success">
                <span className="size-1.5 animate-pulse rounded-full bg-success" />
                Live
              </span>
            </Link>
          </div>
        </nav>

        {/* Usuario */}
        <div className="space-y-2 border-t border-border px-3 py-4">
          {themed && (
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {theme === 'light' ? <Moon className="size-[18px]" /> : <Sun className="size-[18px]" />}
              {theme === 'light' ? 'Modo oscuro' : 'Modo claro'}
            </button>
          )}
          {user ? (
            <div className="flex items-center gap-3 rounded-xl border border-border bg-background/40 px-3 py-2.5">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                {(user.displayName || user.email || 'A')[0].toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold text-foreground">{user.displayName || 'Admin'}</p>
                <p className="truncate text-xs text-muted-foreground">{user.email}</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Cerrar sesión"
                aria-label="Cerrar sesión"
                className="shrink-0 cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <LogOut className="size-4" />
              </button>
            </div>
          ) : (
            <Button asChild className="w-full">
              <Link to="/login">Iniciar sesión</Link>
            </Button>
          )}
        </div>
      </aside>

      {/* Contenido */}
      <main ref={mainRef} id="main-content" tabIndex={-1} className="custom-scrollbar relative z-10 flex-1 overflow-auto pb-14 focus:outline-none md:pb-0">
        <NetworkStatusIndicator />
        <Outlet />
      </main>
      <ScrollToTopButton scrollRef={mainRef} />

      {/* Barra de navegación inferior — solo en móvil. En /admin: secciones del Admin. */}
      {location.pathname === '/admin' ? <AdminMobileNav /> : (
      <nav
        aria-label="Navegación móvil"
        className="print:hidden fixed bottom-0 inset-x-0 z-30 flex md:hidden border-t border-border bg-card/95 backdrop-blur-2xl"
      >
        {([
          { to: '/admin', icon: <LayoutDashboard className="size-[22px]" />, label: 'Admin' },
          { to: '/stats', icon: <BarChart3 className="size-[22px]" />, label: 'Stats' },
        ] as const).map(({ to, icon, label }) => {
          const isActive = location.pathname === to;
          return (
            <Link
              key={to}
              to={to}
              className={`relative flex flex-1 flex-col items-center justify-center gap-1 py-2.5 min-h-[58px] transition-colors ${
                isActive ? 'text-primary' : 'text-muted-foreground'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="mobile-nav-active"
                  className="absolute inset-x-4 top-0 h-[2px] rounded-b-full bg-primary"
                />
              )}
              <span className={`transition-colors ${isActive ? 'text-primary' : 'text-muted-foreground'}`}>{icon}</span>
              <span className="text-[11px] font-medium">{label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={toggleTheme}
          className="relative flex flex-1 cursor-pointer flex-col items-center justify-center gap-1 py-2.5 min-h-[58px] text-muted-foreground transition-colors"
        >
          {theme === 'light' ? <Moon className="size-[22px]" /> : <Sun className="size-[22px]" />}
          <span className="text-[11px] font-medium">{theme === 'light' ? 'Oscuro' : 'Claro'}</span>
        </button>
      </nav>
      )}
    </div>
  );
}
