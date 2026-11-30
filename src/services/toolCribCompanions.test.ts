import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractBasePartRoot,
  findCompanionDrawings,
  formatCompanionsSummary,
} from './toolCribCompanions';
import type { DrawingView } from './toolCribMatching';
import type { ToolCribSet } from './toolCribSets';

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

test('extractBasePartRoot quita sufijos de hojas, mitades y variantes', () => {
  assert.equal(extractBasePartRoot('90-1012-06-2'), '90-1012-06');
  assert.equal(extractBasePartRoot('90-1012-05-CHICO'), '90-1012-05');
  assert.equal(extractBasePartRoot('4150-06-CORTO'), '4150-06');
  assert.equal(extractBasePartRoot('143272 COMPLEMENTO'), '143272');
});

test('detecta las 4 reglas conocidas de SMV Vision (90-1012-06, 90-1012-05, 90-4150-06, 143272)', () => {
  const lib = [
    view('90-1012-06'),
    view('90-1012-06-2'),
    view('90-1012-05-CHICO'),
    view('90-1012-05-GRANDE'),
    view('90-4150-06-A'),
    view('90-4150-06-B'),
    view('143272'),
    view('143272-COMPLEMENTO'),
  ];

  const c1 = findCompanionDrawings(lib[0], lib);
  assert.equal(c1.length, 1);
  assert.equal(c1[0].view.partNumber, '90-1012-06-2');
  assert.equal(c1[0].type, 'sheet');

  const c2 = findCompanionDrawings(lib[2], lib);
  assert.equal(c2.length, 1);
  assert.equal(c2[0].view.partNumber, '90-1012-05-GRANDE');
  assert.equal(c2[0].type, 'pair');

  const c3 = findCompanionDrawings(lib[4], lib);
  assert.equal(c3.length, 1);
  assert.equal(c3[0].view.partNumber, '90-4150-06-B');
  assert.equal(c3[0].type, 'pair');

  const c4 = findCompanionDrawings(lib[6], lib);
  assert.equal(c4.length, 1);
  assert.equal(c4[0].view.partNumber, '143272-COMPLEMENTO');
  assert.equal(c4[0].type, 'complement');
});

test('detecta pares genéricos, omite ISOs y aísla por cliente', () => {
  const base = view('WCD-9900-CHICO');
  const lib = [
    base,
    view('WCD-9900-GRANDE.iso'),
    view('WCD-9900-GRANDE'),
    view('WCD-9900-GRANDE', { customer: 'FISHER', drawingId: 'd-fisher' }),
  ];
  const companions = findCompanionDrawings(base, lib);
  assert.equal(companions.length, 1);
  assert.equal(companions[0].view.partNumber, 'WCD-9900-GRANDE');
  assert.equal(companions[0].view.customer, 'SUPRAJIT');
  assert.equal(companions[0].type, 'pair');
});

test('juego guardado en toolcribSets tiene prioridad sobre reglas fijas', () => {
  const base = view('90-1012-05-CHICO');
  const custom = view('ESPECIAL-99');
  const lib = [base, view('90-1012-05-GRANDE'), custom];
  const sets: ToolCribSet[] = [{
    id: 'custom-1',
    nombre: 'Juego especial',
    tipo: 'par',
    miembros: [
      { partNumber: '90-1012-05-CHICO', rol: 'Chico', orden: 1, cantidadPorJuego: 1 },
      { partNumber: 'ESPECIAL-99', rol: 'Compañero custom', orden: 2, cantidadPorJuego: 2 },
    ],
  }];
  const companions = findCompanionDrawings(base, lib, sets);
  assert.equal(companions.length, 1);
  assert.equal(companions[0].view.partNumber, 'ESPECIAL-99');
  assert.equal(companions[0].cantidadPorJuego, 2);
});

test('formatCompanionsSummary formatea la lista legible de planos', () => {
  const base = view('90-1012-06');
  const comp = view('90-1012-06-2');
  const companions = findCompanionDrawings(base, [base, comp]);
  assert.equal(
    formatCompanionsSummary('90-1012-06', companions),
    '2 planos: 90-1012-06 + 90-1012-06-2 (Hoja 2 (Componente secundario))',
  );
});
