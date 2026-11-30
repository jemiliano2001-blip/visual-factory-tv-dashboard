import assert from 'node:assert/strict';
import test from 'node:test';
import type { InvoiceRequest } from '../../shared/invoiceRequests';
import { businessDaysSince, groupDoneByMonth, groupPendingByClient, progressPercent } from './requestsView';

const req = (id: string, partnerName: string, requestedAt: string, doneAt?: string) =>
  ({ id, partnerName, requestedAt, doneAt }) as InvoiceRequest;

test('pendientes por cliente, la más antigua primero', () => {
  const groups = groupPendingByClient([
    req('b2', 'Bosch', '2026-11-05'), req('f1', 'Fisher', '2026-11-01'), req('b1', 'Bosch', '2026-11-02'),
  ]);
  assert.deepEqual(groups.map(g => [g.label, g.requests.map(r => r.id)]), [['Fisher', ['f1']], ['Bosch', ['b1', 'b2']]]);
});

test('hechas por mes respetando el orden recibido', () => {
  const groups = groupDoneByMonth([
    req('a', 'x', '', '2026-11-20T12:00:00Z'), req('b', 'x', '', '2026-11-02T12:00:00Z'), req('c', 'x', '', '2026-10-15T12:00:00Z'),
  ]);
  assert.deepEqual(groups.map(g => g.requests.map(r => r.id)), [['a', 'b'], ['c']]);
  assert.match(groups[0].label, /Noviembre/);
});

test('días hábiles: el fin de semana no cuenta', () => {
  // viernes 27-nov-2026 → lunes 30-nov-2026
  assert.equal(businessDaysSince(new Date(2026, 10, 27, 18).toISOString(), new Date(2026, 10, 30, 9)), 1);
  assert.equal(businessDaysSince('basura', new Date()), 0);
});

test('avance promedio por partida, sin pasar de 100 y null sin datos', () => {
  assert.equal(progressPercent([{ lineId: 1, done: 6, qty: 10 }, { lineId: 2, done: 9, qty: 3 }]), 80);
  assert.equal(progressPercent(undefined), null);
});
