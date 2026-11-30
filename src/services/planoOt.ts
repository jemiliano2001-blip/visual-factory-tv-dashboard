/**
 * Estampado de planos para OT: franja con SO, cantidad, fecha y PO sobre el plano
 * (sin modificar la fuente), múltiples recuadros blancos de borrado y ficha de pizarrón
 * con vista isométrica vectorial opcional. Cada plano puede repetirse N copias en un solo PDF.
 *
 * pdf-lib pesa ~500 KB: se importa dinámicamente para no ir en el bundle inicial.
 */
import type { PDFDocument, PDFEmbeddedPage, PDFFont, PDFPage, degrees as DegreesFn, rgb as RgbFn } from 'pdf-lib';

export type PlanoOtPrintMode = 'blueprint' | 'board_ticket' | 'both';

export const MAX_OT_MASKS = 20;

/** Fracciones de la primera página visible, con origen arriba-izquierda. */
export interface PlanoOtMask {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function isValidPlanoOtMask(mask: PlanoOtMask): boolean {
  return !!mask
    && [mask.x, mask.y, mask.width, mask.height].every(Number.isFinite)
    && mask.x >= 0
    && mask.y >= 0
    && mask.width > 0
    && mask.height > 0
    && mask.x + mask.width <= 1.000001
    && mask.y + mask.height <= 1.000001;
}

export interface PlanoOtStamp {
  soNumber: string;
  cantidad: string;
  fecha: string;
  /** PO del cliente; se omite del sello si viene vacía. */
  poNumber?: string;
  notas?: string;
  /** Compatibilidad con una sola máscara; preferir `masks`. */
  quantityMask?: PlanoOtMask | null;
  /** Lista de recuadros blancos a aplicar sobre la página 1 del plano. */
  masks?: readonly PlanoOtMask[];
  /** Bytes del PDF isométrico hermano para incrustar en la ficha de pizarrón. */
  isoPdfBytes?: Uint8Array | null;
  partNumber?: string;
  customer?: string;
  piezaDescripcion?: string;
  /** 'blueprint' (defecto), 'board_ticket' o 'both' (ficha + plano). */
  mode?: PlanoOtPrintMode;
}

/** Normaliza `masks` y el campo legado `quantityMask` en un arreglo único. */
export function normalizePlanoOtMasks(stamp: Pick<PlanoOtStamp, 'masks' | 'quantityMask'>): PlanoOtMask[] {
  if (stamp.masks !== undefined) return [...stamp.masks];
  return stamp.quantityMask ? [stamp.quantityMask] : [];
}

/** Filtra de forma defensiva un arreglo leído de Firestore para no romper impresiones con datos corruptos. */
export function sanitizeSavedMasks(raw: unknown): PlanoOtMask[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanoOtMask[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as PlanoOtMask;
    if (isValidPlanoOtMask(candidate)) {
      out.push({ x: candidate.x, y: candidate.y, width: candidate.width, height: candidate.height });
    }
    if (out.length >= MAX_OT_MASKS) break;
  }
  return out;
}

/** Envuelve incluso identificadores sin espacios; nunca reduce la letra. */
export function wrapStampText(text: string, measure: (text: string) => number, width: number): string[] {
  if (!Number.isFinite(width) || width <= 0) throw new Error('Ancho de encabezado inválido.');
  const lines: string[] = [];
  let line = '';
  for (const char of text) {
    if (line && measure(line + char) > width) {
      lines.push(line.trimEnd());
      line = '';
    }
    line += char;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

/** Sanitiza nombres de archivo para descargas seguras en cualquier sistema operativo. */
export function cleanFilename(name?: string | null, fallback = 'orden'): string {
  const cleaned = (name ?? '')
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '-')
    .trim();
  return cleaned || fallback;
}

/** Texto seguro para las fuentes estándar de PDF (Helvetica / WinAnsi). */
export function sanitizeWinAnsi(text?: string | null): string {
  if (!text) return '';
  return text
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/[•‣◦⁃∙]/g, '*')
    .replace(/[✓✔]/g, '[OK]')
    .replace(/[✂✄]/g, '-')
    .replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ')
    .replace(/[^\x00-\xFF]/gu, '?');
}

function oneLine(value?: string | null): string {
  return sanitizeWinAnsi((value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim());
}

/** Renglón secundario del sello: fecha y, si la hay, la PO del cliente. */
export function stampDetailLine(stamp: Pick<PlanoOtStamp, 'fecha' | 'poNumber'>): string {
  const po = oneLine(stamp.poNumber ?? '');
  const fecha = `FECHA: ${oneLine(stamp.fecha) || '-'}`;
  return po ? `${fecha}     PO: ${po}` : fecha;
}

type Rgb = ReturnType<typeof RgbFn>;

interface NormalizedEmbeddedPage {
  embedded: PDFEmbeddedPage | null;
  width: number;
  height: number;
  rotation: number;
}

async function loadNormalizedFirstPage(
  pdfDoc: PDFDocument,
  source: PDFDocument,
  minSide = 100,
): Promise<NormalizedEmbeddedPage> {
  if (source.getPageCount() === 0) throw new Error('El PDF no tiene páginas.');
  const original = source.getPage(0);
  const crop = original.getCropBox();
  const rotation = ((original.getRotation().angle % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  const width = sideways ? crop.height : crop.width;
  const height = sideways ? crop.width : crop.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < minSide || height < minSide) {
    throw new Error('El tamaño del plano no permite preparar una OT legible.');
  }
  const embedded = original.node.Contents()
    ? await pdfDoc.embedPage(original, {
        left: crop.x, bottom: crop.y, right: crop.x + crop.width, top: crop.y + crop.height,
      })
    : null;
  return { embedded, width, height, rotation };
}

function drawNormalizedEmbeddedPage(
  page: PDFPage,
  asset: NormalizedEmbeddedPage,
  targetX: number,
  targetY: number,
  scale: number,
  degrees: typeof DegreesFn,
): void {
  if (!asset.embedded) return;
  const drawnW = asset.width * scale;
  const drawnH = asset.height * scale;
  page.drawPage(asset.embedded, {
    x: targetX + (asset.rotation === 180 || asset.rotation === 270 ? drawnW : 0),
    y: targetY + (asset.rotation === 90 || asset.rotation === 180 ? drawnH : 0),
    xScale: scale,
    yScale: scale,
    rotate: degrees(-asset.rotation),
  });
}

/** Página de ficha: dos tarjetas (pizarrón y viajera) con los mismos datos y vista isométrica opcional. */
function addFichaPage(
  pdfDoc: PDFDocument,
  stamp: PlanoOtStamp,
  w: number,
  h: number,
  bold: PDFFont,
  regular: PDFFont,
  rgb: typeof RgbFn,
  degrees: typeof DegreesFn,
  isoAsset: NormalizedEmbeddedPage | null,
): void {
  const page = pdfDoc.addPage([w, h]);
  const black: Rgb = rgb(0, 0, 0);
  const white: Rgb = rgb(1, 1, 1);
  const so = oneLine(stamp.soNumber) || '-';

  const card = (x: number, y: number, cw: number, ch: number, isBoard: boolean) => {
    page.drawRectangle({ x, y, width: cw, height: ch, color: white, borderColor: black, borderWidth: 1.5 });
    const bannerH = 26;
    const bannerY = y + ch - bannerH;
    page.drawRectangle({ x, y: bannerY, width: cw, height: bannerH, color: black });
    page.drawText('SMV', { x: x + 10, y: bannerY + 8, size: 11, font: bold, color: white });
    const badge = isBoard ? 'PIZARRON' : 'VIAJERA';
    page.drawText(badge, { x: x + cw - bold.widthOfTextAtSize(badge, 9) - 10, y: bannerY + 8, size: 9, font: bold, color: white });

    const metricsH = 40;
    const metricsY = bannerY - metricsH;
    page.drawRectangle({ x, y: metricsY, width: cw, height: metricsH, color: white, borderColor: black, borderWidth: 0.8 });
    page.drawText('ORDEN (SO)', { x: x + 8, y: metricsY + metricsH - 12, size: 7, font: bold, color: black });
    page.drawText(so, { x: x + 8, y: metricsY + 8, size: 13, font: bold, color: black });
    const cantX = x + cw * 0.42;
    page.drawLine({ start: { x: cantX, y: metricsY }, end: { x: cantX, y: metricsY + metricsH }, color: black, thickness: 0.8 });
    page.drawText('CANTIDAD', { x: cantX + 8, y: metricsY + metricsH - 12, size: 7, font: bold, color: black });
    page.drawText(`${oneLine(stamp.cantidad) || '1'} PZS`, { x: cantX + 8, y: metricsY + 8, size: 14, font: bold, color: black });
    const poX = x + cw * 0.7;
    page.drawLine({ start: { x: poX, y: metricsY }, end: { x: poX, y: metricsY + metricsH }, color: black, thickness: 0.8 });
    page.drawText(`PO: ${oneLine(stamp.poNumber) || 'S/N'}`, { x: poX + 6, y: metricsY + metricsH - 14, size: 8, font: bold, color: black });
    page.drawText(`F: ${oneLine(stamp.fecha) || '-'}`, { x: poX + 6, y: metricsY + 8, size: 7, font: regular, color: black });

    const footerH = 16;
    const infoH = 48;
    const photoX = x + 8;
    const photoW = cw - 16;
    const photoY = y + footerH + 4;
    const photoH = Math.max(40, metricsY - infoH - photoY);
    const infoY = photoY + photoH;
    page.drawText('PIEZA', { x: x + 8, y: infoY + infoH - 11, size: 7, font: bold, color: black });
    page.drawText(oneLine(stamp.partNumber || stamp.soNumber) || '-', { x: x + 40, y: infoY + infoH - 12, size: 10, font: bold, color: black });
    page.drawText(`CLIENTE: ${oneLine(stamp.customer) || 'SUPRAJIT'}`, { x: x + 8, y: infoY + infoH - 24, size: 7, font: regular, color: black });
    const detail = oneLine(stamp.piezaDescripcion || stamp.notas);
    const row = detail ? (wrapStampText(detail, t => regular.widthOfTextAtSize(t, 7), cw - 20)[0] ?? '') : '';
    if (row) page.drawText(row, { x: x + 8, y: infoY + 6, size: 7, font: regular, color: black });

    page.drawRectangle({ x: photoX, y: photoY, width: photoW, height: photoH, color: white, borderColor: black, borderWidth: 1 });
    if (isoAsset && isoAsset.embedded) {
      const pad = 4;
      const innerW = Math.max(10, photoW - pad * 2);
      const innerH = Math.max(10, photoH - pad * 2);
      const isoScale = Math.min(innerW / isoAsset.width, innerH / isoAsset.height);
      const drawnW = isoAsset.width * isoScale;
      const drawnH = isoAsset.height * isoScale;
      const targetX = photoX + (photoW - drawnW) / 2;
      const targetY = photoY + (photoH - drawnH) / 2;
      drawNormalizedEmbeddedPage(page, isoAsset, targetX, targetY, isoScale, degrees);
    } else {
      page.drawText('Sin isometrica', { x: x + 16, y: photoY + 6, size: 8, font: bold, color: black });
    }
    page.drawText(`SMV // FOLIO: ${so}`, { x: x + 8, y: y + 5, size: 6, font: regular, color: black });
    page.drawText('FIRMA DE RECIBIDO: _____________________', { x: x + cw - 168, y: y + 5, size: 6, font: regular, color: black });
  };

  const dash = { thickness: 1, dashArray: [5, 4], color: rgb(0.35, 0.35, 0.35) };
  if (w >= h) {
    const cw = w / 2 - 18;
    card(12, 12, cw, h - 24, true);
    card(w / 2 + 6, 12, cw, h - 24, false);
    page.drawLine({ start: { x: w / 2, y: 8 }, end: { x: w / 2, y: h - 8 }, ...dash });
  } else {
    const ch = h / 2 - 18;
    card(12, h / 2 + 6, w - 24, ch, true);
    card(12, 12, w - 24, ch, false);
    page.drawLine({ start: { x: 8, y: h / 2 }, end: { x: w - 8, y: h / 2 }, ...dash });
  }
}

/** Devuelve los bytes del plano con la franja de OT (y la ficha si el modo la pide). */
export async function stampPlanoOt(pdfBytes: Uint8Array, stamp: PlanoOtStamp): Promise<Uint8Array> {
  const masks = normalizePlanoOtMasks(stamp);
  if (masks.length > MAX_OT_MASKS) {
    throw new Error(`Máximo ${MAX_OT_MASKS} recuadros de borrado por plano.`);
  }
  if (masks.some(m => !isValidPlanoOtMask(m))) {
    throw new Error('Recuadro de cantidad inválido.');
  }

  const { PDFDocument, StandardFonts, rgb, degrees } = await import('pdf-lib');
  const source = await PDFDocument.load(pdfBytes);
  const pdfDoc = await PDFDocument.create();
  const baseAsset = await loadNormalizedFirstPage(pdfDoc, source, 100);
  const { width, height } = baseAsset;
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const mode: PlanoOtPrintMode = stamp.mode ?? 'blueprint';
  if (mode === 'board_ticket' || mode === 'both') {
    let isoAsset: NormalizedEmbeddedPage | null = null;
    if (stamp.isoPdfBytes && stamp.isoPdfBytes.length > 0) {
      try {
        const isoSource = await PDFDocument.load(stamp.isoPdfBytes);
        const loaded = await loadNormalizedFirstPage(pdfDoc, isoSource, 10);
        if (loaded.embedded) isoAsset = loaded;
      } catch {
        // Degradación segura: si el PDF isométrico falla o viene corrupto, se imprime "Sin isometrica".
        isoAsset = null;
      }
    }
    addFichaPage(pdfDoc, stamp, width, height, bold, regular, rgb, degrees, isoAsset);
  }
  if (mode === 'board_ticket') return pdfDoc.save();

  const margin = Math.max(6, Math.min(10, width * 0.012));
  const padding = Math.max(4, Math.min(7, width * 0.008));
  const usableWidth = width - (margin + padding) * 2;
  const largeSize = Math.max(10.5, Math.min(14, width * 0.018));
  const detailSize = Math.max(8, Math.min(10.5, width * 0.013));

  const primary = `SO: ${oneLine(stamp.soNumber) || '-'}     CANT: ${oneLine(stamp.cantidad) || '-'}     ${stampDetailLine(stamp)}`;
  const rows: { text: string; size: number }[] = wrapStampText(
    primary,
    t => bold.widthOfTextAtSize(t, largeSize),
    usableWidth,
  ).map(text => ({ text, size: largeSize }));

  const notasText = oneLine(stamp.notas);
  if (notasText) {
    rows.push(
      ...wrapStampText(`NOTAS: ${notasText}`, t => bold.widthOfTextAtSize(t, detailSize), usableWidth)
        .map(text => ({ text, size: detailSize })),
    );
  }

  const boxH = padding * 2 + rows.reduce((sum, row) => sum + row.size * 1.25, 0);
  const scale = (height - (boxH + margin * 2)) / height;
  if (scale < 0.85 || notasText.length > 300) {
    throw new Error('Las notas son muy largas para caber sin reducir demasiado el plano.');
  }

  const availableHeight = height * scale;
  const xOffset = (width - width * scale) / 2;
  const page: PDFPage = pdfDoc.addPage([width, height]);
  drawNormalizedEmbeddedPage(page, baseAsset, xOffset, 0, scale, degrees);

  for (const mask of masks) {
    page.drawRectangle({
      x: xOffset + mask.x * width * scale,
      y: (1 - mask.y - mask.height) * height * scale,
      width: mask.width * width * scale,
      height: mask.height * height * scale,
      color: rgb(1, 1, 1),
    });
  }
  page.drawRectangle({
    x: margin, y: availableHeight + margin, width: width - margin * 2, height: boxH,
    color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 1.5,
  });
  let y = height - margin - padding;
  for (const row of rows) {
    y -= row.size;
    page.drawText(row.text, { x: margin + padding, y, size: row.size, font: bold, color: rgb(0, 0, 0) });
    y -= row.size * 0.25;
  }

  // Las páginas restantes del plano se conservan.
  const remaining = source.getPageIndices().slice(1);
  if (remaining.length) for (const other of await pdfDoc.copyPages(source, remaining)) pdfDoc.addPage(other);
  return pdfDoc.save();
}

export interface PrintPdfItem {
  pdfBytes: Uint8Array;
  stamp: PlanoOtStamp;
  copies: number;
}

/**
 * Un solo PDF con cada plano estampado repetido `copies` veces, en el orden recibido.
 * Si el modo pide ficha de pizarrón, sale una sola vez por plano, antes de sus copias.
 */
export async function buildPrintPdf(items: PrintPdfItem[]): Promise<Uint8Array> {
  if (items.length === 0) throw new Error('No hay planos seleccionados para imprimir.');
  if (items.some(i => !Number.isInteger(i.copies) || i.copies < 1)) throw new Error('El número de copias debe ser un entero de 1 o más.');

  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  const append = async (bytes: Uint8Array) => {
    const sub = await PDFDocument.load(bytes);
    for (const page of await merged.copyPages(sub, sub.getPageIndices())) merged.addPage(page);
  };

  for (const item of items) {
    const mode = item.stamp.mode ?? 'blueprint';
    if (mode !== 'blueprint') await append(await stampPlanoOt(item.pdfBytes, { ...item.stamp, mode: 'board_ticket' }));
    if (mode !== 'board_ticket') {
      const stamped = await stampPlanoOt(item.pdfBytes, { ...item.stamp, mode: 'blueprint' });
      for (let i = 0; i < item.copies; i++) await append(stamped);
    }
  }
  return merged.save();
}

/** Abre el PDF en una pestaña nueva (diálogo de impresión del navegador); si hay bloqueo de pop-up, lo descarga. */
export function openPdfForPrint(bytes: Uint8Array, filename = 'planos-ot.pdf'): void {
  const blob = new Blob([bytes.slice().buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
