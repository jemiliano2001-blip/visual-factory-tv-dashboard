import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import {
  buildPrintPdf,
  cleanFilename,
  isValidPlanoOtMask,
  MAX_OT_MASKS,
  normalizePlanoOtMasks,
  sanitizeSavedMasks,
  sanitizeWinAnsi,
  stampDetailLine,
  stampPlanoOt,
  wrapStampText,
  type PlanoOtStamp,
} from './planoOt';

async function blankPdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([600, 400]);
  return doc.save();
}

const stamp: PlanoOtStamp = { soNumber: '2026/S01992', cantidad: '5', fecha: '21/11/2026', poNumber: '20264321' };

test('sanitizeWinAnsi conserva acentos y ñ y reemplaza lo que WinAnsi no tiene', () => {
  const out = sanitizeWinAnsi('Ñandú “x” — ✓ 漢');
  assert.ok(out.includes('Ñandú'));
  assert.ok(!/[^\x00-\xFF]/.test(out));
  assert.ok(out.includes('"x"'));
});

test('wrapStampText parte un texto largo sin exceder el ancho', () => {
  const measure = (t: string) => t.length * 10;
  const lines = wrapStampText('ABCDEFGHIJKLMNOP', measure, 50);
  assert.ok(lines.length > 1);
  assert.ok(lines.every(l => measure(l) <= 50));
  assert.equal(lines.join(''), 'ABCDEFGHIJKLMNOP');
});

test('stampDetailLine omite el PO cuando viene vacío', () => {
  assert.equal(stampDetailLine({ fecha: '21/11/2026', poNumber: '' }), 'FECHA: 21/11/2026');
  assert.equal(stampDetailLine({ fecha: '21/11/2026', poNumber: '123' }), 'FECHA: 21/11/2026     PO: 123');
});

test('cleanFilename limpia caracteres inválidos', () => {
  assert.equal(cleanFilename('2026/S01992'), '2026-S01992');
  assert.equal(cleanFilename('', 'orden'), 'orden');
});

test('buildPrintPdf repite cada plano por copia: 2 planos x 2 copias = 4 páginas', async () => {
  const bytes = await buildPrintPdf([
    { pdfBytes: await blankPdf(), stamp, copies: 2 },
    { pdfBytes: await blankPdf(), stamp, copies: 2 },
  ]);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 4);
});

test('buildPrintPdf con ficha de pizarrón la agrega una vez por plano, antes de las copias', async () => {
  const bytes = await buildPrintPdf([{ pdfBytes: await blankPdf(), stamp: { ...stamp, mode: 'both' }, copies: 2 }]);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
});

test('buildPrintPdf sin planos lanza error', async () => {
  await assert.rejects(() => buildPrintPdf([]), /No hay planos/);
});

test('buildPrintPdf rechaza copias inválidas', async () => {
  const pdfBytes = await blankPdf();
  await assert.rejects(() => buildPrintPdf([{ pdfBytes, stamp, copies: 0 }]), /copias/i);
});

test('sanitizeWinAnsi no deja caracteres de control (salto de línea, tab, 0x85)', () => {
  assert.ok(!/[\x00-\x1F\x7F-\x9F]/.test(sanitizeWinAnsi('A\nB\tC\u0085D')));
});

test('buildPrintPdf con ficha no falla si la descripción trae saltos de línea', async () => {
  const pdfBytes = await blankPdf();
  const bytes = await buildPrintPdf([{ pdfBytes, stamp: { ...stamp, mode: 'both', piezaDescripcion: '[ABC-123] BUJE\nACERO 4140\tX', partNumber: 'A\nB', customer: 'SUP\nRAJIT' }, copies: 1 }]);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2);
});

test('isValidPlanoOtMask valida coordenadas normalizadas y rechaza fuera de rango', () => {
  assert.equal(isValidPlanoOtMask({ x: 0.1, y: 0.2, width: 0.3, height: 0.2 }), true);
  assert.equal(isValidPlanoOtMask({ x: -0.1, y: 0.2, width: 0.3, height: 0.2 }), false);
  assert.equal(isValidPlanoOtMask({ x: 0.8, y: 0.2, width: 0.3, height: 0.2 }), false);
  assert.equal(isValidPlanoOtMask({ x: 0.1, y: 0.2, width: 0, height: 0.2 }), false);
});

test('stampPlanoOt soporta quantityMask y notas, y rechaza máscara inválida', async () => {
  const pdfBytes = await blankPdf();
  const ok = await stampPlanoOt(pdfBytes, {
    ...stamp,
    notas: 'Cuidado con acabado',
    quantityMask: { x: 0.4, y: 0.8, width: 0.1, height: 0.05 },
  });
  assert.equal((await PDFDocument.load(ok)).getPageCount(), 1);
  await assert.rejects(
    () => stampPlanoOt(pdfBytes, { ...stamp, quantityMask: { x: 0.9, y: 0.9, width: 0.3, height: 0.2 } }),
    /Recuadro de cantidad inválido/,
  );
});

test('buildPrintPdf con par de planos (ficha + 2 copias de cada plano = 5 páginas)', async () => {
  const pdfBytes = await blankPdf();
  const bytes = await buildPrintPdf([
    { pdfBytes, stamp: { ...stamp, mode: 'both' }, copies: 2 },
    { pdfBytes, stamp: { ...stamp, mode: 'blueprint' }, copies: 2 },
  ]);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 5);
});

test('stampPlanoOt soporta múltiples máscaras, respeta MAX_OT_MASKS y sanitizeSavedMasks', async () => {
  const pdfBytes = await blankPdf();
  const m1 = { x: 0.1, y: 0.1, width: 0.1, height: 0.05 };
  const m2 = { x: 0.5, y: 0.5, width: 0.2, height: 0.1 };
  const ok = await stampPlanoOt(pdfBytes, { ...stamp, masks: [m1, m2] });
  assert.equal((await PDFDocument.load(ok)).getPageCount(), 1);

  assert.deepEqual(normalizePlanoOtMasks({ masks: [m1], quantityMask: m2 }), [m1]);
  assert.deepEqual(normalizePlanoOtMasks({ quantityMask: m2 }), [m2]);

  const tooMany = Array.from({ length: MAX_OT_MASKS + 1 }, () => m1);
  await assert.rejects(() => stampPlanoOt(pdfBytes, { ...stamp, masks: tooMany }), /Máximo/);

  const sanitized = sanitizeSavedMasks([m1, { x: -1, y: 0, width: 0.1, height: 0.1 }, 'bad', ...tooMany]);
  assert.equal(sanitized.length, MAX_OT_MASKS);
});

test('stampPlanoOt incrusta isoPdfBytes en ficha (normal y rotado 90°) y degrada si falla', async () => {
  const { degrees } = await import('pdf-lib');
  const cadBytes = await blankPdf();
  const isoDoc = await PDFDocument.create();
  const isoPage = isoDoc.addPage([400, 300]);
  isoPage.drawText('ISO VIEW');
  isoPage.setRotation(degrees(90));
  const isoBytes = await isoDoc.save();

  const withIso = await stampPlanoOt(cadBytes, { ...stamp, mode: 'board_ticket', isoPdfBytes: isoBytes });
  assert.equal((await PDFDocument.load(withIso)).getPageCount(), 1);

  const corruptIso = await stampPlanoOt(cadBytes, {
    ...stamp,
    mode: 'both',
    isoPdfBytes: new Uint8Array([1, 2, 3, 4]),
  });
  assert.equal((await PDFDocument.load(corruptIso)).getPageCount(), 2);
});
