/**
 * Pestaña "Solicitudes": lo que los ingenieros pidieron a facturación.
 * Se marcan "Hecha" solas cuando Odoo ya las cumplió (el servidor lo revisa al leer); mientras,
 * cada partida muestra su avance en Odoo. Quien factura también puede marcarla a mano.
 * Pendientes por cliente; hechas por mes, con todo el historial (búsqueda en el servidor).
 */
import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { ChevronRight, Search, X } from 'lucide-react';
import { useDoneHistory, useInvoiceRequests, useMarkInvoiceRequestDone } from '../../hooks/useInvoiceRequests';
import { useOdooOrders } from '../../hooks/useOdooOrders';
import { extractOrderNoteMeta, type OrderNoteMeta } from '../../services/orderNoteParser';
import {
  OLD_REQUEST_DAYS, ageLabel, businessDaysSince, groupDoneByMonth, groupPendingByClient,
  progressPercent, type RequestGroup,
} from '../../services/requestsView';
import { CopyButton } from '../CopyButton';
import CompanyBadge from '../CompanyBadge';
import { actorLabel, matchesRequestSearch, type InvoiceRequest, type LineProgress } from '../../../shared/invoiceRequests';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { SegmentedControl } from '../ui/segmented-control';
import { EmptyState } from '../ui/empty-state';

type TypeFilter = 'all' | 'factura' | 'remision';
const VISIBLE_LINES = 3;
const fmt = (iso: string | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? format(d, 'dd/MM/yyyy HH:mm') : '—';
};
const qty = (n: number) => String(Math.round(n * 100) / 100);

function useDebounced(value: string, ms = 350): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

function RequestsSkeleton() {
  return (
    <div role="status" aria-label="Cargando solicitudes" className="space-y-4">
      <div className="h-10 w-full max-w-md rounded-xl bg-muted/50 animate-pulse" />
      <div className="space-y-3">
        {[0, 1, 2].map(idx => (
          <div key={idx} className="rounded-2xl border border-border bg-card p-4 space-y-3 animate-pulse">
            <div className="flex flex-wrap items-center gap-2">
              <div className="h-5 w-28 rounded-md bg-muted" />
              <div className="h-5 w-24 rounded-full bg-muted" />
              <div className="h-4 w-44 rounded bg-muted/80" />
            </div>
            <div className="h-4 w-3/4 rounded bg-muted/70" />
            <div className="h-3.5 w-1/2 rounded bg-muted/60" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Bar({ percent, label }: { percent: number; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-success" style={{ width: `${percent}%` }} />
    </div>
  );
}

/** Partidas pedidas; en factura completa de OHD no hay partidas y se listan las de las claves SAT. */
function RequestLines({ request, progress }: { request: InvoiceRequest; progress?: LineProgress[] }) {
  const items = request.lines?.length
    ? request.lines.map(l => ({ lineId: l.lineId, name: l.name, amount: `${qty(l.qty)}${l.unit ? ` ${l.unit}` : ''}` }))
    : (request.satKeys ?? []).map(k => ({ lineId: k.lineId, name: k.name, amount: null }));
  if (items.length === 0) return null;
  const missingSat = request.satKeys?.filter(k => !k.code).length ?? 0;
  const list = (
    <ul className="divide-y divide-border">
      {items.map(item => {
        const p = progress?.find(x => x.lineId === item.lineId);
        const sat = request.satKeys?.find(k => k.lineId === item.lineId);
        return (
          <li key={item.lineId} className="space-y-1 py-2 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="min-w-0 text-foreground">
                {item.amount && <><span className="font-mono-data font-semibold">{item.amount}</span> — </>}{item.name}
              </span>
              {p && (
                <span className="text-muted-foreground">
                  <span className="font-mono-data">{qty(p.done)}</span> de <span className="font-mono-data">{qty(p.qty)}</span> en Odoo
                </span>
              )}
            </div>
            {p && p.qty > 0 && <Bar percent={Math.min(100, Math.floor((p.done / p.qty) * 100))} label={`Avance de ${item.name}`} />}
            {sat && (sat.code ? (
              <p className="text-xs text-muted-foreground">
                Clave SAT <span className="font-mono-data font-semibold text-data">{sat.code}</span>
                {!sat.inList && <span className="font-medium text-warning"> (fuera de la lista de OHD, validar)</span>}
              </p>
            ) : <p className="text-xs font-medium text-warning">Sin clave SAT — Mary elige/valida</p>)}
          </li>
        );
      })}
    </ul>
  );
  if (items.length <= VISIBLE_LINES) return list;
  return (
    <details className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg text-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
        Ver <span className="font-mono-data">{items.length}</span> partidas
        {missingSat > 0 && <span className="font-medium text-warning">· <span className="font-mono-data">{missingSat}</span> sin clave SAT</span>}
      </summary>
      {list}
    </details>
  );
}

function RequestCard({ request, meta, action, progress, now }: {
  request: InvoiceRequest; meta?: OrderNoteMeta; action?: React.ReactNode; progress?: LineProgress[]; now: Date;
}) {
  // PO y requisitor salen de la orden en Odoo (nota, client_order_ref, origin/requisitor) o de lo guardado en la solicitud.
  const poNumber = meta?.poNumber ?? request.customerReference;
  const requester = meta?.clientContact ?? request.requester ?? null;
  const isFactura = request.type === 'factura';
  const pending = request.status === 'pendiente';
  const days = pending ? businessDaysSince(request.requestedAt, now) : 0;
  const percent = progressPercent(progress);
  return (
    <li className="space-y-2.5 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono-data text-base font-bold text-foreground">{request.orderName}</span>
        <CopyButton value={request.orderName} label={`Copiar SO ${request.orderName}`} />
        <Badge variant={isFactura ? 'default' : 'info'} size="md">{isFactura ? (request.lines?.length && request.partial !== false ? 'Factura parcial' : 'Factura') : 'Remisión'}</Badge>
        {pending && <Badge variant={days > OLD_REQUEST_DAYS ? 'warning' : 'muted'} size="md">{ageLabel(days)}</Badge>}
        {!pending && <span className="text-sm text-foreground">{request.partnerName}</span>}
        {percent !== null && <span className="ml-auto text-sm text-muted-foreground"><span className="font-mono-data font-bold text-foreground">{percent}%</span> en Odoo</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
        <span className="flex items-center gap-1">
          <span className="text-muted-foreground">PO:</span>
          {poNumber ? (
            <>
              <span className="font-mono-data font-bold text-data">{poNumber}</span>
              <CopyButton value={poNumber} label={`Copiar PO ${poNumber}`} />
            </>
          ) : <span className="text-muted-foreground">Sin PO</span>}
        </span>
        <span className="flex items-center gap-1">
          <span className="text-muted-foreground">Requisitor:</span>
          {requester ? (
            <>
              <span className="text-foreground">{requester}</span>
              <CopyButton value={requester} label={`Copiar requisitor ${requester}`} />
            </>
          ) : <span className="text-muted-foreground">Sin requisitor</span>}
        </span>
      </div>
      {isFactura && !request.lines?.length && <p className="text-sm text-foreground">Factura de la orden completa</p>}
      <RequestLines request={request} progress={progress} />
      {request.resolvedWithDelivery && (
        <p className="text-sm font-medium text-warning">
          Se hizo remisión <span className="font-mono-data">{request.resolvedWithDelivery}</span> en vez de factura
        </p>
      )}
      {request.note && (
        <p className="rounded-lg bg-muted/40 px-3 py-2 text-sm text-foreground">
          <span className="font-medium text-muted-foreground">Nota:</span> {request.note}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Pidió {actorLabel(request.requestedBy)} · <span className="font-mono-data">{fmt(request.requestedAt)}</span>
        {request.status === 'hecha' && request.doneBy && (
          <> · Hecha por {actorLabel(request.doneBy)} · <span className="font-mono-data">{fmt(request.doneAt)}</span></>
        )}
      </p>
      {action}
    </li>
  );
}

function GroupSection({ group, logo, children }: { group: RequestGroup; logo?: boolean; children: (r: InvoiceRequest) => React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        {logo && <CompanyBadge company={group.label} size="sm" />}
        {group.label}
        <span className="font-mono-data font-medium text-muted-foreground">{group.requests.length}</span>
      </h3>
      <ul className="space-y-2">{group.requests.map(children)}</ul>
    </section>
  );
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : '');

export default function RequestsTab() {
  const query = useInvoiceRequests();
  const markDone = useMarkInvoiceRequestDone();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'pending' | 'done'>('pending');
  const [type, setType] = useState<TypeFilter>('all');
  const { orders } = useOdooOrders();
  const metaByOrder = useMemo(() => new Map(orders.map(o => [o.id, extractOrderNoteMeta(o)])), [orders]);

  const trimmedQuery = search.trim().toLowerCase();
  const history = useDoneHistory({ q: useDebounced(trimmedQuery), type, enabled: view === 'done' });

  const { pendingTotal, pendingGroups, pendingShown } = useMemo(() => {
    const all = (query.data?.requests ?? []).filter(r => r.status === 'pendiente');
    const filtered = all.filter(r =>
      (type === 'all' || r.type === type) && matchesRequestSearch(r, trimmedQuery, metaByOrder.get(r.orderId)));
    return { pendingTotal: all.length, pendingShown: filtered.length, pendingGroups: groupPendingByClient(filtered) };
  }, [query.data?.requests, trimmedQuery, type, metaByOrder]);

  const doneRequests = useMemo(() => history.data?.pages.flatMap(p => p.requests) ?? [], [history.data]);
  const doneGroups = useMemo(() => groupDoneByMonth(doneRequests), [doneRequests]);
  const doneTotal = history.data?.pages[0]?.total;

  if (query.isLoading) return <RequestsSkeleton />;
  if (!query.data) {
    return (
      <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
        No se pudieron cargar las solicitudes. {errorText(query.error)}
      </div>
    );
  }

  const now = new Date();
  const filtering = trimmedQuery !== '' || type !== 'all';
  const clearFilters = () => { setSearch(''); setType('all'); };
  const noMatch = (
    <EmptyState
      title="Ninguna solicitud coincide con el filtro"
      action={<Button type="button" variant="secondary" size="lg" onClick={clearFilters}>Limpiar filtros</Button>}
    />
  );

  return (
    <div className="space-y-5">
      {query.isError && (
        <div role="alert" className="rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
          No se pudo actualizar la lista; se muestran las últimas solicitudes cargadas. {errorText(query.error)}
        </div>
      )}
      {markDone.isError && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
          {errorText(markDone.error) || 'No se pudo marcar como hecha.'}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          label="Ver solicitudes"
          value={view}
          onChange={setView}
          options={[
            { value: 'pending', label: <>Pendientes (<span className="font-mono-data">{pendingTotal}</span>)</> },
            { value: 'done', label: 'Hechas' },
          ]}
        />
        <SegmentedControl<TypeFilter>
          label="Tipo de solicitud"
          value={type}
          onChange={setType}
          options={[{ value: 'all', label: 'Todas' }, { value: 'factura', label: 'Factura' }, { value: 'remision', label: 'Remisión' }]}
        />
        <search aria-label="Buscar solicitudes" className="block min-w-64 max-w-md flex-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <label htmlFor="requests-search" className="sr-only">Buscar por SO, cliente, PO, nota o quien pidió</label>
            <Input
              id="requests-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && search) {
                  e.preventDefault();
                  setSearch('');
                }
              }}
              placeholder="SO, cliente, PO, nota o solicitante…"
              className={search ? 'pl-10 pr-10' : 'pl-10'}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Limpiar búsqueda de solicitudes"
                title="Limpiar búsqueda"
                className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </search>
      </div>

      {view === 'pending' ? (
        <section aria-labelledby="req-pend" className="space-y-5">
          <h2 id="req-pend" className="sr-only">Solicitudes pendientes</h2>
          {pendingShown === 0 && (filtering && pendingTotal > 0
            ? noMatch
            : <EmptyState title="No hay solicitudes pendientes" hint="Se piden desde Órdenes: marca partidas y usa «Pedir factura o remisión»." />)}
          {pendingGroups.map(group => (
            <GroupSection key={group.key} group={group} logo>
              {r => (
                <RequestCard
                  key={r.id}
                  now={now}
                  request={r}
                  meta={metaByOrder.get(r.orderId)}
                  progress={query.data.progress?.[r.id]}
                  action={confirmId === r.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-foreground">¿Ya quedó hecha?</span>
                      <Button
                        type="button" size="lg" disabled={markDone.isPending}
                        onClick={() => markDone.mutate(r.id, { onSettled: () => setConfirmId(null) })}
                      >
                        {markDone.isPending ? 'Guardando…' : 'Sí, ya está hecha'}
                      </Button>
                      <Button type="button" size="lg" variant="ghost" disabled={markDone.isPending} onClick={() => setConfirmId(null)}>No todavía</Button>
                    </div>
                  ) : (
                    <Button type="button" size="lg" variant="secondary" onClick={() => setConfirmId(r.id)}>Marcar como hecha</Button>
                  )}
                />
              )}
            </GroupSection>
          ))}
        </section>
      ) : (
        <section aria-labelledby="req-done" className="space-y-5">
          <h2 id="req-done" className="sr-only">Solicitudes hechas</h2>
          {history.isError && (
            <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
              No se pudo cargar el historial. {errorText(history.error)}
            </div>
          )}
          {history.isLoading && <RequestsSkeleton />}
          {doneTotal !== undefined && doneTotal > 0 && (
            <p className="text-sm text-muted-foreground" role="status">
              <span className="font-mono-data">{doneRequests.length}</span> de <span className="font-mono-data">{doneTotal}</span> hechas
            </p>
          )}
          {doneTotal === 0 && (filtering ? noMatch : <EmptyState title="Todavía no hay solicitudes hechas" />)}
          {doneGroups.map(group => (
            <GroupSection key={group.key} group={group}>
              {r => <RequestCard key={r.id} now={now} request={r} meta={metaByOrder.get(r.orderId)} />}
            </GroupSection>
          ))}
          {history.hasNextPage && (
            <Button type="button" size="lg" variant="secondary" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
              {history.isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
