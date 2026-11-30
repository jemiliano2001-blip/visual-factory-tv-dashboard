/**
 * Vista previa interactiva de planos OT en `<canvas>` con `pdfjs-dist`.
 * Permite seleccionar el plano a revisar (en pares/juegos), arrastrar un recuadro
 * blanco para ocultar la cantidad original, ajustar con teclado y ver el PDF final estampado.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Eye, Pencil, Trash2 } from 'lucide-react';
import type { PlanoOtMask } from '../../services/planoOt';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

export interface PreviewDocument {
  drawingId: string;
  partNumber: string;
  label?: string;
  pdfBytes: Uint8Array;
}

interface Props {
  documents: readonly PreviewDocument[];
  masksByDrawingId: Readonly<Record<string, PlanoOtMask | null>>;
  onMaskChange: (drawingId: string, mask: PlanoOtMask | null) => void;
  buildResultPdf: () => Promise<Uint8Array>;
  /** Cambia cuando cambian los datos del sello o máscaras, para regenerar el modo resultado. */
  resultKey: string;
  withTicket: boolean;
  copies: number;
  onReady: (ready: boolean) => void;
}

export function PlanoOtPreview({
  documents,
  masksByDrawingId,
  onMaskChange,
  buildResultPdf,
  resultKey,
  withTicket,
  copies,
  onReady,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const startRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const buildResultRef = useRef(buildResultPdf);
  buildResultRef.current = buildResultPdf;

  const [activeDocIndex, setActiveDocIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [result, setResult] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [pageCount, setPageCount] = useState(1);
  const [activePage, setActivePage] = useState(1);
  const [draft, setDraft] = useState<PlanoOtMask | null>(null);

  const safeDocIndex = Math.min(activeDocIndex, Math.max(0, documents.length - 1));
  const activeDoc = documents[safeDocIndex];
  const mask = activeDoc ? (masksByDrawingId[activeDoc.drawingId] ?? null) : null;
  const activeMaskKey = result ? resultKey : '';

  useEffect(() => {
    setActiveDocIndex(0);
    setActivePage(1);
  }, [documents.length]);

  useEffect(() => {
    if (!activeDoc) return;
    let cancelled = false;
    let loading: { destroy: () => Promise<void> } | undefined;
    let render: { cancel: () => void } | undefined;
    setReady(false);
    onReadyRef.current(false);
    setError('');

    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url,
        ).toString();

        const bytes = result ? await buildResultRef.current() : activeDoc.pdfBytes;
        if (cancelled) return;

        // Pasar copia (.slice()) porque pdf.js transfiere el ArrayBuffer al worker.
        const task = pdfjs.getDocument({ data: bytes.slice(), wasmUrl: '/pdfjs-wasm/' });
        loading = task;
        const pdf = await task.promise;
        if (cancelled) return;

        setPageCount(pdf.numPages);
        const targetPage = result ? Math.min(Math.max(1, activePage), pdf.numPages) : 1;
        const page = await pdf.getPage(targetPage);
        if (cancelled) return;

        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2400 / base.width, 3200 / base.height) });
        const buffer = document.createElement('canvas');
        buffer.width = Math.ceil(viewport.width);
        buffer.height = Math.ceil(viewport.height);
        const context = buffer.getContext('2d');
        if (!context) throw new Error('No fue posible dibujar el plano.');

        const rendering = page.render({ canvas: buffer, canvasContext: context, viewport });
        render = rendering;
        await rendering.promise;
        if (cancelled) return;

        const canvas = canvasRef.current;
        const output = canvas?.getContext('2d');
        if (!canvas || !output) throw new Error('No fue posible mostrar el plano.');
        canvas.width = buffer.width;
        canvas.height = buffer.height;
        output.drawImage(buffer, 0, 0);
        setReady(true);
        onReadyRef.current(true);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'No fue posible preparar la vista previa.');
      } finally {
        if (loading) void loading.destroy().catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      render?.cancel();
      if (loading) void loading.destroy().catch(() => {});
    };
  }, [activeDoc, result, activePage, activeMaskKey]);

  if (!activeDoc) return null;

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  };

  const rectangle = (event: PointerEvent<HTMLDivElement>): PlanoOtMask | null => {
    const start = startRef.current;
    if (!start || event.pointerId !== start.pointerId) return null;
    const end = point(event);
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  };

  const shownMask = draft ?? mask;

  return (
    <section className="min-w-0 space-y-3" aria-label="Vista previa de la OT">
      <p id="ot-selection-help" className="text-sm text-foreground">
        {result
          ? withTicket && pageCount > 1
            ? 'Vista previa del PDF final (ficha para pizarrón y planos estampados).'
            : 'Así saldrá el PDF al imprimir.'
          : 'Arrastra un recuadro sobre el número de Quantity que quieres ocultar en el plano. Se cubrirá de blanco.'}
      </p>

      {!result && documents.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Planos del juego">
          {documents.map((doc, idx) => {
            const hasMask = Boolean(masksByDrawingId[doc.drawingId]);
            const selected = idx === safeDocIndex;
            return (
              <Button
                key={doc.drawingId}
                type="button"
                role="tab"
                aria-selected={selected}
                size="sm"
                variant={selected ? 'default' : 'outline'}
                onClick={() => {
                  setActiveDocIndex(idx);
                  setDraft(null);
                }}
                className="font-mono-data text-xs"
              >
                {idx + 1}. {doc.partNumber}
                {doc.label ? ` (${doc.label})` : ''}
                {hasMask ? ' · con recuadro' : ''}
              </Button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            onReadyRef.current(false);
            setResult((prev) => !prev);
            setActivePage(1);
          }}
          disabled={!ready}
        >
          {result ? <Pencil /> : <Eye />}
          {result ? 'Editar recuadro' : 'Ver resultado'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!mask || result}
          onClick={() => onMaskChange(activeDoc.drawingId, null)}
        >
          <Trash2 />
          Quitar recuadro
        </Button>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Zoom
          <select
            aria-label="Zoom del plano"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="h-9 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {[100, 150, 200, 300].map((value) => (
              <option key={value} value={value}>{value}%</option>
            ))}
          </select>
        </label>

        {result && pageCount > 1 ? (
          <div className="ml-auto flex items-center gap-1 rounded-lg border border-border bg-muted px-2 py-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={activePage <= 1}
              onClick={() => {
                onReadyRef.current(false);
                setActivePage((p) => Math.max(1, p - 1));
              }}
              aria-label="Página anterior"
              className="h-7 px-2 text-xs"
            >
              <ChevronLeft />
              Ant
            </Button>
            <span className="px-1.5 font-mono-data text-xs font-medium text-foreground">
              Pág {activePage}/{pageCount}
              {withTicket && activePage === 1 ? ' (Ficha)' : ''}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={activePage >= pageCount}
              onClick={() => {
                onReadyRef.current(false);
                setActivePage((p) => Math.min(pageCount, p + 1));
              }}
              aria-label="Página siguiente"
              className="h-7 px-2 text-xs"
            >
              Sig
              <ChevronRight />
            </Button>
          </div>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">Página 1 de {pageCount}</span>
        )}
      </div>

      {pageCount > 1 && !result && (
        <p className="text-xs text-muted-foreground">
          El encabezado y el recuadro se aplican a la página 1 del plano. Las demás se imprimen sin cambios.
        </p>
      )}
      {result && copies > 1 && (
        <p className="text-xs text-muted-foreground">
          Al imprimir se generarán {copies} copias de cada plano{withTicket ? ' después de la ficha de pizarrón' : ''}.
        </p>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!ready && !error && (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">
          Preparando vista previa…
        </p>
      )}

      <div className="max-h-[50vh] overflow-auto rounded-xl border border-border bg-muted">
        <div style={{ width: `${zoom}%`, display: ready ? 'block' : 'none' }}>
          <div
            className={`relative ${result ? '' : 'touch-none cursor-crosshair'}`}
            aria-describedby="ot-selection-help"
            onPointerDown={(event) => {
              if (result || !ready || event.button !== 0 || startRef.current) return;
              event.preventDefault();
              startRef.current = { ...point(event), pointerId: event.pointerId };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (startRef.current) setDraft(rectangle(event));
            }}
            onPointerUp={(event) => {
              const next = rectangle(event);
              if (!next) return;
              startRef.current = null;
              setDraft(null);
              if (next.width > 0.001 && next.height > 0.001) onMaskChange(activeDoc.drawingId, next);
            }}
            onLostPointerCapture={() => {
              startRef.current = null;
              setDraft(null);
            }}
            onPointerCancel={() => {
              startRef.current = null;
              setDraft(null);
            }}
          >
            <canvas
              ref={canvasRef}
              className="block h-auto w-full"
              style={{ backgroundColor: '#ffffff' }}
              aria-label={`Primera página del plano ${activeDoc.partNumber}`}
              role="img"
            />
            {!result && shownMask && (
              <div
                className="pointer-events-none absolute outline-2 outline-dashed outline-primary"
                style={{
                  backgroundColor: '#ffffff',
                  left: `${shownMask.x * 100}%`,
                  top: `${shownMask.y * 100}%`,
                  width: `${shownMask.width * 100}%`,
                  height: `${shownMask.height * 100}%`,
                }}
              />
            )}
          </div>
        </div>
      </div>

      {!result && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1.5 font-medium text-foreground">
            Ajustar recuadro con teclado (porcentajes del plano)
          </summary>
          <div className="pt-2">
            {!mask ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onMaskChange(activeDoc.drawingId, { x: 0.4, y: 0.8, width: 0.08, height: 0.04 })}
              >
                Crear recuadro
              </Button>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(['x', 'y', 'width', 'height'] as const).map((key, index) => (
                  <label key={key} className="space-y-1 text-xs">
                    <span>{['Desde izquierda', 'Desde arriba', 'Ancho', 'Alto'][index]} (%)</span>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={Number((mask[key] * 100).toFixed(2))}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber / 100;
                        if (!Number.isFinite(value)) return;
                        const next = { ...mask, [key]: Math.max(0, Math.min(1, value)) };
                        if (next.width > 0 && next.height > 0 && next.x + next.width <= 1 && next.y + next.height <= 1) {
                          onMaskChange(activeDoc.drawingId, next);
                        }
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        </details>
      )}

      <p role="status" className="text-xs text-muted-foreground">
        {mask ? 'Recuadro aplicado únicamente a esta copia de impresión.' : 'No hay ninguna zona oculta en este plano.'}
      </p>
    </section>
  );
}
