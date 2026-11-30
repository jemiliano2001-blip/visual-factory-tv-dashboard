/**
 * Elegir un plano de la biblioteca (guarda alias en 2 pasos con vista previa PDF),
 * subir uno nuevo, quitar vínculo manual o marcar la partida sin plano.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Eye, Link2Off, Loader2, RotateCcw } from 'lucide-react';
import { useMobile } from '../../hooks/useMobile';
import { toolCribCustomerKey, type ToolCribLine } from '../../services/toolCrib';
import { deletePartAlias, savePartAlias } from '../../services/toolCribLibrary';
import { isIsoDrawingView, type DrawingResolution, type DrawingView } from '../../services/toolCribMatching';
import { fetchPdfBytes } from '../../services/toolCribPrintRun';
import { uploadDrawing } from '../../services/toolCribUpload';
import { validateUpload } from '../../services/toolCribUploadRules';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '../ui/drawer';
import { Input } from '../ui/input';

const PdfPageCanvas = lazy(() =>
  import('./PdfPageCanvas').then((m) => ({ default: m.PdfPageCanvas })),
);

interface Props {
  line: ToolCribLine;
  resolution: DrawingResolution;
  library: DrawingView[];
  open: boolean;
  onClose: () => void;
  /** Tras guardar/quitar el alias o subir el plano, para refrescar biblioteca y alias. */
  onSaved: () => Promise<void> | void;
}

function PickerContent({
  line,
  resolution,
  library,
  onClose,
  onSaved,
  onPreviewChange,
}: Omit<Props, 'open'> & { onPreviewChange: (hasPreview: boolean) => void }) {
  const [mode, setMode] = useState<'pick' | 'upload'>('pick');
  const [search, setSearch] = useState('');
  const [showIsos, setShowIsos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [partNumber, setPartNumber] = useState(line.partNumber ?? '');
  const [revision, setRevision] = useState('A');

  const [selected, setSelected] = useState<DrawingView | null>(null);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const previewCacheRef = useRef<Map<string, Uint8Array>>(new Map());
  const previewGenRef = useRef(0);

  const pattern = line.partNumber ?? line.line.name;
  const customer = toolCribCustomerKey(line.order.partner_name) ?? 'SUPRAJIT';

  useEffect(() => {
    onPreviewChange(mode === 'pick' && selected !== null);
  }, [mode, selected, onPreviewChange]);

  const candidates = resolution.kind === 'ambiguous' ? resolution.candidates : [];
  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rest = library.filter((v) => {
      if (v.customer !== customer) return false;
      if (candidates.some((c) => c.drawingId === v.drawingId)) return false;
      if (!showIsos && isIsoDrawingView(v)) return false;
      return true;
    });
    const filtered = q
      ? rest.filter((v) => `${v.partNumber} ${v.description}`.toLowerCase().includes(q))
      : rest;
    return [...candidates, ...filtered].slice(0, 50);
  }, [library, candidates, search, customer, showIsos]);

  async function run(job: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await job();
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el plano.');
    } finally {
      setBusy(false);
    }
  }

  async function inspectCandidate(view: DrawingView) {
    if (!view.pdfUrl) return;
    setSelected(view);
    setPreviewError(null);
    const cached = previewCacheRef.current.get(view.pdfUrl);
    if (cached) {
      setPreviewBytes(cached);
      setPreviewBusy(false);
      return;
    }
    const gen = ++previewGenRef.current;
    setPreviewBytes(null);
    setPreviewBusy(true);
    try {
      const bytes = await fetchPdfBytes(view.pdfUrl);
      if (previewGenRef.current !== gen) return;
      previewCacheRef.current.set(view.pdfUrl, bytes);
      setPreviewBytes(bytes);
    } catch (err) {
      if (previewGenRef.current === gen) {
        setPreviewError(err instanceof Error ? err.message : 'No se pudo cargar la vista previa.');
      }
    } finally {
      if (previewGenRef.current === gen) setPreviewBusy(false);
    }
  }

  const check = file ? validateUpload({ file, partNumber, revision }) : null;
  const manualAliasId = resolution.kind === 'match' && resolution.via === 'alias' ? resolution.aliasId : undefined;
  const unlinkedAliasId = resolution.kind === 'none' ? resolution.unlinkedAliasId : undefined;

  if (mode === 'pick' && selected) {
    const isIso = isIsoDrawingView(selected);
    return (
      <div className="space-y-3 overflow-y-auto p-4 pt-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              previewGenRef.current += 1;
              setSelected(null);
              setPreviewBytes(null);
              setPreviewError(null);
            }}
          >
            <ArrowLeft />
            Volver a lista
          </Button>
          <span className="font-mono-data text-sm font-semibold text-foreground">
            {selected.partNumber} · rev. {selected.revision || '—'}
          </span>
        </div>

        <p className="text-xs text-muted-foreground">
          {isIso
            ? 'Vista isométrica (sin cotas de fabricación).'
            : 'Plano acotado (CAD).'}{' '}
          Al confirmar, se ligará para todas las órdenes de {customer} con «{pattern}».
        </p>

        <div className="max-h-[48vh] overflow-auto rounded-xl border border-border bg-muted p-2">
          {previewBusy && (
            <p role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Cargando primera página…
            </p>
          )}
          {previewError && <p role="alert" className="p-4 text-sm text-destructive">{previewError}</p>}
          {previewBytes && !previewBusy && !previewError && (
            <Suspense
              fallback={
                <p role="status" className="py-12 text-center text-sm text-muted-foreground">
                  Preparando visor…
                </p>
              }
            >
              <PdfPageCanvas
                pdfBytes={previewBytes}
                pageNumber={1}
                maxWidth={1400}
                maxHeight={1800}
                ariaLabel={`Vista previa de ${selected.partNumber}`}
                onError={(msg) => setPreviewError(msg)}
              />
            </Suspense>
          )}
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(() =>
                savePartAlias({
                  pattern,
                  partNumber: selected.partNumber,
                  drawingId: selected.drawingId,
                  customer,
                }),
              )
            }
          >
            {busy ? <Loader2 className="animate-spin" /> : <Check />}
            {busy ? 'Guardando…' : 'Confirmar este plano'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 overflow-y-auto p-4 pt-0">
      <p className="text-sm text-muted-foreground">
        {resolution.kind === 'ambiguous'
          ? 'Hay más de un plano posible para esta partida. Selecciona uno para previsualizarlo y confirmar.'
          : resolution.kind === 'match'
            ? `Plano actual: ${resolution.view.partNumber} (rev. ${resolution.view.revision || '—'}). Elige otro para previsualizarlo, sube un PDF o desliga la partida.`
            : 'No hay plano ligado para esta partida. Elige uno de la biblioteca para previsualizarlo o sube el PDF.'}
      </p>
      <p className="break-words text-sm font-medium text-foreground">{line.line.name}</p>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={mode === 'pick' ? 'default' : 'secondary'} onClick={() => setMode('pick')}>
          Elegir plano
        </Button>
        <Button size="sm" variant={mode === 'upload' ? 'default' : 'secondary'} onClick={() => setMode('upload')}>
          Subir plano
        </Button>

        {manualAliasId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => deletePartAlias(manualAliasId))}
            className="ml-auto"
          >
            <RotateCcw />
            Quitar vínculo manual
          </Button>
        )}

        {unlinkedAliasId && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => deletePartAlias(unlinkedAliasId))}
            className="ml-auto"
          >
            <RotateCcw />
            Restaurar detección automática
          </Button>
        )}

        {resolution.kind === 'match' && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(() =>
                savePartAlias({
                  pattern,
                  partNumber: 'SIN_PLANO',
                  drawingId: '',
                  customer,
                  allowEmptyDrawing: true,
                }),
              )
            }
            className={manualAliasId ? '' : 'ml-auto'}
          >
            <Link2Off />
            Marcar sin plano
          </Button>
        )}
      </div>

      {mode === 'pick' ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Buscar por número de parte o descripción"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="flex-1"
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={showIsos}
                onChange={(e) => setShowIsos(e.target.checked)}
                className="size-4"
              />
              Incluir vistas isométricas
            </label>
          </div>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {results.length === 0 && <li className="p-3 text-sm text-muted-foreground">Sin resultados.</li>}
            {results.map((v) => {
              const iso = isIsoDrawingView(v);
              return (
                <li key={v.drawingId}>
                  <button
                    type="button"
                    disabled={busy || !v.pdfUrl}
                    onClick={() => void inspectCandidate(v)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-data font-semibold text-foreground">{v.partNumber}</span>
                        <span className="text-xs text-muted-foreground">rev. {v.revision || '—'}</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          {iso ? 'Vista isométrica' : 'Plano acotado'}
                        </span>
                      </div>
                      {v.description && <span className="block truncate text-xs text-muted-foreground">{v.description}</span>}
                      {!v.pdfUrl && <span className="block text-xs text-destructive">Sin PDF disponible</span>}
                    </div>
                    {v.pdfUrl && <Eye className="size-4 shrink-0 text-muted-foreground" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-sm text-muted-foreground">Archivo PDF</span>
            <Input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-sm text-muted-foreground">Número de parte</span>
              <Input value={partNumber} onChange={(e) => setPartNumber(e.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-sm text-muted-foreground">Revisión</span>
              <Input value={revision} onChange={(e) => setRevision(e.target.value)} />
            </label>
          </div>
          {check && !check.ok && <p className="text-sm text-destructive">{check.error}</p>}
          <div className="flex justify-end">
            <Button
              disabled={busy || !file || !check?.ok}
              onClick={() =>
                file &&
                void run(() =>
                  uploadDrawing({
                    customer,
                    file,
                    partNumber,
                    revision,
                    description: line.line.name,
                    aliasPattern: pattern,
                  }),
                )
              }
            >
              {busy ? 'Subiendo…' : 'Subir y ligar'}
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end"><Button variant="ghost" onClick={onClose} disabled={busy}>Cerrar</Button></div>
    </div>
  );
}

export default function ToolCribDrawingPicker(props: Props) {
  const isMobile = useMobile();
  const [hasPreview, setHasPreview] = useState(false);
  const title = `Plano de la partida · ${props.line.order.name}`;
  const onOpenChange = (open: boolean) => { if (!open) props.onClose(); };
  if (isMobile) {
    return (
      <Drawer open={props.open} onOpenChange={onOpenChange}>
        <DrawerContent className="z-[70] flex max-h-[92svh] flex-col rounded-t-2xl border-border bg-popover">
          <DrawerHeader className="text-left"><DrawerTitle className="text-base">{title}</DrawerTitle></DrawerHeader>
          <PickerContent {...props} onPreviewChange={setHasPreview} />
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 ${hasPreview ? 'sm:max-w-2xl' : 'max-w-lg'}`}
      >
        <DialogHeader className="p-4 pr-16"><DialogTitle>{title}</DialogTitle></DialogHeader>
        <PickerContent {...props} onPreviewChange={setHasPreview} />
      </DialogContent>
    </Dialog>
  );
}
