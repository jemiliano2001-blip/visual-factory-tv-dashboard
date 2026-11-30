/**
 * Renderizador compartido de una página PDF en `<canvas>` usando `pdfjs-dist`.
 * Importa `pdfjs-dist` de forma dinámica y copia los bytes (`.slice()`) para no
 * transferir ni invalidar el `Uint8Array` del llamador.
 */
import { useEffect, useRef, useState } from 'react';

interface Props {
  pdfBytes: Uint8Array;
  pageNumber?: number;
  maxWidth?: number;
  maxHeight?: number;
  ariaLabel: string;
  className?: string;
  onLoaded?: (info: { numPages: number }) => void;
  onReadyChange?: (ready: boolean) => void;
  onError?: (message: string) => void;
}

export function PdfPageCanvas({
  pdfBytes,
  pageNumber = 1,
  maxWidth = 2400,
  maxHeight = 3200,
  ariaLabel,
  className = 'block h-auto w-full',
  onLoaded,
  onReadyChange,
  onError,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onReadyRef = useRef(onReadyChange);
  onReadyRef.current = onReadyChange;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let loading: { destroy: () => Promise<void> } | undefined;
    let render: { cancel: () => void } | undefined;

    setReady(false);
    onReadyRef.current?.(false);

    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.mjs',
          import.meta.url,
        ).toString();

        const task = pdfjs.getDocument({ data: pdfBytes.slice(), wasmUrl: '/pdfjs-wasm/' });
        loading = task;
        const pdf = await task.promise;
        if (cancelled) return;

        onLoadedRef.current?.({ numPages: pdf.numPages });
        const targetPage = Math.min(Math.max(1, pageNumber), pdf.numPages);
        const page = await pdf.getPage(targetPage);
        if (cancelled) return;

        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: Math.min(maxWidth / base.width, maxHeight / base.height),
        });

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
        onReadyRef.current?.(true);
      } catch (err) {
        if (!cancelled) {
          onErrorRef.current?.(err instanceof Error ? err.message : 'No fue posible preparar la vista previa.');
        }
      } finally {
        if (loading) void loading.destroy().catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      render?.cancel();
      if (loading) void loading.destroy().catch(() => {});
    };
  }, [pdfBytes, pageNumber, maxWidth, maxHeight]);

  return (
    <canvas
      ref={canvasRef}
      className={ready ? className : 'hidden'}
      style={{ backgroundColor: '#ffffff' }}
      aria-label={ariaLabel}
      role="img"
    />
  );
}
