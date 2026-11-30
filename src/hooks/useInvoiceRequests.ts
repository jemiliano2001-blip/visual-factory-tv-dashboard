/**
 * src/hooks/useInvoiceRequests.ts
 * Estado compartido de las solicitudes de factura/remisión (React Query).
 * Las mutaciones escriben el estado devuelto por el servidor en la caché.
 */
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchDoneHistory, fetchInvoiceRequests, markInvoiceRequestDoneRemote, submitInvoiceRequests, type InvoiceRequestsView,
} from '../services/invoiceRequests';
import type { InvoiceRequestsState, RequestDraft } from '../../shared/invoiceRequests';

export const INVOICE_REQUESTS_KEY = ['invoiceRequests'] as const;

/** Las mutaciones devuelven el estado sin avance: se conserva el último hasta el siguiente GET. */
const keepProgress = (state: InvoiceRequestsState) => (old: InvoiceRequestsView | undefined): InvoiceRequestsView =>
  ({ ...state, progress: old?.progress });

export function useInvoiceRequests(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: INVOICE_REQUESTS_KEY,
    queryFn: fetchInvoiceRequests,
    refetchInterval: 60_000,
    enabled: options.enabled ?? true,
    retry: 1,
  });
}

/** Historial de hechas (documento + archivo); la búsqueda se resuelve en el servidor. */
export function useDoneHistory(params: { q: string; type: string; enabled: boolean }) {
  return useInfiniteQuery({
    queryKey: [...INVOICE_REQUESTS_KEY, 'history', params.q, params.type],
    queryFn: ({ pageParam }) => fetchDoneHistory({ q: params.q, type: params.type, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, p) => sum + p.requests.length, 0);
      return last.requests.length > 0 && loaded < last.total ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
    enabled: params.enabled,
    retry: 1,
  });
}

export function useSubmitInvoiceRequests() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (drafts: RequestDraft[]) => submitInvoiceRequests(drafts),
    onSuccess: result => {
      queryClient.setQueryData(INVOICE_REQUESTS_KEY, keepProgress(result.state));
      void queryClient.invalidateQueries({ queryKey: INVOICE_REQUESTS_KEY });
    },
  });
}

export function useMarkInvoiceRequestDone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: markInvoiceRequestDoneRemote,
    onSuccess: state => {
      queryClient.setQueryData(INVOICE_REQUESTS_KEY, keepProgress(state));
      void queryClient.invalidateQueries({ queryKey: INVOICE_REQUESTS_KEY });
    },
  });
}
