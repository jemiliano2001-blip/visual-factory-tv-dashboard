import React, { useState } from 'react';
import type { OdooSaleOrder } from '../services/odoo';
import { auth } from '../firebase';
import { useOrderAssignments } from '../hooks/useOrderAssignments';
import { claimOrdersRemote, followOrdersRemote, releaseOrdersRemote } from '../services/orderAssignments';
import { actorEngineerId, getOrderEngineerId, isOrderInEngineerTray } from '../../shared/orderAssignments';
import { Button } from './ui/button';

/**
 * Fila "Ingeniero" del detalle de orden. Mismas reglas que el Admin: si la orden
 * ya es de otra persona se sigue, no se le quita.
 */
export function OrderEngineerRow({ order, canEdit, onAssign }: {
  order: OdooSaleOrder;
  canEdit: boolean;
  /** Asignar a otra persona; el diálogo lo abre quien muestra el detalle. */
  onAssign?: () => void;
}) {
  const { team, setTeamData } = useOrderAssignments();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const myId = auth.currentUser ? actorEngineerId(auth.currentUser.uid) : null;
  const ownerId = getOrderEngineerId(team.assignments, order);
  const ownerName = team.engineers.find(e => e.id === ownerId)?.name ?? null;
  const inMyTray = isOrderInEngineerTray(team, myId, order);
  const action = inMyTray
    ? { label: 'Soltar', run: releaseOrdersRemote }
    : ownerName
      ? { label: 'Seguir', run: followOrdersRemote }
      : { label: 'Asignármela', run: claimOrdersRemote };

  const apply = async () => {
    setSaving(true);
    setError(null);
    try {
      setTeamData(await action.run([order.name]));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="px-4 py-2 min-h-[48px]">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">Ingeniero</span>
        <span className="truncate text-sm font-medium text-foreground">{ownerName ?? 'Sin asignar'}</span>
      </div>
      {canEdit && (
        <div className="flex justify-end gap-2 pb-1">
          {onAssign && <Button type="button" variant="ghost" size="lg" onClick={onAssign}>Asignar a…</Button>}
          <Button type="button" variant="outline" size="lg" disabled={saving} onClick={apply}>
            {saving ? 'Guardando…' : action.label}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
