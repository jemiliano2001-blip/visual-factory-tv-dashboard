import React, { useEffect, useState, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { CompanyConfig } from '../types';
import { subscribeToCompanyConfigs } from '../services/companyConfigs';
import { Clock, RefreshCw, WifiOff, CheckCircle2, Eye, Copy, Filter } from 'lucide-react';
import CompanyBadge from '../components/CompanyBadge';
import { getSmartCompanyName } from '../utils/customerNames';
import {
  OdooSaleOrder,
  getDeliveryProgress,
  isOrderOverdue,
  getOrderPriority,
  getEffectiveDeliverySchedule,
} from '../services/odoo';
import { extractOrderNoteMeta } from '../services/orderNoteParser';
import { useOdooOrders } from '../hooks/useOdooOrders';
import OdooOrderCard from '../components/OdooOrderCard';
import type { ViewMode, ScreenTier } from '../components/OdooOrderCard';
import { SharedTVPage } from '../components/SharedTVPage';
import SkeletonCard from '../components/SkeletonCard';
import DashboardHeader from '../components/DashboardHeader';
import DashboardFooter from '../components/DashboardFooter';
import TVControlBar, { type StatusFilter } from '../components/TVControlBar';
import { ContextMenu, type ContextMenuEntry } from '../components/ui/context-menu';
import { createOrderSearchMatcher } from '../services/orderSearch';
import { matchesTVStatus } from '../services/orderSignals';
import { isAccessError } from '../services/orderLoadError';
import { usePersistedState } from '../hooks/usePersistedState';
import { useMobile } from '../hooks/useMobile';
import MobileLookup from '../components/mobile/MobileLookup';
import { buildTVPages, type TVPage } from '../utils/tvPagePacking';
import { getCenteredLastRowStart } from '../utils/tvGridLayout';
import { INITIAL_ROTATION_PAUSED, shouldAutoRotate } from '../services/rotationPolicy';
import { computeTVGrid } from '../services/tvGrid';
import { isEditableTarget, resolveTVShortcut } from '../utils/keyboardShortcuts';
import GeminiOledBackground from '../components/GeminiOledBackground';
import HolidayIntro from '../components/HolidayIntro';
import { NetworkStatusIndicator } from '../components/NetworkStatusIndicator';
import { useActiveHoliday } from '../hooks/useActiveHoliday';
import { useHolidayIntro } from '../hooks/useHolidayIntro';
import { type AuroraMode, isAuroraUrgent, nextAuroraMode, normalizeAuroraMode } from '../services/auroraMode';

const OrderDetailsModal = lazy(() =>
  import('../components/OrderDetailsModal').then(m => ({ default: m.OrderDetailsModal })),
);

// ─── TVDashboard principal ─────────────────────────────────────────────────────

const CompanyTVSection: React.FC<{
  company: string;
  orders: OdooSaleOrder[];
  isWide: boolean;
  isDense: boolean;
  screenTier: ScreenTier;
  gridCols: number;
  gridRows: number;
  onOrderClick: (order: OdooSaleOrder) => void;
  onOrderContextMenu?: (e: React.MouseEvent<HTMLButtonElement>, order: OdooSaleOrder) => void;
}> = ({ company, orders, isWide, isDense, screenTier, gridCols, gridRows, onOrderClick, onOrderContextMenu }) => (
  <div className="h-full min-h-0 w-full">
    <motion.div
      key={`${company}-grid`}
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      transition={{ duration: 0.5 }}
      className="grid h-full min-h-0 gap-3 lg:gap-4"
      style={{
        gridTemplateColumns: `repeat(${gridCols * 2}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${Math.ceil(orders.length / gridCols)}, minmax(0, 1fr))`,
      }}
    >
      {orders.map((order, index) => {
        const centeredStart = getCenteredLastRowStart(index, orders.length, gridCols);

        return (
          <div
            key={order.id}
            className="min-h-0"
            style={{
              gridColumn: centeredStart ? `${centeredStart} / span 2` : 'span 2',
            }}
          >
            <OdooOrderCard
              order={order}
              isWide={isWide}
              isDense={isDense}
              hidePartner={isDense}
              screenTier={screenTier}
              viewMode="tv"
              onClick={() => onOrderClick(order)}
              onContextMenu={onOrderContextMenu ? (e) => onOrderContextMenu(e, order) : undefined}
            />
          </div>
        );
      })}
    </motion.div>
  </div>
);

export default function TVDashboard() {

  // ── Odoo state (hook compartido) ─────────────────────────────────────────────
  const {
    status: odooStatus,
    orders: odooOrders,
    lastUpdated: odooLastUpdated,
    truncated: odooTruncated,
    error: odooError,
    isLoading: isLoadingOdoo,
    isFetching: isRefreshing,
    refetch,
  } = useOdooOrders();

  const loadOdooOrders = () => refetch();

  // ── Configs + UI ─────────────────────────────────────────────────────────────
  const navigate = useNavigate();
  const [companyConfigs, setCompanyConfigs] = useState<CompanyConfig[]>([]);
  const [storedAuroraMode, setAuroraMode] = usePersistedState<AuroraMode>('vftv:tv:aurora', 'gemini-flow');
  const auroraMode = normalizeAuroraMode(storedAuroraMode);
  const { holiday, now: holidayNow, forced: holidayForced, ready: holidayReady } = useActiveHoliday();
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [selectedOrder, setSelectedOrder]   = useState<OdooSaleOrder | null>(null);
  const [viewMode, setViewMode]             = usePersistedState<ViewMode>('vftv:tv:viewMode', 'tv');
  const [isFullscreen, setIsFullscreen]     = useState(false);
  const containerRef                        = useRef<HTMLDivElement>(null);
  const mainViewportRef                     = useRef<HTMLDivElement>(null);
  const [gridCols, setGridCols]             = useState(4);
  const [gridRows, setGridRows]             = useState(2);
  const [ordersPerPage, setOrdersPerPage]   = useState(8);
  const [isWide, setIsWide]                 = useState(false);
  const [isDense, setIsDense]               = useState(false);
  const [screenTier, setScreenTier]         = useState<ScreenTier>('lg');
  const [toast, setToast]                   = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [statusFilter, setStatusFilter]       = useState<StatusFilter>('all');
  const [clientFilter, setClientFilter]     = usePersistedState<string | null>('vftv:tv:client', null);
  const [textFilter, setTextFilter]         = usePersistedState<string>('vftv:tv:text', '');
  const [rotationPaused, setRotationPaused] = useState(INITIAL_ROTATION_PAUSED);
  const [contextMenu, setContextMenu]       = useState<{ x: number; y: number; order: OdooSaleOrder } | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isMobile = useMobile();
  const holidayIntro = useHolidayIntro(holiday, holidayNow, holidayForced, !isMobile && holidayReady);
  // En móvil `/` es la búsqueda rápida (MobileLookup): sin paginación ni auto-rotación
  const effectiveViewMode: ViewMode = isMobile ? 'desktop' : viewMode;
  const isTVMode = effectiveViewMode === 'tv';

  // ── Helpers ──────────────────────────────────────────────────────────────────

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type });
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  // ── Company configs (para horarios de entrega) ───────────────────────────────
  useEffect(() => {
    const unsub = subscribeToCompanyConfigs(setCompanyConfigs);
    return () => unsub();
  }, []);

  // ── Limpieza general al desmontar (evita fugas en pantallas 24/7) ───────────
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  const handleClearControls = useCallback(() => {
    setClientFilter(null);
    setTextFilter('');
    setRotationPaused(false);
    setStatusFilter('all');
    setCurrentPageIndex(0);
  }, [setClientFilter, setTextFilter]);

  // ── Auto-limpieza por inactividad en modo TV ─────────────────────────────────
  // En una TV de pared desatendida, si un operador aplicó filtros o pausó la
  // rotación y se alejó, auto-restaurar la rotación general tras 3 minutos sin actividad.
  useEffect(() => {
    if (!isTVMode) return;
    const hasActiveFilters = Boolean(
      clientFilter || textFilter || statusFilter !== 'all' || rotationPaused
    );
    if (!hasActiveFilters) return;

    let inactivityTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      handleClearControls();
    }, 180000);
    let lastActivityAt = 0;

    const onActivity = () => {
      const now = Date.now();
      if (now - lastActivityAt < 1000) return;
      lastActivityAt = now;
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          handleClearControls();
        }, 180000);
      }
    };

    window.addEventListener('mousemove', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    window.addEventListener('touchstart', onActivity, { passive: true });

    return () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('touchstart', onActivity);
    };
  }, [isTVMode, clientFilter, textFilter, statusFilter, rotationPaused, handleClearControls]);

  // ── Fullscreen ───────────────────────────────────────────────────────────────
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  // ── Reset scroll on mode change ──────────────────────────────────────────────
  useEffect(() => {
    if (mainViewportRef.current) {
      mainViewportRef.current.scrollTop = 0;
    }
  }, [viewMode]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(err =>
        showToast(`Error al activar pantalla completa: ${err.message}`, 'error')
      );
    } else {
      document.exitFullscreen();
    }
  };

  // ── ResizeObserver para layout adaptativo ────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width <= 0 || height <= 0) continue;
        const grid = computeTVGrid({ width, height, isTVMode });
        setGridCols(grid.cols);
        setGridRows(grid.rows);
        setOrdersPerPage(grid.ordersPerPage);
        setIsWide(grid.isWide);
        // La letra de cada tarjeta la decide getCardFit(); isDense solo queda para
        // el skeleton y para ocultar el cliente en rejillas muy pobladas.
        setIsDense(isTVMode && grid.cols >= 5);
        setScreenTier(grid.screenTier);
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [isTVMode, isMobile]);

  // ── Paginación ───────────────────────────────────────────────────────────────
  const uniqueClients = useMemo(
    () => Array.from(new Set(odooOrders.map(o => o.partner_name))).sort(),
    [odooOrders],
  );

  const filteredOdooOrders = useMemo(() => {
    const matchesClient = (order: OdooSaleOrder) =>
      !clientFilter || order.partner_name.toLowerCase().includes(clientFilter.toLowerCase());

    const matchesText = createOrderSearchMatcher(textFilter);

    return odooOrders.filter(order => matchesClient(order) && matchesText(order) && matchesTVStatus(order, statusFilter));
  }, [odooOrders, statusFilter, clientFilter, textFilter]);

  const groupedOrders = useMemo(() =>
    filteredOdooOrders.reduce((acc, order) => {
      const key = order.partner_name;
      if (!acc[key]) acc[key] = [];
      acc[key].push(order);
      return acc;
    }, {} as Record<string, OdooSaleOrder[]>),
    [filteredOdooOrders]
  );

  const pages = useMemo<TVPage[]>(() => {
    if (isTVMode) {
      return buildTVPages(filteredOdooOrders, { ordersPerPage, gridCols, gridRows });
    }
    return Object.entries(groupedOrders).map(([company, orders]) => ({
      type: 'company' as const,
      company,
      orders,
    }));
  }, [filteredOdooOrders, groupedOrders, ordersPerPage, gridCols, gridRows, isTVMode]);

  // ── Auto-rotate pages (solo en modo TV) ──────────────────────────────────────
  useEffect(() => {
    if (!shouldAutoRotate({
      isTVMode,
      pageCount: pages.length,
      paused: rotationPaused || selectedOrder !== null || contextMenu !== null,
    })) return;
    const interval = setInterval(() => {
      setCurrentPageIndex(prev => (prev + 1) % pages.length);
    }, 10000);
    return () => clearInterval(interval);
  }, [pages.length, isTVMode, rotationPaused, selectedOrder, contextMenu]);

  // ── Atajos de teclado simples (←/→ paginar, Espacio pausar, Esc limpiar) ───
  const hasAnyTVControl = Boolean(clientFilter || textFilter || statusFilter !== 'all' || (isTVMode && rotationPaused));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === ' ' && e.target instanceof Element && e.target.closest('button, a, [role="button"], [role="menuitem"], [role="option"]')) {
        return;
      }
      const action = resolveTVShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        editable: isEditableTarget(e.target),
        modalOpen: selectedOrder !== null,
        menuOpen: contextMenu !== null,
        isTVMode,
        pageCount: pages.length,
        hasFilters: hasAnyTVControl,
      });
      if (!action) return;

      e.preventDefault();
      if (action === 'next-page') {
        setCurrentPageIndex(prev => (prev + 1) % pages.length);
      } else if (action === 'prev-page') {
        setCurrentPageIndex(prev => (prev - 1 + pages.length) % pages.length);
      } else if (action === 'toggle-pause') {
        setRotationPaused(prev => {
          const next = !prev;
          showToast(next ? 'Rotación pausada' : 'Rotación reanudada', 'info');
          return next;
        });
      } else if (action === 'clear-filters') {
        handleClearControls();
        showToast('Filtros limpiados', 'info');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isTVMode,
    pages.length,
    selectedOrder,
    contextMenu,
    hasAnyTVControl,
    handleClearControls,
    showToast,
  ]);

  const handleCardContextMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, order: OdooSaleOrder) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, order });
    },
    [],
  );

  const copyFromMenu = useCallback(async (text: string, label: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(text);
      showToast(`Copiado ${label}`, 'info');
    } catch {
      showToast('No se pudo copiar al portapapeles', 'error');
    }
  }, [showToast]);

  const tvContextMenuItems: ContextMenuEntry[] = useMemo(() => {
    if (!contextMenu) return [];
    const { order } = contextMenu;
    const poNumber = order.customer_reference?.trim() || extractOrderNoteMeta(order).poNumber;
    const isSameClient = clientFilter === order.partner_name;

    const entries: ContextMenuEntry[] = [
      {
        type: 'item',
        id: 'tv-detail',
        label: 'Ver detalle',
        icon: <Eye aria-hidden="true" />,
        onSelect: () => setSelectedOrder(order),
      },
      {
        type: 'item',
        id: 'tv-copy-so',
        label: `Copiar SO (${order.name})`,
        icon: <Copy aria-hidden="true" />,
        onSelect: () => { void copyFromMenu(order.name, `SO ${order.name}`); },
      },
    ];

    if (poNumber) {
      entries.push({
        type: 'item',
        id: 'tv-copy-po',
        label: `Copiar PO (${poNumber})`,
        icon: <Copy aria-hidden="true" />,
        onSelect: () => { void copyFromMenu(poNumber, `PO ${poNumber}`); },
      });
    }

    entries.push({ type: 'separator', id: 'tv-sep-filter' });
    entries.push({
      type: 'item',
      id: 'tv-filter-client',
      label: isSameClient ? 'Quitar filtro de cliente' : 'Filtrar solo este cliente',
      icon: <Filter aria-hidden="true" />,
      onSelect: () => {
        setClientFilter(isSameClient ? null : order.partner_name);
        setCurrentPageIndex(0);
      },
    });

    return entries;
  }, [contextMenu, clientFilter, copyFromMenu, setClientFilter]);

  useEffect(() => {
    if (currentPageIndex >= pages.length && pages.length > 0) setCurrentPageIndex(0);
  }, [pages.length, currentPageIndex]);

  // Al cambiar el filtro de cliente, de estado o la búsqueda, volver a la primera página.
  useEffect(() => {
    setCurrentPageIndex(0);
  }, [clientFilter, textFilter, statusFilter]);

  const safePageIndex = pages.length > 0 ? Math.min(currentPageIndex, pages.length - 1) : 0;
  const currentPage = pages.length > 0 ? pages[safePageIndex] : null;
  const currentHeaderCompany = isTVMode
    ? currentPage?.type === 'company'
      ? currentPage.company
      : currentPage?.type === 'shared'
        ? 'CLIENTES COMPARTIDOS'
        : undefined
    : undefined;
  const currentHeaderCompanyLogo = null;
  const currentCompanyDeliverySchedule = isTVMode && currentPage?.type === 'company'
    ? getEffectiveDeliverySchedule(currentPage.company, currentPage.orders, companyConfigs)
    : null;
  // En escritorio se ven todos los clientes a la vez: los contadores del header cuentan todo lo visible.
  const currentPageOrders = !isTVMode
    ? filteredOdooOrders
    : currentPage?.type === 'company'
    ? currentPage.orders
    : currentPage?.type === 'shared'
      ? currentPage.segments.flatMap(segment => segment.orders)
      : [];
  const currentPageOverdueCount = currentPageOrders.filter(isOrderOverdue).length;
  // Sobre todas las órdenes visibles, no solo la página actual: si dependiera de la
  // página, la aurora cambiaría de velocidad (con salto) en cada rotación de 10 s.
  const ambientOverdueShare = filteredOdooOrders.length > 0
    ? filteredOdooOrders.filter(isOrderOverdue).length / filteredOdooOrders.length
    : 0;
  const currentPageCriticalCount = currentPageOrders.filter(order => {
    const priority = getOrderPriority(order);
    return priority === 'critical' || priority === 'high';
  }).length;

  // ─────────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────────

  if (isMobile) {
    // Las filas planas no tienen encabezado por compañía: el horario viaja al detalle.
    const openOrder = (order: OdooSaleOrder) => setSelectedOrder({
      ...order,
      delivery_times: getEffectiveDeliverySchedule(order.partner_name, [order], companyConfigs) ?? order.delivery_times,
    });
    return (
      <>
        <MobileLookup
          orders={odooOrders}
          isLoading={isLoadingOdoo}
          error={odooError}
          lastUpdated={odooLastUpdated}
          truncated={odooTruncated}
          isRefreshing={isRefreshing}
          onRefresh={loadOdooOrders}
          query={textFilter}
          onQuery={setTextFilter}
          onOpen={openOrder}
        />
        {selectedOrder && (
          <Suspense fallback={null}>
            <OrderDetailsModal order={selectedOrder} isOpen onClose={() => setSelectedOrder(null)} />
          </Suspense>
        )}
        <NetworkStatusIndicator compact />
      </>
    );
  }

  return (
    <div
      ref={mainViewportRef}
      className={`bg-background text-foreground px-4 lg:px-6 font-sans transition-all duration-700 relative custom-scrollbar ${
        isTVMode ? 'tv-viewport' : 'desktop-viewport'
      } ${isFullscreen ? 'w-full h-full' : ''}`}
      // Fondo negro OLED puro: footer y anillos de foco lo heredan del token.
      style={{ '--color-background': '#000000' } as React.CSSProperties}
    >
      {/* Fondo aurora. En modo reactivo se acelera y mete carmesí si más
          de la mitad de lo visible está vencido. El modo se alterna desde el header. */}
      <GeminiOledBackground mode={auroraMode} urgent={isAuroraUrgent(auroraMode, ambientOverdueShare)} holiday={holiday} />

      {/* ── Header ─────────────────────────────────────────────────────────────── */}
      <DashboardHeader
        currentCompany={currentHeaderCompany}
        currentCompanyLogo={currentHeaderCompanyLogo}
        currentCompanyDeliverySchedule={currentCompanyDeliverySchedule}
        currentPageNum={currentPage?.type === 'company' ? currentPage.current : undefined}
        totalPages={currentPage?.type === 'company' ? currentPage.total : undefined}
        screenOrderCount={currentPageOrders.length}
        screenOverdueCount={currentPageOverdueCount}
        screenCriticalCount={currentPageCriticalCount}
        onShowOverdue={() => {
          if (currentPageOverdueCount === 0) return;
          setStatusFilter('overdue');
          setRotationPaused(true);
          setCurrentPageIndex(0);
        }}
        odooStatus={odooStatus}
        odooLastUpdated={odooLastUpdated}
        odooTruncated={odooTruncated}
        isRefreshing={isRefreshing}
        onRefresh={loadOdooOrders}
        viewMode={effectiveViewMode}
        onViewModeChange={setViewMode}
        auroraMode={auroraMode}
        onCycleAurora={() => setAuroraMode(nextAuroraMode(auroraMode))}
        holiday={holiday}
        holidayDate={holidayNow}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        statusFilter={statusFilter}
        clientFilter={clientFilter}
        textFilter={textFilter}
        onClearFilter={handleClearControls}
        isRotationPaused={rotationPaused}
        onResumeRotation={() => setRotationPaused(false)}
        onNavigateAdmin={() => navigate('/admin')}
      />

      {/* ── Main grid ──────────────────────────────────────────────────────────── */}
      <div
        ref={containerRef}
        className={`flex-1 relative flex flex-col z-10 ${
          isTVMode ? 'min-h-0 overflow-hidden pb-1' : 'pb-1'
        }`}
      >
        {odooOrders.length > 0 && (
          <TVControlBar
            isTVMode={isTVMode}
            clients={uniqueClients}
            clientFilter={clientFilter}
            onClient={setClientFilter}
            statusFilter={statusFilter}
            onStatus={setStatusFilter}
            textFilter={textFilter}
            onText={setTextFilter}
            isPaused={rotationPaused}
            onTogglePause={() => setRotationPaused(p => !p)}
            onClear={handleClearControls}
          />
        )}

        {isLoadingOdoo ? (
          <div className="flex flex-col h-full">
            <div className="mb-6 flex items-center justify-between">
              <div className="h-10 w-64 bg-secondary/50 rounded-lg animate-pulse" />
            </div>
            <div
              className="grid gap-3 lg:gap-4 flex-1"
              style={{
                gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
                gridTemplateRows: isTVMode ? `repeat(${gridRows}, minmax(0, 1fr))` : undefined,
              }}
            >
              {Array.from({ length: isTVMode ? (gridCols * gridRows) : 8 }).map((_, i) => (
                <SkeletonCard key={i} isWide={isWide} isDense={isDense} screenTier={screenTier} />
              ))}
            </div>
          </div>
        ) : odooError && odooOrders.length === 0 ? (
          /* Error state — Odoo no disponible */
          <div role="alert" className="flex flex-col items-center justify-center h-full gap-6">
            <div className="w-20 h-20 rounded-3xl bg-red-500/10 flex items-center justify-center border border-red-500/20">
              <WifiOff className="w-10 h-10 text-red-400" />
            </div>
            <div className="text-center space-y-2">
              <h2 className="text-2xl font-bold text-foreground tracking-tight">{isAccessError(odooError) ? 'No se pudieron cargar las órdenes' : 'Sin conexión a Odoo'}</h2>
              <p className="text-muted-foreground max-w-md">{odooError}</p>
              {window.location.hostname === 'localhost' && (
                <p className="text-muted-foreground text-sm">
                  Asegúrate de que el servidor Express proxy esté corriendo:<br />
                  <code className="text-indigo-400 bg-card px-2 py-0.5 rounded text-xs">npm run server</code>
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => loadOdooOrders()}
              disabled={isRefreshing}
              className="flex items-center gap-2 px-6 py-3 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 rounded-2xl font-bold hover:bg-indigo-500/30 transition-all disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              Reintentar
            </button>
          </div>
        ) : odooOrders.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-4">
            <div className="w-20 h-20 rounded-3xl bg-emerald-500/10 flex items-center justify-center border border-emerald-500/20">
              <CheckCircle2 className="w-10 h-10 text-emerald-400" />
            </div>
            <div className="text-center">
              <h2 className="text-2xl font-bold text-foreground tracking-tight">Todo facturado</h2>
              <p className="text-muted-foreground mt-2">No hay órdenes de venta pendientes de facturar en Odoo.</p>
            </div>
          </div>
        ) : pages.length === 0 ? (
          /* Hay órdenes, pero ninguna pasa los filtros activos */
          <div role="status" className="flex flex-col items-center justify-center h-full gap-6">
            <div className="text-center space-y-2">
              <h2 className="text-2xl font-bold text-foreground tracking-tight">Sin órdenes con estos filtros</h2>
              <p className="text-muted-foreground max-w-md">Ninguna orden coincide con el cliente, estado o búsqueda activos.</p>
            </div>
            <button
              type="button"
              onClick={handleClearControls}
              className="flex items-center gap-2 px-6 py-3 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 rounded-2xl font-bold hover:bg-indigo-500/30 transition-all"
            >
              Limpiar filtros
            </button>
          </div>
        ) : isTVMode && currentPage ? (
          /* ── Modo TV: paginación con cards que caben en viewport ──── */
          <div className="flex flex-col h-full min-h-0 relative">
            {currentPage.type === 'company' && currentPage.total && currentPage.total > 1 && (
              <div className="md:hidden absolute top-0 right-0 z-10 text-muted-foreground font-bold uppercase tracking-wider text-xs lg:text-sm bg-background/50 px-2 py-1 rounded backdrop-blur-sm">
                Página {currentPage.current} de {currentPage.total}
              </div>
            )}
            
            {currentPage.type === 'company' ? (
              <CompanyTVSection 
                company={currentPage.company}
                orders={currentPage.orders}
                isWide={isWide}
                isDense={isDense}
                screenTier={screenTier}
                gridCols={gridCols}
                gridRows={gridRows}
                onOrderClick={setSelectedOrder}
                onOrderContextMenu={handleCardContextMenu}
              />
            ) : (
              <SharedTVPage
                page={currentPage}
                gridCols={gridCols}
                gridRows={gridRows}
                isWide={isWide}
                isDense={isDense}
                screenTier={screenTier}
                onOrderClick={setSelectedOrder}
                onOrderContextMenu={handleCardContextMenu}
              />
            )}
          </div>
        ) : !isTVMode && pages.length > 0 ? (
          /* ── Modo Desktop: todas las órdenes con scroll, agrupadas ── */
          <div className="flex flex-col gap-8">
            {pages.map((page, pageIdx) => {
              if (page.type !== 'company') return null;
              const pageData = page;
              return (
              <div key={pageData.company} className={`flex flex-col gap-4${pageIdx >= 2 ? ' cv-auto' : ''}`}>
                {/* Company header */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 lg:gap-5">
                    <CompanyBadge company={pageData.company} size="lg" />
                    <div>
                      <h2 className="text-xl md:text-2xl lg:text-3xl font-bold text-foreground tracking-tight" title={pageData.company}>
                        {getSmartCompanyName(pageData.company, 'header')}
                      </h2>
                      {getEffectiveDeliverySchedule(pageData.company, pageData.orders, companyConfigs) && (
                        <div className="flex items-center gap-1.5 mt-1 text-cyan-300 font-mono-data text-xs lg:text-sm font-semibold tracking-wide">
                          <Clock className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
                          <span>
                            Horario: {getEffectiveDeliverySchedule(pageData.company, pageData.orders, companyConfigs)}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="text-sm text-muted-foreground font-bold uppercase tracking-wider">
                    {pageData.orders.length} {pageData.orders.length === 1 ? 'orden' : 'órdenes'}
                  </span>
                </div>

                {/* Orders grid */}
                <div
                  className="grid gap-4 lg:gap-6"
                  style={{
                    gridTemplateColumns: `repeat(${Math.min(gridCols, 4)}, minmax(0, 1fr))`,
                    gridAutoRows: 'minmax(220px, auto)',
                  }}
                >
                  {pageData.orders.map((order) => (
                    <OdooOrderCard
                      key={order.id}
                      order={order}
                      isWide={false}
                      isDense={false}
                      screenTier={screenTier}
                      viewMode="desktop"
                      onClick={() => setSelectedOrder(order)}
                      onContextMenu={(e) => handleCardContextMenu(e, order)}
                    />
                  ))}
                </div>
              </div>
            )})}
          </div>
        ) : null}
      </div>

      {/* ── Modal de Detalles de Orden ───────────────────────────────────────── */}
      {selectedOrder && (
        <Suspense fallback={null}>
          <OrderDetailsModal
            order={selectedOrder}
            isOpen
            onClose={() => setSelectedOrder(null)}
          />
        </Suspense>
      )}

      <ContextMenu
        open={contextMenu !== null}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        ariaLabel={contextMenu ? `Acciones para ${contextMenu.order.name}` : 'Acciones de orden'}
        items={tvContextMenuItems}
        onClose={() => setContextMenu(null)}
      />

      {/* ── Footer ─────────────────────────────────────────────────────────────── */}
      <DashboardFooter
        totalOrders={filteredOdooOrders.length}
        pages={isTVMode ? pages : []}
        currentPageIndex={safePageIndex}
        onPageChange={setCurrentPageIndex}
        toast={toast}
        holiday={holiday}
      />
      {holidayIntro.show && holiday && (
        <HolidayIntro holiday={holiday} date={holidayNow} onDone={holidayIntro.dismiss} />
      )}
      <NetworkStatusIndicator compact />
    </div>
  );
}
