/** Lógica pura de la pestaña Solicitudes: agrupar, antigüedad y avance. */
import type { InvoiceRequest, LineProgress } from '../../shared/invoiceRequests';

export interface RequestGroup { key: string; label: string; requests: InvoiceRequest[] }

/** Pendientes por cliente: la más antigua primero, dentro del grupo y entre grupos. */
export function groupPendingByClient(requests: InvoiceRequest[]): RequestGroup[] {
  const sorted = [...requests].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  return groupInOrder(sorted, r => ({ key: r.partnerName, label: r.partnerName }));
}

/** Hechas por mes de `doneAt` (ya vienen de la más reciente a la más vieja). */
export function groupDoneByMonth(requests: InvoiceRequest[]): RequestGroup[] {
  return groupInOrder(requests, r => {
    const d = new Date(r.doneAt ?? '');
    if (Number.isNaN(d.getTime())) return { key: 'sin-fecha', label: 'Sin fecha' };
    const label = d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
    return { key: `${d.getFullYear()}-${d.getMonth()}`, label: label.charAt(0).toUpperCase() + label.slice(1) };
  });
}

function groupInOrder(requests: InvoiceRequest[], of: (r: InvoiceRequest) => { key: string; label: string }): RequestGroup[] {
  const groups = new Map<string, RequestGroup>();
  for (const r of requests) {
    const { key, label } = of(r);
    const group = groups.get(key);
    if (group) group.requests.push(r);
    else groups.set(key, { key, label, requests: [r] });
  }
  return [...groups.values()];
}

/** Días lun-vie transcurridos después del día de la solicitud (hora local). */
export function businessDaysSince(iso: string, now: Date): number {
  const from = new Date(iso);
  if (Number.isNaN(from.getTime())) return 0;
  const day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let count = 0;
  while (day < today) {
    day.setDate(day.getDate() + 1);
    if (day.getDay() !== 0 && day.getDay() !== 6) count += 1;
  }
  return count;
}

export const OLD_REQUEST_DAYS = 3;

export function ageLabel(days: number): string {
  if (days <= 0) return 'Reciente';
  return days === 1 ? 'Hace 1 día hábil' : `Hace ${days} días hábiles`;
}

/** Promedio del avance por partida (0-100); `null` si Odoo no reportó avance. */
export function progressPercent(progress: LineProgress[] | undefined): number | null {
  const valid = (progress ?? []).filter(p => p.qty > 0);
  if (valid.length === 0) return null;
  const ratio = valid.reduce((sum, p) => sum + Math.min(1, Math.max(0, p.done / p.qty)), 0) / valid.length;
  return Math.floor(ratio * 100 + 1e-9);
}
