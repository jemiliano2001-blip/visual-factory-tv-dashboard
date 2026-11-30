import assert from 'node:assert/strict';
import test from 'node:test';
import type { OdooSaleOrder } from './odoo';
import { collectToolCribLines, type ToolCribLine } from './toolCrib';
import {
  buildAliasDocId,
  extractAliasCustomer,
  isIsoDrawingView,
  normalizeAliasKey,
  resolveLineDrawing,
  type DrawingView,
  type PartAlias,
} from './toolCribMatching';

function lineOf(name: string): ToolCribLine {
  const order = {
    id: 1, name: '2026/S01992', customer_reference: null, partner_name: 'SUPRAJIT MEXICO',
    main_product: name, date_order: new Date().toISOString(), commitment_date: null,
    invoice_status: 'to invoice', currency: 'MXN', qty_total: 5, qty_delivered: 0, state: 'sale',
    salesperson: null, lines_count: 1, lines: [{ name, qty: 5, delivered: 0 }], deliveries: [], note: null,
  } as OdooSaleOrder;
  return collectToolCribLines([order])[0];
}

function view(partNumber: string, extra: Partial<DrawingView> = {}): DrawingView {
  return {
    partId: `p-${partNumber}`, partNumber, customer: 'SUPRAJIT', description: '',
    drawingId: `d-${partNumber}`, revision: 'A', sourcePath: '', pdfUrl: 'https://x/y.pdf', ...extra,
  };
}

test('normalizeAliasKey quita acentos, símbolos y espacios sobrantes', () => {
  assert.equal(normalizeAliasKey('  áb-1/2  x '), 'AB-1/2 X');
});

test('número de parte exacto liga el plano', () => {
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), [view('ABC-123')], []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.via, 'exact');
    assert.equal(r.view.partNumber, 'ABC-123');
  }
});

test('identificadores distintos se vetan aunque compartan prefijo', () => {
  const r = resolveLineDrawing(lineOf('[90-1012-05] Eje'), [view('90-1012-06')], []);
  assert.equal(r.kind, 'none');
});

test('alias liga el plano indicado', () => {
  const alias: PartAlias = { id: 'a1', pattern: 'ZZ-9', partNumber: 'OTRO-777', drawingId: 'd1' };
  const r = resolveLineDrawing(lineOf('[ZZ-9] Eje especial'), [view('OTRO-777', { drawingId: 'd1' })], [alias]);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') assert.equal(r.via, 'alias');
});

test('alias a un plano que ya no está en la biblioteca da none, sin error', () => {
  const alias: PartAlias = { id: 'a1', pattern: 'ZZ-9', partNumber: 'OTRO-777', drawingId: 'borrado' };
  const r = resolveLineDrawing(lineOf('[ZZ-9] Eje especial'), [view('OTRO-777')], [alias]);
  assert.equal(r.kind, 'none');
});

test('parecido por descripción liga con puntaje >= 80', () => {
  const lib = [view('BUJE-BRONCE', { description: 'BUJE BRONCE SAE 660' })];
  const r = resolveLineDrawing(lineOf('Buje de bronce SAE 660'), lib, []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.via, 'fuzzy');
    assert.ok(r.score >= 80);
  }
  const otra = resolveLineDrawing(lineOf('Buje de bronce SAE 660'), [view('TORNILLO', { description: 'TORNILLO ACERO INOXIDABLE' })], []);
  assert.equal(otra.kind, 'none');
});

test('CAD gana sobre ISO cuando ambos pasan el umbral y adjunta isoView', () => {
  const lib = [view('ABC-123'), view('ABC-123.iso')];
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), lib, []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.view.partNumber, 'ABC-123');
    assert.equal(r.isoView?.partNumber, 'ABC-123.iso');
    assert.equal(r.isIsoOnly, false);
  }
});

test('si solo existe .iso, cae en fallback marcando isIsoOnly=true', () => {
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), [view('ABC-123.iso')], []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.view.partNumber, 'ABC-123.iso');
    assert.equal(r.isIsoOnly, true);
  }
});

test('alias legado que apunta a .iso se auto-promueve a CAD hermano cuando existe', () => {
  const alias: PartAlias = { id: 'a-iso', pattern: 'ABC-123', partNumber: 'ABC-123.iso', drawingId: 'd-iso' };
  const lib = [
    view('ABC-123.iso', { drawingId: 'd-iso' }),
    view('ABC-123', { drawingId: 'd-cad' }),
  ];
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), lib, [alias]);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.view.drawingId, 'd-cad');
    assert.equal(r.isoView?.drawingId, 'd-iso');
    assert.equal(r.upgradedFromIsoAlias, true);
    assert.equal(r.aliasId, 'a-iso');
  }
});

test('alias centinela con drawingId vacío fuerza sin plano y expone unlinkedAliasId', () => {
  const alias: PartAlias = { id: 'SUPRAJIT__ABC_123', pattern: 'ABC-123', partNumber: 'SIN_PLANO', drawingId: '', customer: 'SUPRAJIT' };
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), [view('ABC-123')], [alias]);
  assert.equal(r.kind, 'none');
  if (r.kind === 'none') assert.equal(r.unlinkedAliasId, 'SUPRAJIT__ABC_123');
});

test('isIsoDrawingView ignora carpetas padre con .iso y buildAliasDocId aísla por cliente', () => {
  assert.equal(isIsoDrawingView(view('ABC-123', { sourcePath: 'tool-crib/SUPRAJIT/iso9001/ABC-123.pdf' })), false);
  assert.equal(isIsoDrawingView(view('ABC-123', { sourcePath: 'tool-crib/SUPRAJIT/ABC-123.iso.pdf' })), true);
  const id = buildAliasDocId('ABC-123', 'KOHLER');
  assert.equal(id, 'KOHLER__ABC_123');
  assert.equal(extractAliasCustomer(id), 'KOHLER');
});

test('dos partes distintas con el mismo puntaje quedan ambiguas', () => {
  const a = view('AB-100', { partId: 'pa', drawingId: 'da' });
  const b = view('AB-100', { partId: 'pb', drawingId: 'db' });
  const r = resolveLineDrawing(lineOf('[AB-100] Eje'), [a, b], []);
  assert.equal(r.kind, 'ambiguous');
  if (r.kind === 'ambiguous') assert.deepEqual(r.candidates.map(c => c.partId).sort(), ['pa', 'pb']);
});

test('dos revisiones de la misma parte no son empate: gana la mayor', () => {
  const a = view('AB-100', { drawingId: 'd1', revision: 'A' });
  const b = view('AB-100', { drawingId: 'd2', revision: 'B' });
  const r = resolveLineDrawing(lineOf('[AB-100] Eje'), [a, b], []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') assert.equal(r.view.revision, 'B');
});

test('alias cuyo plano ya no está en la biblioteca da none aunque el ligado automático sí encontraría otro', () => {
  const alias: PartAlias = { id: 'a1', pattern: 'AB-100', partNumber: 'AB-100', drawingId: 'desactivado' };
  const r = resolveLineDrawing(lineOf('[AB-100] Eje'), [view('AB-100')], [alias]);
  assert.equal(r.kind, 'none');
});

test('un plano de otro cliente no se liga aunque el número de parte coincida', () => {
  const r = resolveLineDrawing(lineOf('[ABC-123] Buje'), [view('ABC-123', { customer: 'KOHLER' })], []);
  assert.equal(r.kind, 'none');
});

test('dos mitades de un mismo par resuelven a match con companions en vez de ambiguo', () => {
  const lib = [view('90-1012-05-GRANDE'), view('90-1012-05-CHICO')];
  const r = resolveLineDrawing(lineOf('[90-1012-05] Hex Swage Block'), lib, []);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.view.partNumber, '90-1012-05-CHICO');
    assert.equal(r.companions.length, 1);
    assert.equal(r.companions[0].view.partNumber, '90-1012-05-GRANDE');
  }
});

test('un par definido solo en toolcribSets resuelve a match con su compañero', () => {
  const lib = [view('PIEZA-X-100'), view('PIEZA-Y-200')];
  const sets = [{
    id: 's1',
    nombre: 'Par XY',
    tipo: 'par' as const,
    miembros: [
      { partNumber: 'PIEZA-X-100', rol: 'Primera', orden: 1, cantidadPorJuego: 1 },
      { partNumber: 'PIEZA-Y-200', rol: 'Segunda', orden: 2, cantidadPorJuego: 2 },
    ],
  }];
  const r = resolveLineDrawing(lineOf('[PIEZA-X-100] Juego XY'), lib, [], sets);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.companions.length, 1);
    assert.equal(r.companions[0].view.partNumber, 'PIEZA-Y-200');
    assert.equal(r.companions[0].cantidadPorJuego, 2);
  }
});

test('alias también incluye sus planos compañeros', () => {
  const alias: PartAlias = { id: 'a1', pattern: 'SWAGE', partNumber: '90-1012-05-CHICO', drawingId: 'd-chico' };
  const lib = [
    view('90-1012-05-CHICO', { drawingId: 'd-chico' }),
    view('90-1012-05-GRANDE', { drawingId: 'd-grande' }),
  ];
  const r = resolveLineDrawing(lineOf('SWAGE'), lib, [alias]);
  assert.equal(r.kind, 'match');
  if (r.kind === 'match') {
    assert.equal(r.via, 'alias');
    assert.equal(r.companions.length, 1);
    assert.equal(r.companions[0].view.partNumber, '90-1012-05-GRANDE');
  }
});
