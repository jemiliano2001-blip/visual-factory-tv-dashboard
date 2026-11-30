/** Orquestación de la impresión de planos Tool Crib. Sin Firebase: las dependencias se inyectan. */
import type { PlanoOtMask, PlanoOtStamp, PrintPdfItem } from './planoOt';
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
  line: ToolCribLine;
  companionLabel?: string;
  cantidadPorJuego: number;
}

export interface PrintItemSpec {
  view: DrawingView;
  line: ToolCribLine;
  stamp: PlanoOtStamp;
}

/**
 * Construye los ítems para imprimir un par o juego completo en un solo PDF combinado.
 * Si hay más de 1 plano, la ficha de pizarrón sale solo al inicio (en la pieza base),
 * y los planos compañeros se estampan con su cantidad correspondiente y su máscara propia.
 */
export function buildUnifiedPairItems(
  pieces: readonly PairPrintPiece[],
  baseStamp: PlanoOtStamp,
  juegos: number,
  masksByDrawingId: Readonly<Record<string, PlanoOtMask | null>>,
): PrintItemSpec[] {
  if (pieces.length === 0) return [];
  if (pieces.length === 1) {
    const only = pieces[0];
    return [{
      view: only.view,
      line: only.line,
      stamp: {
        ...baseStamp,
        partNumber: only.view.partNumber,
        cantidad: String(quantityForMember(juegos, only.cantidadPorJuego)),
        quantityMask: masksByDrawingId[only.view.drawingId] ?? null,
      },
    }];
  }

  const totalCount = pieces.length;
  const companionNames = pieces.slice(1).map(p => p.companionLabel || p.view.partNumber).join(', ');
  const setNotice = `[JUEGO ${totalCount} PLANOS: Incluye ${companionNames}]`;
  const baseNotas = baseStamp.notas?.trim() ? `${baseStamp.notas.trim()} ${setNotice}` : setNotice;

  return pieces.map((piece, idx) => {
    const qty = String(quantityForMember(juegos, piece.cantidadPorJuego));
    const mask = masksByDrawingId[piece.view.drawingId] ?? null;
    if (idx === 0) {
      const desc = (baseStamp.piezaDescripcion || piece.view.description || '').trim();
      return {
        view: piece.view,
        line: piece.line,
        stamp: {
          ...baseStamp,
          partNumber: piece.view.partNumber,
          cantidad: qty,
          piezaDescripcion: desc ? `${desc} · Juego de ${totalCount} planos` : `Juego de ${totalCount} planos`,
          notas: baseNotas,
          quantityMask: mask,
        },
      };
    }

    const compLabel = piece.companionLabel || `Hoja ${idx + 1}`;
    return {
      view: piece.view,
      line: piece.line,
      stamp: {
        ...baseStamp,
        partNumber: piece.view.partNumber,
        cantidad: qty,
        piezaDescripcion: piece.view.description || baseStamp.piezaDescripcion,
        notas: `[COMPONENTE: ${compLabel.toUpperCase()}] Plano ${idx + 1} de ${totalCount}`,
        mode: 'blueprint',
        quantityMask: mask,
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
  masksByDrawingId: Readonly<Record<string, PlanoOtMask | null>>,
): SeparatePairPrintJob[] {
  return pieces.map((piece) => {
    const baseDesc = piece.view.description || baseStamp.piezaDescripcion || '';
    const desc = piece.companionLabel ? `${baseDesc} · ${piece.companionLabel}`.trim() : baseDesc;
    return {
      piece,
      item: {
        view: piece.view,
        line: piece.line,
        stamp: {
          ...baseStamp,
          partNumber: piece.view.partNumber,
          customer: piece.view.customer || baseStamp.customer,
          piezaDescripcion: desc,
          cantidad: String(quantityForMember(juegos, piece.cantidadPorJuego)),
          quantityMask: masksByDrawingId[piece.view.drawingId] ?? null,
        },
      },
    };
  });
}

export interface PrintJob {
  items: { view: DrawingView; line: ToolCribLine; stamp: PlanoOtStamp }[];
  copies: number;
}

export interface PrintDeps {
  fetchPdf: (url: string) => Promise<Uint8Array>;
  build: (items: PrintPdfItem[]) => Promise<Uint8Array>;
  open: (bytes: Uint8Array) => void;
  log: (input: { drawingId: string; partId: string; copies: number; orderRef: string }) => Promise<void>;
}

/**
 * Orden fijo: descargar todo → generar el PDF → abrirlo → registrar. El log se escribe
 * solo si lo anterior salió bien; si un log falla, el PDF ya se abrió y el error nombra la SO.
 */
export async function runPrint(deps: PrintDeps, job: PrintJob): Promise<void> {
  const pdfs = await Promise.all(job.items.map(i => deps.fetchPdf(i.view.pdfUrl ?? '')));
  const bytes = await deps.build(job.items.map((i, n) => ({ pdfBytes: pdfs[n], stamp: i.stamp, copies: job.copies })));
  deps.open(bytes);
  for (const item of job.items) {
    try {
      await deps.log({ drawingId: item.view.drawingId, partId: item.view.partId, copies: job.copies, orderRef: item.line.order.name });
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
