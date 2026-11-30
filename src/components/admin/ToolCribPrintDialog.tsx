/** Diálogo para configurar, previsualizar e imprimir planos estampados (individuales o en par/juego) de Tool Crib. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { AlertCircle, Eye, Files, Loader2, Printer } from 'lucide-react';
import { auth } from '../../firebase';
import { useMobile } from '../../hooks/useMobile';
import { useUserSettings } from '../../hooks/useUserSettings';
import { extractOrderNoteMeta } from '../../services/orderNoteParser';
import {
  buildPrintPdf,
  cleanFilename,
  openPdfForPrint,
  type PlanoOtMask,
  type PlanoOtStamp,
} from '../../services/planoOt';
import type { ToolCribLine } from '../../services/toolCrib';
import { recordPrintLog } from '../../services/toolCribLibrary';
import type { DrawingView } from '../../services/toolCribMatching';
import { formatPrintedLabel, type PrintState } from '../../services/toolCribPrint';
import {
  buildSeparatePairJobs,
  buildUnifiedPairItems,
  fetchPdfBytes,
  runPrint,
  validatePrintInput,
  type PairPrintPiece,
  type SeparatePairPrintJob,
} from '../../services/toolCribPrintRun';
import { baseQuantityFactor, type CompanionInfo, type ToolCribSet } from '../../services/toolCribSets';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '../ui/drawer';
import { Input } from '../ui/input';
import type { PreviewDocument } from './PlanoOtPreview';

const PlanoOtPreview = lazy(() =>
  import('./PlanoOtPreview').then((module) => ({ default: module.PlanoOtPreview })),
);

interface Props {
  line: ToolCribLine;
  view: DrawingView;
  companions: readonly CompanionInfo[];
  sets: readonly ToolCribSet[];
  state: PrintState;
  open: boolean;
  onClose: () => void;
  /** Se llama tras imprimir y registrar, para refrescar la columna Impreso. */
  onPrinted: () => void;
}

type Step = 'form' | 'preview' | 'pending';
type JuegoMode = 'unificado' | 'separadas';

function PrintContent({
  line,
  view,
  companions,
  sets,
  state,
  onClose,
  onPrinted,
  onStepChange,
}: Omit<Props, 'open'> & { onStepChange: (step: Step) => void }) {
  const account = useUserSettings();
  const [cantidad, setCantidad] = useState(String(line.missing > 0 ? line.missing : line.line.qty));
  const [copies, setCopies] = useState(account.settings.print.copies);
  const [withTicket, setWithTicket] = useState(account.settings.print.boardTicket);
  const [notas, setNotas] = useState('');
  const [includeCompanions, setIncludeCompanions] = useState(true);
  const [juegoMode, setJuegoMode] = useState<JuegoMode>('unificado');

  const [step, setStep] = useState<Step>('form');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedDocs, setLoadedDocs] = useState<PreviewDocument[]>([]);
  const [masksByDrawingId, setMasksByDrawingId] = useState<Record<string, PlanoOtMask | null>>({});
  const [skipMask, setSkipMask] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [pendingJobs, setPendingJobs] = useState<{ job: SeparatePairPrintJob; printed: boolean }[] | null>(null);

  const pdfCacheRef = useRef<Map<string, Uint8Array>>(new Map());
  const generationRef = useRef(0);

  useEffect(() => {
    onStepChange(step);
  }, [step, onStepChange]);

  const printableCompanions = useMemo(
    () => companions.filter((c) => Boolean(c.view.pdfUrl)),
    [companions],
  );
  const missingPdfCompanions = useMemo(
    () => companions.filter((c) => !c.view.pdfUrl),
    [companions],
  );
  const isSetActive = includeCompanions && printableCompanions.length > 0;
  const isPairBadge = companions.length === 1 && companions[0].type === 'pair';

  const pieces = useMemo<PairPrintPiece[]>(() => {
    const basePiece: PairPrintPiece = {
      view,
      line,
      cantidadPorJuego: baseQuantityFactor(view.partNumber, sets),
    };
    if (!isSetActive) return [basePiece];
    return [
      basePiece,
      ...printableCompanions.map((c) => ({
        view: c.view,
        line,
        companionLabel: c.label,
        cantidadPorJuego: c.cantidadPorJuego,
      })),
    ];
  }, [view, line, sets, isSetActive, printableCompanions]);

  const reprint = state.kind === 'printed';
  const check = validatePrintInput({ cantidad, copies });
  const poNumber = extractOrderNoteMeta(line.order).poNumber;
  const hasAnyMask = loadedDocs.some((doc) => Boolean(masksByDrawingId[doc.drawingId]));

  const buildBaseStamp = useCallback(
    (qty: number): PlanoOtStamp => ({
      soNumber: line.order.name,
      cantidad: String(qty),
      fecha: format(new Date(), 'dd/MM/yyyy'),
      poNumber: poNumber ?? '',
      notas: notas.trim() || undefined,
      partNumber: view.partNumber,
      customer: line.order.partner_name,
      piezaDescripcion: line.line.name,
      mode: withTicket ? 'both' : 'blueprint',
    }),
    [line.order.name, line.order.partner_name, line.line.name, poNumber, notas, view.partNumber, withTicket],
  );

  const fetchCachedPdf = useCallback(async (url: string): Promise<Uint8Array> => {
    const cached = pdfCacheRef.current.get(url);
    if (cached) return cached;
    const bytes = await fetchPdfBytes(url);
    pdfCacheRef.current.set(url, bytes);
    return bytes;
  }, []);

  const fetchFromLoaded = useCallback(
    async (url: string): Promise<Uint8Array> => {
      const target = pieces.find((p) => p.view.pdfUrl === url);
      const doc = target ? loadedDocs.find((d) => d.drawingId === target.view.drawingId) : undefined;
      if (doc) return doc.pdfBytes;
      return fetchCachedPdf(url);
    },
    [pieces, loadedDocs, fetchCachedPdf],
  );

  const buildResultPdf = useCallback(async (): Promise<Uint8Array> => {
    if (!check.ok) throw new Error(check.error);
    const baseStamp = buildBaseStamp(check.cantidad);
    const items =
      pieces.length > 1 && juegoMode === 'separadas'
        ? buildSeparatePairJobs(pieces, baseStamp, check.cantidad, masksByDrawingId).map((j) => j.item)
        : buildUnifiedPairItems(pieces, baseStamp, check.cantidad, masksByDrawingId);

    const pdfItems = items.map((item) => {
      const doc = loadedDocs.find((d) => d.drawingId === item.view.drawingId);
      if (!doc) throw new Error(`Falta el PDF en memoria para ${item.view.partNumber}.`);
      return { pdfBytes: doc.pdfBytes, stamp: item.stamp, copies: 1 };
    });
    return buildPrintPdf(pdfItems);
  }, [check, buildBaseStamp, pieces, juegoMode, masksByDrawingId, loadedDocs]);

  async function enterPreview() {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    const gen = ++generationRef.current;
    setBusy(true);
    setError(null);
    try {
      const docs: PreviewDocument[] = [];
      for (const piece of pieces) {
        if (!piece.view.pdfUrl) continue;
        const pdfBytes = await fetchCachedPdf(piece.view.pdfUrl);
        if (generationRef.current !== gen) return;
        docs.push({
          drawingId: piece.view.drawingId,
          partNumber: piece.view.partNumber,
          label: piece.companionLabel,
          pdfBytes,
        });
      }
      if (docs.length === 0) throw new Error('Ninguno de los planos tiene un PDF accesible.');
      setLoadedDocs(docs);
      setSkipMask(false);
      setPreviewReady(false);
      setStep('preview');
    } catch (err) {
      if (generationRef.current === gen) {
        setError(err instanceof Error ? err.message : 'No se pudo cargar la vista previa del plano.');
      }
    } finally {
      if (generationRef.current === gen) setBusy(false);
    }
  }

  async function submitPrint() {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    if (!previewReady || (!hasAnyMask && !skipMask)) return;
    const gen = ++generationRef.current;
    setBusy(true);
    setError(null);

    try {
      const baseStamp = buildBaseStamp(check.cantidad);

      if (pieces.length > 1 && juegoMode === 'separadas') {
        const jobs = buildSeparatePairJobs(pieces, baseStamp, check.cantidad, masksByDrawingId);
        const first = jobs[0];
        await runPrint(
          {
            fetchPdf: fetchFromLoaded,
            build: buildPrintPdf,
            open: (bytes) => openPdfForPrint(bytes, `plano-${cleanFilename(first.piece.view.partNumber)}.pdf`),
            log: recordPrintLog,
          },
          { copies, items: [first.item] },
        );
        if (generationRef.current !== gen) return;
        setPendingJobs(jobs.map((job, idx) => ({ job, printed: idx === 0 })));
        setStep('pending');
        return;
      }

      const items = buildUnifiedPairItems(pieces, baseStamp, check.cantidad, masksByDrawingId);
      const filename =
        items.length > 1
          ? `plano-${cleanFilename(line.order.name)}-juego-${items.length}.pdf`
          : `plano-${cleanFilename(view.partNumber)}.pdf`;

      await runPrint(
        {
          fetchPdf: fetchFromLoaded,
          build: buildPrintPdf,
          open: (bytes) => openPdfForPrint(bytes, filename),
          log: recordPrintLog,
        },
        { copies, items },
      );
      if (generationRef.current !== gen) return;
      onPrinted();
      onClose();
    } catch (err) {
      onPrinted();
      if (generationRef.current === gen) {
        setError(err instanceof Error ? err.message : 'No se pudo imprimir el plano.');
      }
    } finally {
      if (generationRef.current === gen) setBusy(false);
    }
  }

  async function handlePrintPending(index: number) {
    if (!pendingJobs) return;
    const entry = pendingJobs[index];
    if (!entry) return;
    setBusy(true);
    setError(null);
    try {
      await runPrint(
        {
          fetchPdf: fetchFromLoaded,
          build: buildPrintPdf,
          open: (bytes) => openPdfForPrint(bytes, `plano-${cleanFilename(entry.job.piece.view.partNumber)}.pdf`),
          log: recordPrintLog,
        },
        { copies, items: [entry.job.item] },
      );
      setPendingJobs((prev) => prev && prev.map((item, idx) => (idx === index ? { ...item, printed: true } : item)));
    } catch (err) {
      onPrinted();
      setError(err instanceof Error ? err.message : 'No se pudo imprimir esta pieza.');
    } finally {
      setBusy(false);
    }
  }

  function finishPendingSet() {
    onPrinted();
    onClose();
  }

  if (step === 'pending' && pendingJobs) {
    return (
      <div className="space-y-4 overflow-y-auto p-4 pt-0">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Files className="size-4 text-primary" />
          Juego en OTs separadas ({pendingJobs.length} piezas)
        </p>
        <p className="text-xs text-muted-foreground">
          Ya se abrió la primera pieza. Imprime las piezas restantes del juego y al finalizar pulsa Terminar.
        </p>
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {pendingJobs.map((entry, index) => (
            <li key={`${entry.job.piece.view.drawingId}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="font-mono-data text-sm font-semibold text-foreground truncate">
                  {entry.job.piece.view.partNumber}
                  {entry.job.piece.companionLabel ? ` · ${entry.job.piece.companionLabel}` : ''}
                </p>
                <p className="font-mono-data text-xs text-muted-foreground">
                  {entry.job.item.stamp.cantidad} pzs · {copies} {copies === 1 ? 'copia' : 'copias'}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant={entry.printed ? 'outline' : 'default'}
                disabled={busy}
                onClick={() => void handlePrintPending(index)}
              >
                <Printer />
                {entry.printed ? 'Reimprimir' : 'Imprimir'}
              </Button>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end">
          <Button type="button" onClick={finishPendingSet} disabled={busy}>
            Terminar
          </Button>
        </div>
      </div>
    );
  }

  if (step === 'preview') {
    const resultKey = JSON.stringify({
      cantidad: check.ok ? check.cantidad : 0,
      copies,
      withTicket,
      notas,
      includeCompanions,
      juegoMode,
      masksByDrawingId,
    });

    return (
      <div className="space-y-4 overflow-y-auto p-4 pt-0">
        <Suspense
          fallback={
            <p role="status" className="py-8 text-center text-sm text-muted-foreground">
              Cargando vista previa…
            </p>
          }
        >
          <PlanoOtPreview
            documents={loadedDocs}
            masksByDrawingId={masksByDrawingId}
            onMaskChange={(drawingId, mask) => {
              setMasksByDrawingId((prev) => ({ ...prev, [drawingId]: mask }));
              setSkipMask(false);
            }}
            buildResultPdf={buildResultPdf}
            resultKey={resultKey}
            withTicket={withTicket}
            copies={copies}
            onReady={setPreviewReady}
          />
        </Suspense>

        {!hasAnyMask && (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={skipMask}
              onChange={(e) => setSkipMask(e.target.checked)}
              className="size-4"
            />
            {loadedDocs.length > 1
              ? 'Estos planos no necesitan ocultar una cantidad original.'
              : 'Este plano no necesita ocultar una cantidad original.'}
          </label>
        )}

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setStep('form');
              setPreviewReady(false);
              setError(null);
            }}
          >
            Volver a datos
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button
            type="button"
            onClick={() => void submitPrint()}
            disabled={busy || !previewReady || (!hasAnyMask && !skipMask)}
          >
            {busy ? <Loader2 className="animate-spin" /> : <Printer />}
            {busy
              ? 'Preparando…'
              : pieces.length > 1
                ? juegoMode === 'separadas'
                  ? `Imprimir ${pieces.length} OTs (una por pieza)`
                  : `Imprimir juego (${pieces.length} planos)`
                : reprint
                  ? 'Reimprimir'
                  : 'Imprimir'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 overflow-y-auto p-4 pt-0">
      {reprint && (
        <p className="rounded-xl border border-border bg-accent/30 px-3 py-2 text-sm text-foreground">
          {formatPrintedLabel(state, auth.currentUser?.uid ?? null)}. ¿Reimprimir? Se registrará otra impresión.
        </p>
      )}

      {companions.length > 0 && (
        <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/10 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
              <Files className="size-4" />
              {isPairBadge
                ? 'Par de planos detectado (2 planos)'
                : `Juego de planos detectado (${companions.length + 1} planos)`}
            </span>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={includeCompanions}
                onChange={(e) => setIncludeCompanions(e.target.checked)}
                disabled={busy}
                className="size-4"
              />
              Imprimir juego completo
            </label>
          </div>

          <p className="font-mono-data text-xs text-foreground">
            Base: <strong>{view.partNumber}</strong>
            {baseQuantityFactor(view.partNumber, sets) > 1 ? ` (×${baseQuantityFactor(view.partNumber, sets)})` : ''}
            {' · '}
            Incluye:{' '}
            {companions
              .map((c) => `${c.view.partNumber} (${c.label}${c.cantidadPorJuego > 1 ? ` · ×${c.cantidadPorJuego}` : ''})`)
              .join(', ')}
          </p>

          {missingPdfCompanions.length > 0 && (
            <p className="flex items-center gap-1.5 text-xs text-destructive">
              <AlertCircle className="size-3.5 shrink-0" />
              Sin PDF disponible para: {missingPdfCompanions.map((c) => c.view.partNumber).join(', ')} (se omitirán).
            </p>
          )}

          {isSetActive && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs text-muted-foreground">Salida del juego:</span>
              {(['unificado', 'separadas'] as const).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={juegoMode === mode ? 'default' : 'outline'}
                  aria-pressed={juegoMode === mode}
                  onClick={() => setJuegoMode(mode)}
                  disabled={busy}
                  className="h-7 text-xs"
                >
                  {mode === 'unificado' ? 'Un solo PDF' : 'Una OT por pieza'}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">SO</dt>
        <dd className="font-mono-data font-semibold">{line.order.name}</dd>
        <dt className="text-muted-foreground">PO</dt>
        <dd className="font-mono-data">{poNumber || 'Sin PO'}</dd>
        <dt className="text-muted-foreground">Plano</dt>
        <dd className="font-mono-data">{view.partNumber} · rev. {view.revision || '—'}</dd>
      </dl>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-sm text-muted-foreground">
            {isSetActive ? 'Cantidad de juegos' : 'Cantidad'}
          </span>
          <Input inputMode="numeric" value={cantidad} onChange={(e) => setCantidad(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="text-sm text-muted-foreground">Copias (1 a 5)</span>
          <Input type="number" min={1} max={5} value={copies} onChange={(e) => setCopies(Number(e.target.value))} />
        </label>
      </div>

      <label className="block space-y-1">
        <span className="text-sm text-muted-foreground">Notas (opcional, aparecen en el plano)</span>
        <Input
          value={notas}
          onChange={(e) => setNotas(e.target.value)}
          placeholder="Ej. Cuidado con el acabado"
          disabled={busy}
        />
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={withTicket} onChange={(e) => setWithTicket(e.target.checked)} className="size-4" />
        Incluir ficha de pizarrón
      </label>

      {(error || !check.ok) && (
        <p role="alert" className="text-sm text-destructive">{error ?? (check.ok ? '' : check.error)}</p>
      )}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
        <Button type="button" onClick={() => void enterPreview()} disabled={busy || !check.ok}>
          {busy ? <Loader2 className="animate-spin" /> : <Eye />}
          {busy ? 'Cargando plano…' : 'Vista previa'}
        </Button>
      </div>
    </div>
  );
}

export default function ToolCribPrintDialog(props: Props) {
  const isMobile = useMobile();
  const [step, setStep] = useState<Step>('form');
  const title = `Imprimir plano · ${props.line.order.name}`;
  const onOpenChange = (open: boolean) => {
    if (!open) {
      if (step === 'pending') props.onPrinted();
      props.onClose();
    }
  };

  if (isMobile) {
    return (
      <Drawer open={props.open} onOpenChange={onOpenChange}>
        <DrawerContent className="z-[70] flex max-h-[92svh] flex-col rounded-t-2xl border-border bg-popover">
          <DrawerHeader className="text-left"><DrawerTitle className="text-base">{title}</DrawerTitle></DrawerHeader>
          <PrintContent {...props} onStepChange={setStep} />
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Dialog open={props.open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 ${step === 'preview' ? 'sm:max-w-4xl' : 'max-w-lg'}`}
      >
        <DialogHeader className="p-4 pr-16"><DialogTitle>{title}</DialogTitle></DialogHeader>
        <PrintContent {...props} onStepChange={setStep} />
      </DialogContent>
    </Dialog>
  );
}
