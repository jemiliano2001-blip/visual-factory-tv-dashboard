/**
 * Vista previa interactiva de planos OT en `<canvas>`.
 * Soporta múltiples recuadros de borrado translúcidos (numerados y seleccionables),
 * alternancia Mover/Dibujar en móvil, guardado explícito por revisión (`drawingId`)
 * y previsualización paginada del PDF final estampado.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  Eye,
  Hand,
  Loader2,
  Pencil,
  RotateCcw,
  SquareDashed,
  Trash2,
  X,
} from 'lucide-react';
import { MAX_OT_MASKS, type PlanoOtMask } from '../../services/planoOt';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { PdfPageCanvas } from './PdfPageCanvas';

export interface PreviewDocument {
  drawingId: string;
  partNumber: string;
  revision?: string;
  label?: string;
  pdfBytes: Uint8Array;
}

interface Props {
  documents: readonly PreviewDocument[];
  masksByDrawingId: Readonly<Record<string, readonly PlanoOtMask[]>>;
  savedDefaultsCountByDrawingId?: Readonly<Record<string, number>>;
  onMasksChange: (drawingId: string, masks: PlanoOtMask[]) => void;
  onSaveDefaults?: (drawingId: string) => Promise<void> | void;
  onResetDefaults?: (drawingId: string) => void;
  savingDefaults?: boolean;
  buildResultPdf: () => Promise<Uint8Array>;
  resultKey: string;
  withTicket: boolean;
  copies: number;
  onReady: (ready: boolean) => void;
}

export function PlanoOtPreview({
  documents,
  masksByDrawingId,
  savedDefaultsCountByDrawingId = {},
  onMasksChange,
  onSaveDefaults,
  onResetDefaults,
  savingDefaults = false,
  buildResultPdf,
  resultKey,
  withTicket,
  copies,
  onReady,
}: Props) {
  const startRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const buildResultRef = useRef(buildResultPdf);
  buildResultRef.current = buildResultPdf;

  const [activeDocIndex, setActiveDocIndex] = useState(0);
  const [selectedMaskIdx, setSelectedMaskIdx] = useState<number | null>(null);
  const [touchMode, setTouchMode] = useState<'draw' | 'pan'>('draw');
  const [zoom, setZoom] = useState(100);
  const [result, setResult] = useState(false);
  const [resultBytes, setResultBytes] = useState<Uint8Array | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [pageCount, setPageCount] = useState(1);
  const [activePage, setActivePage] = useState(1);
  const [draft, setDraft] = useState<PlanoOtMask | null>(null);

  const safeDocIndex = Math.min(activeDocIndex, Math.max(0, documents.length - 1));
  const activeDoc = documents[safeDocIndex];
  const masks = activeDoc ? (masksByDrawingId[activeDoc.drawingId] ?? []) : [];
  const savedCount = activeDoc ? (savedDefaultsCountByDrawingId[activeDoc.drawingId] ?? 0) : 0;
  const safeMaskIdx = selectedMaskIdx !== null && selectedMaskIdx < masks.length ? selectedMaskIdx : (masks.length > 0 ? masks.length - 1 : null);
  const activeMask = safeMaskIdx !== null ? masks[safeMaskIdx] : null;

  useEffect(() => {
    setActiveDocIndex(0);
    setActivePage(1);
    setSelectedMaskIdx(null);
  }, [documents.length]);

  useEffect(() => {
    if (!result) {
      setResultBytes(null);
      return;
    }
    let cancelled = false;
    setReady(false);
    onReadyRef.current(false);
    setError('');

    void buildResultRef.current()
      .then((bytes) => {
        if (!cancelled) setResultBytes(bytes);
      })
      .catch((err) => {
        if (!cancelled) {
          setResultBytes(null);
          setError(err instanceof Error ? err.message : 'No fue posible preparar el PDF de resultado.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [result, resultKey]);

  if (!activeDoc) return null;

  const activeBytes = result ? resultBytes : activeDoc.pdfBytes;
  const totalCoveredArea = masks.reduce((sum, m) => sum + m.width * m.height, 0);
  const largeMaskWarning = masks.some((m) => m.width * m.height > 0.25) || totalCoveredArea > 0.4;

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

  const removeMask = (index: number) => {
    const next = masks.filter((_, idx) => idx !== index);
    onMasksChange(activeDoc.drawingId, next);
    setSelectedMaskIdx(next.length > 0 ? Math.min(index, next.length - 1) : null);
  };

  const updateSelectedMask = (patch: PlanoOtMask) => {
    if (safeMaskIdx === null) return;
    const next = masks.map((m, idx) => (idx === safeMaskIdx ? patch : m));
    onMasksChange(activeDoc.drawingId, next);
  };

  return (
    <section className="min-w-0 space-y-3" aria-label="Vista previa de la OT">
      <p id="ot-selection-help" className="text-sm text-foreground">
        {result
          ? withTicket && pageCount > 1
            ? 'Vista previa del PDF final (ficha para pizarrón y planos estampados).'
            : 'Así saldrá el PDF al imprimir.'
          : 'Arrastra uno o más recuadros para cubrir cantidades, fechas o notas obsoletas. Se ven translúcidos al editar y salen en blanco sólido al imprimir.'}
      </p>

      {!result && documents.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Planos del juego">
          {documents.map((doc, idx) => {
            const count = (masksByDrawingId[doc.drawingId] ?? []).length;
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
                  setSelectedMaskIdx(null);
                  setDraft(null);
                }}
                className="font-mono-data text-xs"
              >
                {idx + 1}. {doc.partNumber}
                {doc.label ? ` (${doc.label})` : ''}
                {count > 0 ? ` · ${count}` : ''}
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
            setReady(false);
            onReadyRef.current(false);
            setResult((prev) => !prev);
            setActivePage(1);
          }}
          disabled={!ready}
        >
          {result ? <Pencil /> : <Eye />}
          {result ? 'Editar recuadros' : 'Ver resultado'}
        </Button>

        {!result && (
          <>
            <Button
              type="button"
              size="sm"
              variant={touchMode === 'draw' ? 'secondary' : 'outline'}
              onClick={() => setTouchMode((m) => (m === 'draw' ? 'pan' : 'draw'))}
              title="Cambia entre dibujar recuadros o deslizar el plano con el dedo cuando hay zoom"
            >
              {touchMode === 'draw' ? <SquareDashed /> : <Hand />}
              {touchMode === 'draw' ? 'Modo: Dibujar' : 'Modo: Mover'}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={masks.length === 0}
              onClick={() => {
                onMasksChange(activeDoc.drawingId, []);
                setSelectedMaskIdx(null);
              }}
            >
              <Trash2 />
              Quitar todos
            </Button>
          </>
        )}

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
                setReady(false);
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
                setReady(false);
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

      {!result && (masks.length > 0 || savedCount > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {masks.map((_, idx) => {
              const isSelected = idx === safeMaskIdx;
              return (
                <span
                  key={idx}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono-data text-xs ${
                    isSelected
                      ? 'border-primary bg-primary/15 text-primary'
                      : 'border-border bg-muted text-foreground'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedMaskIdx(idx)}
                    className="cursor-pointer font-semibold focus-visible:outline-none"
                  >
                    #{idx + 1}
                  </button>
                  <button
                    type="button"
                    aria-label={`Eliminar recuadro ${idx + 1}`}
                    onClick={() => removeMask(idx)}
                    className="cursor-pointer text-muted-foreground hover:text-destructive focus-visible:outline-none"
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              );
            })}
            {savedCount > 0 && (
              <span className="text-xs text-muted-foreground">
                ({savedCount} {savedCount === 1 ? 'guardado' : 'guardados'} en rev. {activeDoc.revision || 'actual'})
              </span>
            )}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {onResetDefaults && savedCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={savingDefaults}
                onClick={() => onResetDefaults(activeDoc.drawingId)}
                className="h-7 px-2 text-xs"
              >
                <RotateCcw className="size-3.5" />
                Restablecer guardados
              </Button>
            )}
            {onSaveDefaults && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingDefaults}
                onClick={() => void onSaveDefaults(activeDoc.drawingId)}
                className="h-7 px-2.5 text-xs"
              >
                {savingDefaults ? <Loader2 className="size-3.5 animate-spin" /> : <BookmarkCheck className="size-3.5" />}
                Guardar recuadros para esta rev.
              </Button>
            )}
          </div>
        </div>
      )}

      {largeMaskWarning && !result && (
        <p role="alert" className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          Los recuadros cubren una parte grande del plano. Revisa en «Ver resultado» que no tapen cotas o tolerancias.
        </p>
      )}

      {pageCount > 1 && !result && (
        <p className="text-xs text-muted-foreground">
          El encabezado y los recuadros aplican a la página 1 del plano. Las demás páginas se imprimen sin cambios.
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
            className={`relative ${result || touchMode === 'pan' ? '' : 'touch-none cursor-crosshair'}`}
            aria-describedby="ot-selection-help"
            onPointerDown={(event) => {
              if (result || touchMode === 'pan' || !ready || event.button !== 0 || startRef.current) return;
              if (masks.length >= MAX_OT_MASKS) {
                setError(`Máximo ${MAX_OT_MASKS} recuadros por plano.`);
                return;
              }
              event.preventDefault();
              setError('');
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
              if (next.width > 0.004 && next.height > 0.004) {
                const updated = [...masks, next];
                onMasksChange(activeDoc.drawingId, updated);
                setSelectedMaskIdx(updated.length - 1);
              }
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
            {activeBytes && (
              <PdfPageCanvas
                pdfBytes={activeBytes}
                pageNumber={result ? activePage : 1}
                ariaLabel={`Vista del plano ${activeDoc.partNumber}`}
                onLoaded={({ numPages }) => setPageCount(numPages)}
                onReadyChange={(isReady) => {
                  setReady(isReady);
                  onReadyRef.current(isReady);
                }}
                onError={(msg) => setError(msg)}
              />
            )}

            {!result &&
              masks.map((m, idx) => {
                const isSelected = idx === safeMaskIdx;
                return (
                  <div
                    key={idx}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedMaskIdx(idx);
                    }}
                    className={`absolute border-2 border-dashed ${
                      isSelected
                        ? 'border-primary bg-primary/25 ring-2 ring-primary/40'
                        : 'border-primary/70 bg-primary/15'
                    }`}
                    style={{
                      left: `${m.x * 100}%`,
                      top: `${m.y * 100}%`,
                      width: `${m.width * 100}%`,
                      height: `${m.height * 100}%`,
                    }}
                  >
                    <span className="inline-flex size-5 items-center justify-center bg-primary font-mono-data text-xs font-bold text-primary-foreground">
                      {idx + 1}
                    </span>
                  </div>
                );
              })}

            {!result && draft && (
              <div
                className="pointer-events-none absolute border-2 border-dashed border-primary bg-primary/20"
                style={{
                  left: `${draft.x * 100}%`,
                  top: `${draft.y * 100}%`,
                  width: `${draft.width * 100}%`,
                  height: `${draft.height * 100}%`,
                }}
              />
            )}
          </div>
        </div>
      </div>

      {!result && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1.5 font-medium text-foreground">
            Ajustar recuadro seleccionado con teclado (porcentajes del plano)
          </summary>
          <div className="pt-2">
            {!activeMask ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={masks.length >= MAX_OT_MASKS}
                onClick={() => {
                  const next = [...masks, { x: 0.4, y: 0.8, width: 0.08, height: 0.04 }];
                  onMasksChange(activeDoc.drawingId, next);
                  setSelectedMaskIdx(next.length - 1);
                }}
              >
                Crear recuadro #{masks.length + 1}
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
                      value={Number((activeMask[key] * 100).toFixed(2))}
                      onChange={(event) => {
                        const value = event.target.valueAsNumber / 100;
                        if (!Number.isFinite(value)) return;
                        const next = { ...activeMask, [key]: Math.max(0, Math.min(1, value)) };
                        if (next.width > 0 && next.height > 0 && next.x + next.width <= 1 && next.y + next.height <= 1) {
                          updateSelectedMask(next);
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
        {masks.length > 0
          ? `${masks.length} ${masks.length === 1 ? 'recuadro activo' : 'recuadros activos'} en este plano (máximo ${MAX_OT_MASKS}).`
          : 'No hay ninguna zona oculta en este plano.'}
      </p>
    </section>
  );
}
