import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OdooSaleOrder } from './odoo';
import { matchesShortcut, shortcutCounts, sortByUrgency } from './mobileLookup';

const day = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();
const order = (id: number, commitment: string | null, delivered = 0) => ({
  id, name: `SO${id}`, commitment_date: commitment, qty_total: 10, qty_delivered: delivered,
  lines: [{ name: 'pieza', qty: 10, delivered }],
}) as unknown as OdooSaleOrder;

const late = order(1, at(-10));
const veryLate = order(2, at(-40));
const soon = order(3, at(1));
const later = order(4, at(20));
const noDate = order(5, null);
const done = order(6, at(-90), 10);
const all = [done, noDate, later, soon, late, veryLate];
const isMine = (o: OdooSaleOrder) => o.id === 4 || o.id === 6;

test('ordena por urgencia: más atraso, compromiso cercano, sin fecha y entregadas', () => {
  assert.deepEqual(sortByUrgency(all).map(o => o.id), [2, 1, 3, 4, 5, 6]);
  assert.equal(all[0], done, 'no muta la lista original');
});

test('atajos: vencidas, por vencer y mías', () => {
  const ids = (s: 'overdue' | 'soon' | 'mine') => all.filter(o => matchesShortcut(o, s, isMine)).map(o => o.id);
  assert.deepEqual(ids('overdue'), [1, 2]);
  assert.deepEqual(ids('soon'), [3]);
  assert.deepEqual(ids('mine'), [6, 4]);
  assert.deepEqual(shortcutCounts(all, isMine), { overdue: 2, soon: 1, mine: 2 });
});
