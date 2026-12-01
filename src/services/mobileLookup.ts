/** Atajos y orden de la búsqueda rápida en celular. Lógica pura. */
import type { OdooSaleOrder } from './odoo';
import {
  getOrderSignalPriority,
  isOrderSignalFullyDelivered,
  isOrderSignalOverdue,
  parseOrderSignalDate,
} from './orderSignals';

export type Shortcut = 'overdue' | 'soon' | 'mine';
type IsMine = (order: OdooSaleOrder) => boolean;

export function matchesShortcut(order: OdooSaleOrder, shortcut: Shortcut, isMine: IsMine): boolean {
  if (shortcut === 'mine') return isMine(order);
  if (shortcut === 'overdue') return isOrderSignalOverdue(order);
  // "high" = vence en 2 días o menos y todavía no está vencida.
  return getOrderSignalPriority(order) === 'high';
}

export function shortcutCounts(orders: readonly OdooSaleOrder[], isMine: IsMine): Record<Shortcut, number> {
  const count = (shortcut: Shortcut) => orders.filter(o => matchesShortcut(o, shortcut, isMine)).length;
  return { overdue: count('overdue'), soon: count('soon'), mine: count('mine') };
}

/** Compromiso más antiguo primero (más atraso), luego sin fecha y al final las entregadas. */
export function sortByUrgency(orders: readonly OdooSaleOrder[]): OdooSaleOrder[] {
  const key = (order: OdooSaleOrder): [number, number] => {
    const commitment = parseOrderSignalDate(order.commitment_date)?.getTime();
    if (isOrderSignalFullyDelivered(order)) return [2, commitment ?? 0];
    return commitment === undefined ? [1, 0] : [0, commitment];
  };
  return [...orders].sort((a, b) => {
    const [groupA, dateA] = key(a);
    const [groupB, dateB] = key(b);
    return groupA - groupB || dateA - dateB;
  });
}
