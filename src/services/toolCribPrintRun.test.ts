import assert from 'node:assert/strict';
import test from 'node:test';
import type { OdooSaleOrder } from './odoo';
import { collectToolCribLines } from './toolCrib';
import type { DrawingView } from './toolCribMatching';
import {
  buildSeparatePairJobs,
  buildUnifiedPairItems,
  runPrint,
  validatePrintInput,
  type PairPrintPiece,
  type PrintDeps,
  type PrintJob,
} from './toolCribPrintRun';

test('validatePrintInput acepta enteros válidos', () => {
  assert.deepEqual(validatePrintInput({ cantidad: '5', copies: 2 }), { ok: true, cantidad: 5 });
});

test('validatePrintInput rechaza cantidad vacía, 0, negativa o decimal', () => {
  for (const cantidad of ['', '0', '-3', '2.5', 'abc']) {
    assert.equal(validatePrintInput({ cantidad, copies: 2 }).ok, false, cantidad);
  }
});

test('validatePrintInput rechaza copias fuera de 1 a 5', () => {
  for (const copies of [0, 6, 1.5]) assert.equal(validatePrintInput({ cantidad: '3', copies }).ok, false, String(copies));
});

const order = {
  id: 1, name: '2026/S01992', customer_reference: '20264321', partner_name: 'SUPRAJIT', main_product: '[AB-100] Eje',
  date_order: new Date().toISOString(), commitment_date: null, invoice_status: 'to invoice', currency: 'MXN',
  qty_total: 5, qty_delivered: 0, state: 'sale', salesperson: null, lines_count: 1,
  lines: [{ name: '[AB-100] Eje', qty: 5, delivered: 0 }], deliveries: [], note: null,
} as OdooSaleOrder;
const line = collectToolCribLines([order])[0];
const view: DrawingView = {
  partId: 'p1', partNumber: 'AB-100', customer: 'SUPRAJIT', description: '', drawingId: 'd1', revision: 'A', sourcePath: '', pdfUrl: 'https://x/a.pdf',
};
const job: PrintJob = {
  copies: 2,
  items: [{ view, line, stamp: { soNumber: order.name, cantidad: '5', fecha: '21/11/2026' } }],
};

function deps(over: Partial<PrintDeps> = {}) {
  const calls: string[] = [];
  const d: PrintDeps = {
    fetchPdf: async () => { calls.push('fetch'); return new Uint8Array([1]); },
    build: async () => { calls.push('build'); return new Uint8Array([2]); },
    open: () => { calls.push('open'); },
    log: async x => { calls.push(`log:${x.orderRef}:${x.copies}:${x.partId}`); },
    ...over,
  };
  return { d, calls };
}

test('runPrint: descarga, genera, abre y al final registra una vez por partida', async () => {
  const { d, calls } = deps();
  await runPrint(d, job);
  assert.deepEqual(calls, ['fetch', 'build', 'open', 'log:2026/S01992:2:p1']);
});

test('runPrint: si falla la descarga no abre ni registra', async () => {
  const { d, calls } = deps({ fetchPdf: async () => { throw new Error('red'); } });
  await assert.rejects(() => runPrint(d, job), /red/);
  assert.deepEqual(calls, []);
});

test('runPrint: si falla la generación no abre ni registra', async () => {
  const { d, calls } = deps({ build: async () => { throw new Error('pdf'); } });
  await assert.rejects(() => runPrint(d, job), /pdf/);
  assert.deepEqual(calls, ['fetch']);
});

test('runPrint: si falla el registro, el PDF ya se abrió y el error nombra la SO', async () => {
  const rootCause = new Error('permiso');
  const { d, calls } = deps({ log: async () => { throw rootCause; } });
  await assert.rejects(
    () => runPrint(d, job),
    (err: unknown) =>
      err instanceof Error &&
      /2026\/S01992/.test(err.message) &&
      err.cause === rootCause,
  );
  assert.deepEqual(calls, ['fetch', 'build', 'open']);
});

test('buildUnifiedPairItems y buildSeparatePairJobs calculan cantidades, múltiples máscaras e isoPdfBytes por pieza', () => {
  const view2: DrawingView = {
    partId: 'p2', partNumber: 'AB-100-GRANDE', customer: 'SUPRAJIT', description: 'Mitad grande',
    drawingId: 'd2', revision: 'A', sourcePath: '', pdfUrl: 'https://x/b.pdf',
  };
  const iso1: DrawingView = {
    partId: 'p1-iso', partNumber: 'AB-100.iso', customer: 'SUPRAJIT', description: '',
    drawingId: 'd1-iso', revision: 'A', sourcePath: '', pdfUrl: 'https://x/a.iso.pdf',
  };
  const iso2: DrawingView = {
    partId: 'p2-iso', partNumber: 'AB-100-GRANDE.iso', customer: 'SUPRAJIT', description: '',
    drawingId: 'd2-iso', revision: 'A', sourcePath: '', pdfUrl: 'https://x/b.iso.pdf',
  };
  const pieces: PairPrintPiece[] = [
    { view, isoView: iso1, line, cantidadPorJuego: 1, matchVia: 'exact' },
    { view: view2, isoView: iso2, line, companionLabel: 'Mitad Grande', cantidadPorJuego: 2, matchVia: 'exact' },
  ];
  const mask1 = { x: 0.1, y: 0.1, width: 0.1, height: 0.05 };
  const mask2 = { x: 0.3, y: 0.2, width: 0.1, height: 0.05 };
  const isoBytes1 = new Uint8Array([9, 8]);
  const isoBytes2 = new Uint8Array([7, 6]);
  const baseStamp = { soNumber: order.name, cantidad: '3', fecha: '21/11/2026', mode: 'both' as const };

  const unified = buildUnifiedPairItems(
    pieces,
    baseStamp,
    3,
    { d1: [mask1, mask2] },
    { 'd1-iso': isoBytes1, 'd2-iso': isoBytes2 },
  );
  assert.equal(unified.length, 2);
  assert.equal(unified[0].stamp.mode, 'both');
  assert.equal(unified[0].stamp.cantidad, '3');
  assert.deepEqual(unified[0].stamp.masks, [mask1, mask2]);
  assert.equal(unified[0].stamp.isoPdfBytes, isoBytes1);
  assert.equal(unified[1].stamp.mode, 'blueprint');
  assert.equal(unified[1].stamp.cantidad, '6');
  assert.deepEqual(unified[1].stamp.masks, []);
  assert.equal(unified[1].stamp.isoPdfBytes, null);

  const separate = buildSeparatePairJobs(
    pieces,
    baseStamp,
    3,
    { d1: [mask1] },
    { 'd1-iso': isoBytes1, 'd2-iso': isoBytes2 },
  );
  assert.equal(separate.length, 2);
  assert.equal(separate[0].item.stamp.isoPdfBytes, isoBytes1);
  assert.equal(separate[1].item.stamp.isoPdfBytes, isoBytes2);
  assert.equal(separate[1].item.stamp.cantidad, '6');
});

test('runPrint con 2 piezas en par registra un log por cada partId y tolera fallo al descargar .iso', async () => {
  const view2: DrawingView = {
    partId: 'p2', partNumber: 'AB-100-GRANDE', customer: 'SUPRAJIT', description: '',
    drawingId: 'd2', revision: 'A', sourcePath: '', pdfUrl: 'https://x/b.pdf',
  };
  const iso1: DrawingView = {
    partId: 'p1-iso', partNumber: 'AB-100.iso', customer: 'SUPRAJIT', description: '',
    drawingId: 'd1-iso', revision: 'A', sourcePath: '', pdfUrl: 'https://x/a.iso.pdf',
  };
  const logged: unknown[] = [];
  const { d, calls } = deps({
    fetchPdf: async (url) => {
      if (url.includes('.iso')) throw new Error('iso caído');
      calls.push('fetch');
      return new Uint8Array([1]);
    },
    log: async (x) => {
      calls.push(`log:${x.orderRef}:${x.copies}:${x.partId}`);
      logged.push(x);
    },
  });
  await runPrint(d, {
    copies: 2,
    items: [
      {
        view,
        isoView: iso1,
        line,
        matchVia: 'alias',
        stamp: { soNumber: order.name, cantidad: '3', fecha: '21/11/2026', mode: 'both', masks: [{ x: 0.1, y: 0.1, width: 0.1, height: 0.05 }] },
      },
      { view: view2, line, stamp: { soNumber: order.name, cantidad: '6', fecha: '21/11/2026' } },
    ],
  });
  assert.deepEqual(calls, [
    'fetch',
    'fetch',
    'build',
    'open',
    'log:2026/S01992:2:p1',
    'log:2026/S01992:2:p2',
  ]);
  assert.deepEqual(logged[0], {
    drawingId: 'd1',
    partId: 'p1',
    copies: 2,
    orderRef: '2026/S01992',
    drawingRevision: 'A',
    matchVia: 'alias',
    mode: 'both',
    isoEmbedded: false,
    masksCount: 1,
  });
});
