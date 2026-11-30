import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOrderSearchDomain } from './orderQuery';

test('vacío no filtra', () => {
  assert.deepEqual(buildOrderSearchDomain('  - / '), []);
});

test('SO con prefijo y ceros busca solo en el nombre', () => {
  for (const query of ['SO1794', 'S01794', 'so 001794']) {
    assert.deepEqual(buildOrderSearchDomain(query), ['|', ['name', 'ilike', 'S01794'], ['name', 'ilike', 'SO1794']], query);
  }
});

test('PO busca en la referencia del cliente, no en el nombre', () => {
  assert.deepEqual(buildOrderSearchDomain('PO-20264321'), [
    '|', ['client_order_ref', 'ilike', '20264321'], ['origin', 'ilike', '20264321'],
  ]);
});

test('OT busca en descripciones y notas', () => {
  assert.deepEqual(buildOrderSearchDomain('OT 00427'), [
    '|', ['order_line.name', '=ilike', '%OT%427%'], ['note', '=ilike', '%OT%427%'],
  ]);
});

test('texto libre: un grupo OR por término, conservando acentos', () => {
  const domain = buildOrderSearchDomain('bosch núñez');
  assert.equal(domain.filter(x => x === '|').length, 10);
  assert.equal(domain.length, 22);
  assert.ok(domain.some(x => Array.isArray(x) && x[2] === 'núñez'));
});
