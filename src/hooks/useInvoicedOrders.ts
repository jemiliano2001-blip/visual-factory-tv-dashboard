import { useInfiniteQuery } from '@tanstack/react-query';
import { searchInvoicedOrders } from '../services/odoo';

/** Sin polling: cada búsqueda cuesta varias consultas a Odoo. */
export function useInvoicedOrders(q: string) {
  return useInfiniteQuery({
    queryKey: ['invoicedOrders', q],
    queryFn: ({ pageParam }) => searchInvoicedOrders(q, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.reduce((sum, p) => sum + p.orders.length, 0) : undefined),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
