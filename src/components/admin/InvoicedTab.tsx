/**
 * Sección "Facturadas": consulta bajo demanda de órdenes ya facturadas en Odoo, para recuperar
 * información vieja. Busca al enviar (no por tecla) para no cargar a Odoo.
 */
import { useState, type FormEvent } from 'react';
import { format } from 'date-fns';
import { ChevronRight, Search } from 'lucide-react';
import { useInvoicedOrders } from '../../hooks/useInvoicedOrders';
import { getDeliveryProgress, parseOdooDate, type OdooSaleOrder } from '../../services/odoo';
import { extractOrderNoteMeta } from '../../services/orderNoteParser';
import CompanyBadge from '../CompanyBadge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { EmptyState } from '../ui/empty-state';

const day = (value: string | null | undefined) => {
  const d = parseOdooDate(value);
  return d ? format(d, 'dd/MM/yyyy') : '—';
};

function Row({ order, onOpen }: { order: OdooSaleOrder; onOpen: (order: OdooSaleOrder) => void }) {
  const po = order.customer_reference?.trim() || extractOrderNoteMeta(order).poNumber;
  const invoices = (order.invoices ?? []).filter(i => i.state !== 'cancel').map(i => i.name).join(', ');
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(order)}
        className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <CompanyBadge company={order.partner_name} size="sm" />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-mono-data text-base font-bold text-foreground">{order.name}</span>
            <span className="truncate text-sm text-foreground">{order.partner_name}</span>
          </span>
          <span className="block truncate text-sm text-muted-foreground">{order.main_product}</span>
          <span className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
            <span>PO: {po ? <span className="font-mono-data font-semibold text-data">{po}</span> : 'sin PO'}</span>
            <span>Orden: <span className="font-mono-data">{day(order.date_order)}</span></span>
            {invoices && <span>Factura: <span className="font-mono-data text-foreground">{invoices}</span></span>}
            <span>Entregado: <span className="font-mono-data">{getDeliveryProgress(order)}%</span></span>
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

export default function InvoicedTab({ onOpenDetail }: { onOpenDetail: (order: OdooSaleOrder) => void }) {
  const [text, setText] = useState('');
  const [submitted, setSubmitted] = useState('');
  const query = useInvoicedOrders(submitted);
  const orders = query.data?.pages.flatMap(p => p.orders) ?? [];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = text.trim();
    if (next === submitted) void query.refetch();
    else setSubmitted(next);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} role="search" className="space-y-1.5">
        <label htmlFor="invoiced-search" className="text-sm font-medium text-foreground">Buscar órdenes facturadas</label>
        <div className="flex max-w-2xl gap-2">
          <Input
            id="invoiced-search"
            type="search"
            enterKeyHint="search"
            maxLength={100}
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder="SO, PO, OT, cliente o pieza"
          />
          <Button type="submit" size="lg" disabled={query.isFetching}>
            <Search aria-hidden="true" />
            Buscar
          </Button>
        </div>
      </form>

      {query.isError && (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
          {query.error instanceof Error ? query.error.message : 'No se pudo buscar.'}
        </div>
      )}

      {query.isLoading ? (
        <div role="status" aria-label="Buscando en Odoo" className="space-y-2">
          {[0, 1, 2, 3].map(i => <div key={i} className="h-20 animate-pulse rounded-xl bg-muted/50" />)}
        </div>
      ) : query.data && orders.length === 0 ? (
        <EmptyState role="status" title={`Ninguna orden facturada coincide con "${submitted}"`} hint="Prueba con menos palabras o solo el número de SO, PO u OT." />
      ) : orders.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground" role="status">
            {submitted ? 'Resultados' : 'Facturadas más recientes'}: <span className="font-mono-data">{orders.length}</span>
            {query.hasNextPage && ' (hay más)'}
          </p>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {orders.map(order => <Row key={order.id} order={order} onOpen={onOpenDetail} />)}
          </ul>
        </>
      )}

      {query.hasNextPage && (
        <Button type="button" size="lg" variant="secondary" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Cargando…' : 'Cargar más'}
        </Button>
      )}
    </div>
  );
}
