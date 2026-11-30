/** Diálogo para configurar, previsualizar e imprimir planos estampados (individuales o en par/juego) de Tool Crib. */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { AlertCircle, AlertTriangle, ArrowLeftRight, Eye, Files, Loader2, Printer } from 'lucide-react';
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
import { recordPrintLog, saveDrawingDefaultMasks, savePartAlias } from '../../services/toolCribLibrary';
import { findIsoSibling, type DrawingResolution, type DrawingView } from '../../services/toolCribMatching';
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
import { baseQuantityFactor, type ToolCribSet } from '../../services/toolCribSets';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '../ui/drawer';
import { Input } from '../ui/input';
import type { PreviewDocument } from './PlanoOtPreview';

const PlanoOtPreview = lazy(() =>
  import('./PlanoOtPreview').then((module) => ({ default: module.PlanoOtPreview })),
);

type MatchResolution = Extract<DrawingResolution, { kind: 'match' }>;

interface Props {
  line: ToolCribLine;
  resolution: MatchResolution;
  library: readonly DrawingView[];
  sets: readonly ToolCribSet[];
  state: PrintState;
  open: boolean;
  onClose: () => void;
  /** Se llama tras imprimir y registrar, para refrescar la columna Impreso. */
  onPrinted: () => void;
  /** Abre el selector para cambiar o desligar el plano ligado. */
  onChangeDrawing: () => void;
  /** Refresca biblioteca/alias tras actualizar enlace o guardar recuadros predeterminados. */
  onLibraryChanged: () => Promise<void> | void;
}

type Step = 'form' | 'preview' | 'pending';
type JuegoMode = 'unificado' | 'separadas';

const MATCH_VIA_LABEL: Record<'alias' | 'exact' | 'fuzzy', string> = {
  alias: 'Vínculo manual',
  exact: 'Coincidencia exacta',
  fuzzy: 'Coincidencia aproximada',
};

function PrintContent({
  line,
  resolution,
  library,
  sets,
  state,
  onClose,
  onPrinted,
  onChangeDrawing,
  onLibraryChanged,
  onStepChange,
}: Omit<Props, 'open'> & { onStepChange: (step: Step) => void }) {
  const { view, isoView, isIsoOnly, companions, via, aliasId, upgradedFromIsoAlias } = resolution;
  const account = useUserSettings();
  const [cantidad, setCantidad] = useState(String(line.missing > 0 ? line.missing : line.line.qty));
  const [copies, setCopies] = useState(account.settings.print.copies);
  const [withTicket, setWithTicket] = useState(account.settings.print.boardTicket);
  const [notas, setNotas] = useState('');
  const [includeCompanions, setIncludeCompanions] = useState(true);
  const [juegoMode, setJuegoMode] = useState<JuegoMode>('unificado');

  const [step, setStep] = useState<Step>('form');
  const [busy, setBusy] = useState(false);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [fixingAlias, setFixingAlias] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [loadedDocs, setLoadedDocs] = useState<PreviewDocument[]>([]);
  const [isoBytesByDrawingId, setIsoBytesByDrawingId] = useState<Record<string, Uint8Array | null>>({});

  const [savedCountsByDrawingId, setSavedCountsByDrawingId] = useState<Record<string, number>>(() => {
    const out: Record<string, number> = { [view.drawingId]: view.defaultMasks?.length ?? 0 };
    for (const c of companions) out[c.view.drawingId] = c.view.defaultMasks?.length ?? 0;
    return out;
  });
  const [masksByDrawingId, setMasksByDrawingId] = useState<Record<string, PlanoOtMask[]>>(() => {
    const out: Record<string, PlanoOtMask[]> = {
      [view.drawingId]: [...(view.defaultMasks ?? [])],
    };
    for (const c of companions) {
      out[c.view.drawingId] = [...(c.view.defaultMasks ?? [])];
    }
    return out;
  });

  const [skipMask, setSkipMask] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [pendingJobs, setPendingJobs] = useState<{ job: SeparatePairPrintJob; printed: boolean }[] | null>(null);

  const pdfCacheRef = useRef<Map<string, Uint8Array>>(new Map());
  const generationRef = useRef(0);

  useEffect(() => {
    onStepChange(step);
  }, [step, onStepChange]);

  const sameCustomerViews = useMemo(
    () => library.filter((v) => v.customer === view.customer),
    [library, view.customer],
  );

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
      isoView,
      line,
      cantidadPorJuego: baseQuantityFactor(view.partNumber, sets),
      matchVia: via,
    };
    if (!isSetActive) return [basePiece];
    return [
      basePiece,
      ...printableCompanions.map((c) => ({
        view: c.view,
        isoView: findIsoSibling(c.view, sameCustomerViews),
        line,
        companionLabel: c.label,
        cantidadPorJuego: c.cantidadPorJuego,
        matchVia: via,
      })),
    ];
  }, [view, isoView, line, sets, via, isSetActive, printableCompanions, sameCustomerViews]);

  const reprint = state.kind === 'printed' || state.kind === 'printed-iso';
  const check = validatePrintInput({ cantidad, copies });
  const poNumber = extractOrderNoteMeta(line.order).poNumber;
  const hasAnyMask = loadedDocs.some((doc) => (masksByDrawingId[doc.drawingId]?.length ?? 0) > 0);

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
        ? buildSeparatePairJobs(pieces, baseStamp, check.cantidad, masksByDrawingId, isoBytesByDrawingId).map((j) => j.item)
        : buildUnifiedPairItems(pieces, baseStamp, check.cantidad, masksByDrawingId, isoBytesByDrawingId);

    const pdfItems = items.map((item) => {
      const doc = loadedDocs.find((d) => d.drawingId === item.view.drawingId);
      if (!doc) throw new Error(`Falta el PDF en memoria para ${item.view.partNumber}.`);
      return { pdfBytes: doc.pdfBytes, stamp: item.stamp, copies: 1 };
    });
    return buildPrintPdf(pdfItems);
  }, [check, buildBaseStamp, pieces, juegoMode, masksByDrawingId, isoBytesByDrawingId, loadedDocs]);

  async function enterPreview() {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    const gen = ++generationRef.current;
    setBusy(true);
    setError(null);
    setStatusNote(null);
    try {
      const docs: PreviewDocument[] = [];
      for (const piece of pieces) {
        if (!piece.view.pdfUrl) continue;
        const pdfBytes = await fetchCachedPdf(piece.view.pdfUrl);
        if (generationRef.current !== gen) return;
        docs.push({
          drawingId: piece.view.drawingId,
          partNumber: piece.view.partNumber,
          revision: piece.view.revision,
          label: piece.companionLabel,
          pdfBytes,
        });
      }
      if (docs.length === 0) throw new Error('Ninguno de los planos tiene un PDF accesible.');

      const nextIsoBytes: Record<string, Uint8Array | null> = {};
      if (withTicket) {
        const isoTargets = new Map<string, DrawingView>();
        for (let i = 0; i < pieces.length; i++) {
          const p = pieces[i];
          if (i > 0 && juegoMode === 'unificado') continue;
          if (p.isoView?.pdfUrl) isoTargets.set(p.isoView.drawingId, p.isoView);
        }
        const entries = [...isoTargets.values()];
        const settled = await Promise.allSettled(
          entries.map(async (iso) => ({
            id: iso.drawingId,
            bytes: await fetchCachedPdf(iso.pdfUrl ?? ''),
          })),
        );
        if (generationRef.current !== gen) return;
        let isoFailed = false;
        for (const res of settled) {
          if (res.status === 'fulfilled') nextIsoBytes[res.value.id] = res.value.bytes;
          else isoFailed = true;
        }
        if (isoFailed) {
          setStatusNote('No se pudo cargar la vista isométrica; la ficha se imprimirá sin imagen.');
        }
      }

      setLoadedDocs(docs);
      setIsoBytesByDrawingId(nextIsoBytes);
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

  async function handleUpdateLegacyIsoAlias() {
    if (!aliasId) return;
    setFixingAlias(true);
    setError(null);
    try {
      await savePartAlias({
        pattern: line.partNumber ?? line.line.name,
        partNumber: view.partNumber,
        drawingId: view.drawingId,
        customer: view.customer,
      });
      await onLibraryChanged();
      setStatusNote('Enlace actualizado al plano acotado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el enlace.');
    } finally {
      setFixingAlias(false);
    }
  }

  async function handleSaveDefaults(drawingId: string) {
    setSavingDefaults(true);
    setError(null);
    setStatusNote(null);
    try {
      const current = masksByDrawingId[drawingId] ?? [];
      await saveDrawingDefaultMasks(drawingId, current);
      setSavedCountsByDrawingId((prev) => ({ ...prev, [drawingId]: current.length }));
      setStatusNote(
        current.length > 0
          ? `Se guardaron ${current.length} recuadros como predeterminados para esta revisión.`
          : 'Se limpiaron los recuadros predeterminados de esta revisión.',
      );
      await onLibraryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los recuadros.');
    } finally {
      setSavingDefaults(false);
    }
  }

  function handleResetDefaults(drawingId: string) {
    const sourceView = drawingId === view.drawingId
      ? view
      : companions.find((c) => c.view.drawingId === drawingId)?.view;
    setMasksByDrawingId((prev) => ({ ...prev, [drawingId]: [...(sourceView?.defaultMasks ?? [])] }));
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
        const jobs = buildSeparatePairJobs(pieces, baseStamp, check.cantidad, masksByDrawingId, isoBytesByDrawingId);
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

      const items = buildUnifiedPairItems(pieces, baseStamp, check.cantidad, masksByDrawingId, isoBytesByDrawingId);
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
                <p className="truncate font-mono-data text-sm font-semibold text-foreground">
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
    const isoReadyFlags = Object.fromEntries(
      pieces.map((p) => [
        p.view.drawingId,
        Boolean(p.isoView && isoBytesByDrawingId[p.isoView.drawingId]),
      ]),
    );
    const resultKey = JSON.stringify({
      cantidad: check.ok ? check.cantidad : 0,
      copies,
      withTicket,
      notas,
      includeCompanions,
      juegoMode,
      masksByDrawingId,
      isoReadyFlags,
    });

    return (
      <div className="space-y-4 overflow-y-auto p-4 pt-0">
        {isIsoOnly && (
          <p role="alert" className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
            <AlertTriangle className="size-4 shrink-0 text-warning" />
            Solo existe vista isométrica (sin plano acotado con cotas de fabricación).
          </p>
        )}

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
            savedDefaultsCountByDrawingId={savedCountsByDrawingId}
            onMasksChange={(drawingId, next) => {
              setMasksByDrawingId((prev) => ({ ...prev, [drawingId]: next }));
              setSkipMask(false);
            }}
            onSaveDefaults={handleSaveDefaults}
            onResetDefaults={handleResetDefaults}
            savingDefaults={savingDefaults}
            buildResultPdf={buildResultPdf}
            resultKey={resultKey}
            withTicket={withTicket}
            copies={copies}
            onReady={setPreviewReady}
          />
        </Suspense>

        {statusNote && <p role="status" className="text-xs text-muted-foreground">{statusNote}</p>}

        {!hasAnyMask && (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={skipMask}
              onChange={(e) => setSkipMask(e.target.checked)}
              className="size-4"
            />
            {loadedDocs.length > 1
              ? 'Estos planos no necesitan ocultar datos existentes.'
              : 'Este plano no necesita ocultar datos existentes.'}
          </label>
        )}

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onChangeDrawing}
            className="mr-auto"
          >
            <ArrowLeftRight />
            Cambiar plano
          </Button>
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
          {formatPrintedLabel(state, auth.currentUser?.uid ?? null)}.{' '}
          {state.kind === 'printed-iso'
            ? 'Ahora existe un plano acotado disponible para imprimir.'
            : '¿Reimprimir? Se registrará otra impresión.'}
        </p>
      )}

      {isIsoOnly && (
        <p role="alert" className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          Esta pieza solo tiene vista isométrica en el catálogo (sin plano acotado).
        </p>
      )}

      {upgradedFromIsoAlias && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
          <span>El vínculo manual apuntaba a la vista isométrica; se imprimirá el plano acotado {view.partNumber}.</span>
          {aliasId && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={fixingAlias || busy}
              onClick={() => void handleUpdateLegacyIsoAlias()}
              className="h-7 text-xs"
            >
              {fixingAlias ? 'Actualizando…' : 'Actualizar enlace al CAD'}
            </Button>
          )}
        </div>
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
        <dd className="flex flex-wrap items-center gap-2">
          <span className="font-mono-data">{view.partNumber} · rev. {view.revision || '—'}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {MATCH_VIA_LABEL[via]}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={onChangeDrawing} className="h-7 px-2 text-xs">
            <ArrowLeftRight className="size-3.5" />
            Cambiar plano
          </Button>
        </dd>
        {withTicket && (
          <>
            <dt className="text-muted-foreground">Ficha pizarrón</dt>
            <dd className="text-xs text-foreground">
              {isoView?.pdfUrl
                ? `Incluirá vista isométrica (${isoView.partNumber})`
                : 'Sin isométrica disponible (saldrá recuadro vacío)'}
            </dd>
          </>
        )}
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

      {statusNote && <p role="status" className="text-xs text-muted-foreground">{statusNote}</p>}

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
