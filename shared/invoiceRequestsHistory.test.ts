import assert from 'node:assert/strict';
import test from 'node:test';
import {
  droppedRequests, markInvoiceRequestDone, normalizeInvoiceRequests, queryDoneHistory,
  HISTORY_PAGE_SIZE, MAX_DONE_KEPT, type InvoiceRequest,
} from './invoiceRequests';

const actor = { uid: 'u1', email: null, name: 'Ana' };
const make = (i: number, status: 'pendiente' | 'hecha'): InvoiceRequest => ({
  id: `r${i}`, orderId: i + 1, orderName: `SO${i}`, partnerName: 'Bosch', customerReference: null,
  type: 'factura', status, requestedBy: actor, requestedAt: '2026-01-01T00:00:00.000Z',
  ...(status === 'hecha' ? { doneBy: actor, doneAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() } : {}),
});

test('lo que el recorte saca sale en droppedRequests; las pendientes nunca', () => {
  const done = Array.from({ length: MAX_DONE_KEPT }, (_, i) => make(i + 1, 'hecha'));
  const prev = normalizeInvoiceRequests({ requests: [make(999, 'pendiente'), ...done], updatedAt: '' });
  const next = markInvoiceRequestDone(prev, 'r999', { actor, now: '2026-02-01T00:00:00.000Z' });
  assert.deepEqual(droppedRequests(prev, next).map(r => r.id), ['r1']);
  assert.deepEqual(droppedRequests(prev, prev), []);
});

test('historial junta documento y archivo sin repetir, ordena, filtra y pagina', () => {
  const state = normalizeInvoiceRequests({ requests: [make(5, 'hecha'), make(6, 'pendiente')], updatedAt: '' });
  const archive = [make(1, 'hecha'), make(5, 'hecha'), { basura: true }];
  assert.deepEqual(queryDoneHistory(state, archive, {}).requests.map(r => r.id), ['r5', 'r1']);
  assert.deepEqual(queryDoneHistory(state, archive, { q: ' so1 ' }).requests.map(r => r.id), ['r1']);
  assert.equal(queryDoneHistory(state, archive, { type: 'remision' }).total, 0);
  const many = Array.from({ length: HISTORY_PAGE_SIZE + 3 }, (_, i) => make(i + 10, 'hecha'));
  const page = queryDoneHistory(state, many, { offset: String(HISTORY_PAGE_SIZE) });
  assert.equal(page.total, HISTORY_PAGE_SIZE + 4);
  assert.equal(page.requests.length, 4);
});
