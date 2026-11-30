/** Orquestación de la impresión de planos Tool Crib. Sin Firebase: las dependencias se inyectan. */
import { normalizePlanoOtMasks, type PlanoOtMask, type PlanoOtPrintMode, type PlanoOtStamp, type PrintPdfItem } from './planoOt';
import type { ToolCribLine } from './toolCrib';
import type { DrawingView } from './toolCribMatching';
import { quantityForMember } from './toolCribSets';

export function validatePrintInput(input: { cantidad: string; copies: number }):
  { ok: true; cantidad: number } | { ok: false; error: string } {
  const text = input.cantidad.trim();
  if (!/^\d+$/.test(text) || Number(text) < 1) return { ok: false, error: 'La cantidad debe ser un entero de 1 o más.' };
  if (!Number.isInteger(input.copies) || input.copies < 1 || input.copies > 5) {
    return { ok: false, error: 'Las copias deben ser de 1 a 5.' };
  }
  return { ok: true, cantidad: Number(text) };
}

export interface PairPrintPiece {
  view: DrawingView;
  isoView?: DrawingView | null;
  line: ToolCribLine;
  companionLabel?: string;
  cantidadPorJuego: number;
  matchVia?: 'alias' | 'exact' | 'fuzzy';
}

export interface PrintItemSpec {
  view: DrawingView;
  isoView?: DrawingView | null;
  line: ToolCribLine;
  stamp: PlanoOtStamp;
  matchVia?: 'alias' | 'exact' | 'fuzzy';
}

/**
 * Construye los ítems para imprimir un par o juego completo en un solo PDF combinado.
 * Si hay más de 1 plano, la ficha de pizarrón sale solo al inicio (en la pieza base),
 * y los planos compañeros se estampan con su cantidad correspondiente y sus máscaras propias.
 */
export function buildUnifiedPairItems(
  pieces: readonly PairPrintPiece[],
  baseStamp: PlanoOtStamp,
  juegos: number,
  masksByDrawingId: Readonly<Record<string, readonly PlanoOtMask[]>>,
  isoBytesByDrawingId: Readonly<Record<string, Uint8Array | null>> = {},
): PrintItemSpec[] {
  if (pieces.length === 0) return [];
  if (pieces.length === 1) {
    const only = pieces[0];
    const masks = masksByDrawingId[only.view.drawingId] ?? [];
    const isoPdfBytes = only.isoView ? (isoBytesByDrawingId[only.isoView.drawingId] ?? null) : null;
    return [{
      view: only.view,
      isoView: only.isoView ?? null,
      line: only.line,
      matchVia: only.matchVia,
      stamp: {
        ...baseStamp,
        partNumber: only.view.partNumber,
        cantidad: String(quantityForMember(juegos, only.cantidadPorJuego)),
        masks,
        quantityMask: null,
        isoPdfBytes,
      },
    }];
  }

  const totalCount = pieces.length;
  const companionNames = pieces.slice(1).map(p => p.companionLabel || p.view.partNumber).join(', ');
  const setNotice = `[JUEGO ${totalCount} PLANOS: Incluye ${companionNames}]`;
  const baseNotas = baseStamp.notas?.trim() ? `${baseStamp.notas.trim()} ${setNotice}` : setNotice;

  return pieces.map((piece, idx) => {
    const qty = String(quantityForMember(juegos, piece.cantidadPorJuego));
    const masks = masksByDrawingId[piece.view.drawingId] ?? [];
    const isoPdfBytes = idx === 0 && piece.isoView ? (isoBytesByDrawingId[piece.isoView.drawingId] ?? null) : null;
    if (idx === 0) {
      const desc = (baseStamp.piezaDescripcion || piece.view.description || '').trim();
      return {
        view: piece.view,
        isoView: piece.isoView ?? null,
        line: piece.line,
        matchVia: piece.matchVia,
        stamp: {
          ...baseStamp,
          partNumber: piece.view.partNumber,
          cantidad: qty,
          piezaDescripcion: desc ? `${desc} · Juego de ${totalCount} planos` : `Juego de ${totalCount} planos`,
          notas: baseNotas,
          masks,
          quantityMask: null,
          isoPdfBytes,
        },
      };
    }

    const compLabel = piece.companionLabel || `Hoja ${idx + 1}`;
    return {
      view: piece.view,
      isoView: piece.isoView ?? null,
      line: piece.line,
      matchVia: piece.matchVia,
      stamp: {
        ...baseStamp,
        partNumber: piece.view.partNumber,
        cantidad: qty,
        piezaDescripcion: piece.view.description || baseStamp.piezaDescripcion,
        notas: `[COMPONENTE: ${compLabel.toUpperCase()}] Plano ${idx + 1} de ${totalCount}`,
        mode: 'blueprint',
        masks,
        quantityMask: null,
        isoPdfBytes: null,
      },
    };
  });
}

export interface SeparatePairPrintJob {
  piece: PairPrintPiece;
  item: PrintItemSpec;
}

/** Construye una OT completa e independiente por cada pieza del par o juego. */
export function buildSeparatePairJobs(
  pieces: readonly PairPrintPiece[],
  baseStamp: PlanoOtStamp,
  juegos: number,
  masksByDrawingId: Readonly<Record<string, readonly PlanoOtMask[]>>,
  isoBytesByDrawingId: Readonly<Record<string, Uint8Array | null>> = {},
): SeparatePairPrintJob[] {
  return pieces.map((piece) => {
    const baseDesc = piece.view.description || baseStamp.piezaDescripcion || '';
    const desc = piece.companionLabel ? `${baseDesc} · ${piece.companionLabel}`.trim() : baseDesc;
    const isoPdfBytes = piece.isoView ? (isoBytesByDrawingId[piece.isoView.drawingId] ?? null) : null;
    return {
      piece,
      item: {
        view: piece.view,
        isoView: piece.isoView ?? null,
        line: piece.line,
        matchVia: piece.matchVia,
        stamp: {
          ...baseStamp,
          partNumber: piece.view.partNumber,
          customer: piece.view.customer || baseStamp.customer,
          piezaDescripcion: desc,
          cantidad: String(quantityForMember(juegos, piece.cantidadPorJuego)),
          masks: masksByDrawingId[piece.view.drawingId] ?? [],
          quantityMask: null,
          isoPdfBytes,
        },
      },
    };
  });
}

export interface PrintJob {
  items: PrintItemSpec[];
  copies: number;
}

export interface PrintLogPayload {
  drawingId: string;
  partId: string;
  copies: number;
  orderRef: string;
  drawingRevision?: string;
  matchVia?: 'alias' | 'exact' | 'fuzzy';
  mode?: PlanoOtPrintMode;
  isoEmbedded?: boolean;
  masksCount?: number;
}

export interface PrintDeps {
  fetchPdf: (url: string) => Promise<Uint8Array>;
  build: (items: PrintPdfItem[]) => Promise<Uint8Array>;
  open: (bytes: Uint8Array) => void;
  log: (input: PrintLogPayload) => Promise<void>;
}

/**
 * Orden fijo: descargar todo → generar el PDF → abrirlo → registrar. El log se escribe
 * solo si lo anterior salió bien; si un log falla, el PDF ya se abrió y el error nombra la SO.
 */
export async function runPrint(deps: PrintDeps, job: PrintJob): Promise<void> {
  const pdfs = await Promise.all(job.items.map(i => deps.fetchPdf(i.view.pdfUrl ?? '')));
  const preparedStamps = await Promise.all(job.items.map(async (item) => {
    const mode = item.stamp.mode ?? 'blueprint';
    if (mode !== 'blueprint' && !item.stamp.isoPdfBytes && item.isoView?.pdfUrl) {
      try {
        const isoPdfBytes = await deps.fetchPdf(item.isoView.pdfUrl);
        return { ...item.stamp, isoPdfBytes };
      } catch (err) {
        console.warn('[toolcrib] no se pudo descargar vista isométrica para ficha', item.isoView.drawingId, err);
      }
    }
    return item.stamp;
  }));

  const bytes = await deps.build(job.items.map((_, n) => ({ pdfBytes: pdfs[n], stamp: preparedStamps[n], copies: job.copies })));
  deps.open(bytes);
  for (let i = 0; i < job.items.length; i++) {
    const item = job.items[i];
    const stamp = preparedStamps[i];
    const mode = stamp.mode ?? 'blueprint';
    try {
      await deps.log({
        drawingId: item.view.drawingId,
        partId: item.view.partId,
        copies: job.copies,
        orderRef: item.line.order.name,
        drawingRevision: item.view.revision || undefined,
        matchVia: item.matchVia,
        mode,
        isoEmbedded: mode !== 'blueprint' && Boolean(stamp.isoPdfBytes && stamp.isoPdfBytes.length > 0),
        masksCount: normalizePlanoOtMasks(stamp).length,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `El plano se abrió, pero no se pudo registrar la impresión de ${item.line.order.name}: ${reason}`,
        { cause: err },
      );
    }
  }
}

export async function fetchPdfBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar el plano (HTTP ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}
