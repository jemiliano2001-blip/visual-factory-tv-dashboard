import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Search, X } from 'lucide-react';
import { auth } from '../../firebase';
import type { OdooSaleOrder } from '../../services/odoo';
import { createOrderSearchMatcher } from '../../services/orderSearch';
import { getCardPresentation } from '../../services/cardPresentation';
import { getOrderSignalProgress, parseOrderSignalDate } from '../../services/orderSignals';
import { extractOrderNoteMeta } from '../../services/orderNoteParser';
import { matchesShortcut, shortcutCounts, sortByUrgency, type Shortcut } from '../../services/mobileLookup';
import { actorEngineerId, isOrderInEngineerTray } from '../../../shared/orderAssignments';
import { useOrderAssignments } from '../../hooks/useOrderAssignments';
import { useDataFreshness } from '../../hooks/useDataFreshness';
import { getSmartCompanyName } from '../../utils/customerNames';
import { Button } from '../ui/button';

interface MobileLookupProps {
  orders: OdooSaleOrder[];
  isLoading: boolean;
  error: string | null;
  lastUpdated: string | null;
  truncated: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  query: string;
  onQuery: (value: string) => void;
  onOpen: (order: OdooSaleOrder) => void;
}

const SHORTCUTS: Array<{ id: Shortcut; label: string }> = [
  { id: 'overdue', label: 'Vencidas' },
  { id: 'soon', label: 'Por vencer' },
  { id: 'mine', label: 'Mis órdenes' },
];

function OrderRow({ order, onOpen }: { order: OdooSaleOrder; onOpen: (order: OdooSaleOrder) => void }) {
  const progress = getOrderSignalProgress(order);
  const look = getCardPresentation({ progress, commitmentDate: parseOrderSignalDate(order.commitment_date) });
  const po = order.customer_reference?.trim() || extractOrderNoteMeta(order).poNumber;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(order)}
        className="relative flex w-full flex-col gap-1.5 overflow-hidden rounded-lg border border-border bg-card py-3 pl-4 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent"
      >
        <span className={`absolute inset-y-0 left-0 w-1 ${look.accentClass}`} aria-hidden="true" />
        <span className="flex w-full items-baseline gap-2">
          <span className="font-mono-data text-lg font-bold text-foreground">{order.name}</span>
          <span className="min-w-0 flex-1 truncate text-sm text-secondary-foreground">
            {getSmartCompanyName(order.partner_name, 'header')}
          </span>
          <span className="font-mono-data text-sm font-bold tabular-nums text-foreground">{progress}%</span>
        </span>
        <span className="flex w-full items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-mono-data text-muted-foreground">{po ? `PO ${po}` : order.lines[0]?.name}</span>
          <span className={`shrink-0 font-semibold ${look.statusTextClass}`}>{look.timingLabel}</span>
        </span>
        <span className="block h-1 w-full overflow-hidden rounded-full bg-secondary" aria-hidden="true">
          <span className={`block h-full ${look.progressClass}`} style={{ width: `${progress}%` }} />
        </span>
      </button>
    </li>
  );
}

/** Pantalla de `/` en celular: buscar una orden o ver lo que urge, no un tablero. */
export default function MobileLookup({
  orders, isLoading, error, lastUpdated, truncated, isRefreshing, onRefresh, query, onQuery, onOpen,
}: MobileLookupProps) {
  const [shortcut, setShortcut] = useState<Shortcut | null>(null);
  const { team } = useOrderAssignments();
  const freshness = useDataFreshness(lastUpdated);
  const myId = auth.currentUser ? actorEngineerId(auth.currentUser.uid) : null;

  const sorted = useMemo(() => sortByUrgency(orders), [orders]);
  const isMine = useMemo(
    () => (order: OdooSaleOrder) => isOrderInEngineerTray(team, myId, order),
    [team, myId],
  );
  const counts = shortcutCounts(sorted, isMine);
  const results = useMemo(() => {
    const matches = createOrderSearchMatcher(query);
    return sorted.filter(o => matches(o) && (!shortcut || matchesShortcut(o, shortcut, isMine)));
  }, [sorted, query, shortcut, isMine]);

  const clear = () => { onQuery(''); setShortcut(null); };

  return (
    <div className="desktop-viewport bg-background font-sans text-foreground">
      <header className="sticky top-0 z-[60] flex flex-col gap-2 border-b border-border bg-background px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="flex items-center justify-between gap-2">
          <h1 className="font-display text-lg font-bold">Visual Factory</h1>
          <Link to="/admin" className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Admin
          </Link>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="Buscar órdenes"
            placeholder="SO, PO, OT, cliente, ingeniero"
            value={query}
            onChange={e => onQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            className="h-12 w-full rounded-lg border border-input bg-card pl-10 pr-12 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button type="button" onClick={() => onQuery('')} aria-label="Borrar búsqueda" className="absolute right-0.5 top-0.5 flex size-11 items-center justify-center rounded-md text-muted-foreground">
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Atajos">
          {SHORTCUTS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={shortcut === id}
              onClick={() => setShortcut(prev => (prev === id ? null : id))}
              className={`flex min-h-11 flex-col items-center justify-center rounded-lg border px-1 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                shortcut === id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground'
              }`}
            >
              <span className="font-mono-data text-base font-bold tabular-nums">{counts[id]}</span>
              {label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex flex-col gap-2 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <p role="status">
            {results.length} de {orders.length} órdenes
            {freshness && <> · datos de <span className="font-mono-data">{freshness.clock}</span></>}
            {error && orders.length > 0 && <span className="font-semibold text-destructive"> · Sin Odoo</span>}
            {truncated && <span className="font-semibold text-warning"> · Incompleto</span>}
          </p>
          <button type="button" onClick={onRefresh} disabled={isRefreshing} aria-label="Actualizar datos de Odoo" className="flex size-11 shrink-0 items-center justify-center rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <RefreshCw className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>

        {isLoading ? (
          <div aria-busy="true" aria-label="Cargando órdenes" className="flex flex-col gap-2">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-20 animate-pulse rounded-lg bg-card" />)}
          </div>
        ) : error && orders.length === 0 ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="font-semibold">No se pudieron cargar las órdenes</p>
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button type="button" size="lg" onClick={onRefresh}>Reintentar</Button>
          </div>
        ) : orders.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No hay órdenes pendientes de facturar.</p>
        ) : results.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">
              Sin resultados{query ? ` para «${query}»` : ''}. Solo se buscan órdenes por facturar.
            </p>
            <Button type="button" variant="outline" size="lg" onClick={clear}>Limpiar búsqueda</Button>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {results.map(order => <OrderRow key={order.id} order={order} onOpen={onOpen} />)}
          </ul>
        )}
      </main>
    </div>
  );
}
