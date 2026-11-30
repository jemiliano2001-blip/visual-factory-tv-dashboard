import assert from 'node:assert/strict';
import test from 'node:test';
import type { DrawingView } from './toolCribMatching';
import {
  baseQuantityFactor,
  companionsFromSet,
  findSavedSetForPart,
  MAX_SET_MEMBERS,
  normalizeSet,
  quantityForMember,
  type ToolCribSet,
} from './toolCribSets';

function view(partNumber: string, extra: Partial<DrawingView> = {}): DrawingView {
  return {
    partId: `p-${partNumber}`,
    partNumber,
    customer: 'SUPRAJIT',
    description: '',
    drawingId: `d-${partNumber}`,
    revision: 'A',
    sourcePath: '',
    pdfUrl: 'https://x/y.pdf',
    ...extra,
  };
}

test('normalizeSet acepta un par válido y normaliza partNumber', () => {
  const set = normalizeSet({
    id: 's1',
    nombre: 'Par 1012-05',
    tipo: 'par',
    miembros: [
      { partNumber: ' 90-1012-05-chico.iso ', rol: 'Mitad Chica', orden: 1, cantidadPorJuego: 1 },
      { partNumber: '90-1012-05-grande', rol: 'Mitad Grande', orden: 2, cantidadPorJuego: 2 },
    ],
  });
  assert.ok(set);
  assert.equal(set.miembros[0].partNumber, '90-1012-05-CHICO');
  assert.equal(set.miembros[1].cantidadPorJuego, 2);
});

test('normalizeSet rechaza juegos inválidos (menos de 2, >8, duplicados, tipo desconocido)', () => {
  assert.equal(normalizeSet(null), null);
  assert.equal(normalizeSet({ id: 's1', nombre: 'Uno', tipo: 'par', miembros: [{ partNumber: 'A', rol: '', orden: 1, cantidadPorJuego: 1 }] }), null);
  assert.equal(normalizeSet({
    id: 's1',
    nombre: 'Dup',
    tipo: 'par',
    miembros: [
      { partNumber: 'A-1', rol: '', orden: 1, cantidadPorJuego: 1 },
      { partNumber: 'a-1.iso', rol: '', orden: 2, cantidadPorJuego: 1 },
    ],
  }), null);
  assert.equal(normalizeSet({
    id: 's1',
    nombre: 'Mal tipo',
    tipo: 'otro',
    miembros: [
      { partNumber: 'A', rol: '', orden: 1, cantidadPorJuego: 1 },
      { partNumber: 'B', rol: '', orden: 2, cantidadPorJuego: 1 },
    ],
  }), null);
  const tooMany = Array.from({ length: MAX_SET_MEMBERS + 1 }, (_, i) => ({
    partNumber: `P-${i}`,
    rol: '',
    orden: i + 1,
    cantidadPorJuego: 1,
  }));
  assert.equal(normalizeSet({ id: 's1', nombre: 'Muchos', tipo: 'par', miembros: tooMany }), null);
});

test('normalizeSet acota cantidadPorJuego inválida a 1', () => {
  const set = normalizeSet({
    id: 's1',
    nombre: 'Par',
    tipo: 'par',
    miembros: [
      { partNumber: 'P-1', rol: 'Base', orden: 1, cantidadPorJuego: 0 },
      { partNumber: 'P-2', rol: 'Comp', orden: 2, cantidadPorJuego: 150 },
    ],
  });
  assert.ok(set);
  assert.equal(set.miembros[0].cantidadPorJuego, 1);
  assert.equal(set.miembros[1].cantidadPorJuego, 1);
});

test('companionsFromSet respeta cliente, omite ISOs y ordena por orden', () => {
  const sets: ToolCribSet[] = [{
    id: 's1',
    nombre: 'Par X',
    tipo: 'par',
    miembros: [
      { partNumber: 'X-1', rol: 'Chico', orden: 1, cantidadPorJuego: 1 },
      { partNumber: 'X-2', rol: 'Grande', orden: 2, cantidadPorJuego: 2 },
    ],
  }];
  const lib = [
    view('X-1'),
    view('X-2.iso'),
    view('X-2'),
    view('X-2', { customer: 'KOHLER', drawingId: 'd-kohler' }),
  ];
  const companions = companionsFromSet(lib[0], lib, sets);
  assert.ok(companions);
  assert.equal(companions.length, 1);
  assert.equal(companions[0].view.partNumber, 'X-2');
  assert.equal(companions[0].view.customer, 'SUPRAJIT');
  assert.equal(companions[0].label, 'Grande');
  assert.equal(companions[0].cantidadPorJuego, 2);
});

test('findSavedSetForPart, baseQuantityFactor y quantityForMember', () => {
  const sets: ToolCribSet[] = [{
    id: 's1',
    nombre: 'Par',
    tipo: 'par',
    miembros: [
      { partNumber: 'P-A', rol: 'A', orden: 1, cantidadPorJuego: 3 },
      { partNumber: 'P-B', rol: 'B', orden: 2, cantidadPorJuego: 1 },
    ],
  }];
  assert.equal(findSavedSetForPart('p-a.iso', sets)?.id, 's1');
  assert.equal(baseQuantityFactor('P-A', sets), 3);
  assert.equal(baseQuantityFactor('OTRA', sets), 1);
  assert.equal(quantityForMember(5, 3), 15);
});
