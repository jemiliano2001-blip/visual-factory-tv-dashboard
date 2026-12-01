import { useMemo } from 'react';
import type { OdooSaleOrder } from '../../services/odoo';
import { getCardPresentation } from '../../services/cardPresentation';
import { getOrderSignalProgress, parseOrderSignalDate } from '../../services/orderSignals';
import { extractOrderNoteMeta } from '../../services/orderNoteParser';
import { sortByUrgency } from '../../services/mobileLookup';
import type { InvoiceRequest } from '../../../shared/invoiceRequests';
import { getSmartCompanyName } from '../../utils/customerNames';
import { RequestBadges } from '../RequestDialog';
import { Checkbox } from '../ui/checkbox';

interface MobileOrderListProps {
  orders: OdooSaleOrder[];
  getEngineerName: (order: OdooSaleOrder) => string | null;
  pendingByOrder?: Map<number, InvoiceRequest[]>;
  /** Con selección activa, tocar una fila la marca en lugar de abrirla. */
  selecting: boolean;
  selection: Record<string, boolean>;
  onToggle: (order: OdooSaleOrder) => void;
  onOpen: (order: OdooSaleOrder) => void;
}

/** Órdenes en celular: una fila por orden, lo más urgente arriba. */
export default function MobileOrderList({
  orders, getEngineerName, pendingByOrder, selecting, selection, onToggle, onOpen,
}: MobileOrderListProps) {
  const sorted = useMemo(() => sortByUrgency(orders), [orders]);

  if (sorted.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">No hay órdenes pendientes de facturar.</p>;
  }

  return (
    <ul className="flex flex-col gap-2">
      {sorted.map(order => {
        const progress = getOrderSignalProgress(order);
        const look = getCardPresentation({ progress, commitmentDate: parseOrderSignalDate(order.commitment_date) });
        const po = order.customer_reference?.trim() || extractOrderNoteMeta(order).poNumber;
        const engineer = getEngineerName(order);
        const selected = Boolean(selection[order.id]);
        return (
          <li key={order.id} className="flex items-stretch gap-2">
            {selecting && (
              <span className="flex w-11 shrink-0 items-center justify-center">
                <Checkbox checked={selected} onCheckedChange={() => onToggle(order)} aria-label={`Seleccionar la orden ${order.name}`} />
              </span>
            )}
            <button
              type="button"
              onClick={() => (selecting ? onToggle(order) : onOpen(order))}
              aria-pressed={selecting ? selected : undefined}
              className={`relative flex min-w-0 flex-1 flex-col gap-1.5 overflow-hidden rounded-lg border bg-card py-3 pl-4 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent ${selected ? 'border-primary' : 'border-border'}`}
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
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  <span className="font-mono-data">{po ? `PO ${po}` : order.lines[0]?.name}</span>
                  {engineer && ` · ${engineer}`}
                </span>
                <span className={`shrink-0 font-semibold ${look.statusTextClass}`}>{look.timingLabel}</span>
              </span>
              <span className="block h-1 w-full overflow-hidden rounded-full bg-secondary" aria-hidden="true">
                <span className={`block h-full ${look.progressClass}`} style={{ width: `${progress}%` }} />
              </span>
              <RequestBadges requests={pendingByOrder?.get(order.id)} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
