import { buildOrderSearchDomain } from './orderQuery';
import { commitmentFromNote } from './deliveryTerm';

export interface OdooClientLogger {
  warn(message: string): void;
}

export interface OdooClientConfig {
  url: string;
  db: string;
  username: string;
  password: string;
  /** Espera base antes de reintentar una lectura (ms); backoff exponencial + hasta 250 de jitter. */
  retryDelayMs?: number;
  /** Número máximo de reintentos para lecturas ante fallos transitorios (default 2). */
  maxRetries?: number;
  /** Logger estructurado opcional; por defecto console. */
  logger?: OdooClientLogger;
  /** Fallos transitorios consecutivos antes de abrir circuit breaker (default 5). */
  circuitBreakerThreshold?: number;
  /** Tiempo de enfriamiento con circuito abierto en ms (default 30_000). */
  circuitBreakerCooldownMs?: number;
}

interface OdooSession {
  uid: number;
  sessionId: string;
}

class OdooSessionExpiredError extends Error {}
/** Fallo pasajero (5xx o red caída): una lectura puede reintentarse una vez. */
class OdooTransientError extends Error {}

/** Solo métodos de lectura se reintentan; una escritura repetida podría duplicarse. */
const READ_METHODS = new Set(['read', 'search', 'search_read', 'search_count', 'fields_get', 'name_search']);

interface RawLine {
  id: number;
  name: string;
  display_type: string | false;
  product_uom_qty: number;
  product_uom: [number, string] | false;
  /** Cantidad ya facturada (solo lectura); puede faltar o venir mal. */
  qty_invoiced?: unknown;
}

interface RawOrder {
  id: number;
  name: string;
  client_order_ref?: string | false;
  origin?: string | false;
  requisitor?: string | false;
  partner_id: [number, string] | false;
  date_order: string;
  commitment_date: string | false;
  invoice_status: string;
  currency_id: [number, string] | false;
  order_line: number[];
  state: string;
  user_id: [number, string] | false;
  note: string | false;
}

interface RawPicking {
  name: string;
  origin: string | false;
  state: string;
  date_done: string | false;
}

interface RawMove {
  id: number;
  sale_line_id: [number, string] | false;
  quantity_done: number;
  product_uom: [number, string] | false;
  origin_returned_move_id: [number, string] | false;
}

interface RawUom {
  id: number;
  factor: number;
  category_id: [number, string];
}

export interface NormalizedInvoiceableOrder {
  id: number;
  name: string;
  customer_reference: string | null;
  purchase_order: string | null;
  requisitor: string | null;
  partner_name: string;
  main_product: string;
  date_order: string;
  commitment_date: string | null;
  invoice_status: string;
  currency: string;
  qty_total: number;
  qty_delivered: number;
  state: string;
  salesperson: string | null;
  note: string | null;
  lines_count: number;
  lines: Array<{ id: number; name: string; qty: number; delivered: number; invoiced: number; unit: string }>;
  deliveries: Array<{ name: string; state: string; date_done: string | null }>;
  delivery_times: string | null;
  show_in_dashboard: boolean;
  /** Solo en la búsqueda de facturadas; ausente si Odoo no dejó leerlas. */
  invoices?: Array<{ name: string; state: string; date: string | null }>;
}

export interface OdooOrderMeta {
  id: number;
  customer_reference: string | null;
  purchase_order: string | null;
  requisitor: string | null;
  note: string | null;
}

const cleanText = (v: unknown): string | null =>
  (typeof v === 'string' && v.trim() ? v.trim() : null);

const cleanCompactText = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const compact = v.replace(/\s+/g, ' ').trim();
  return compact || null;
};

/** Tope de órdenes por consulta; si Odoo tiene más, la respuesta lo avisa con `truncated`. */
const MAX_INVOICEABLE_ORDERS = 1000;
/** Página de la búsqueda de facturadas: cada orden cuesta líneas y traslados. */
export const INVOICED_PAGE_SIZE = 30;

export class OdooClient {
  private readonly url: string;
  private readonly db: string;
  private readonly username: string;
  private readonly password: string;
  private sessionPromise: Promise<OdooSession> | null = null;
  private reauthing: Promise<OdooSession> | null = null;
  private sessionVersion = 0;
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;
  private readonly log: OdooClientLogger;
  private readonly circuitBreakerThreshold: number;
  private readonly circuitBreakerCooldownMs: number;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(config: OdooClientConfig) {
    this.url = config.url.replace(/\/$/, '');
    this.db = config.db;
    this.username = config.username;
    this.password = config.password;
    this.retryDelayMs = config.retryDelayMs ?? 500;
    this.maxRetries = Math.max(0, config.maxRetries ?? 2);
    this.log = config.logger ?? console;
    this.circuitBreakerThreshold = Math.max(1, config.circuitBreakerThreshold ?? 5);
    this.circuitBreakerCooldownMs = Math.max(100, config.circuitBreakerCooldownMs ?? 30_000);
  }

  isConfigured(): boolean {
    return Boolean(this.url && this.db && this.username && this.password);
  }

  getConfiguredUrl(): string {
    return this.url;
  }

  async getSession(forceNew = false): Promise<OdooSession> {
    if (forceNew || !this.sessionPromise) {
      this.sessionVersion++;
      this.sessionPromise = this.authenticate().catch(err => {
        this.sessionPromise = null;
        throw err;
      });
    }
    return this.sessionPromise;
  }

  private async authenticate(): Promise<OdooSession> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${this.url}/web/session/authenticate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'call',
          id: 1,
          params: { db: this.db, login: this.username, password: this.password },
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Error de autenticación HTTP: ${response.status}`);
      }
      const json = (await response.json()) as {
        result?: { uid: number | false };
        error?: { message: string };
      };
      if (json.error) {
        throw new Error(`Error de autenticación: ${json.error.message}`);
      }
      const uid = json.result?.uid;
      if (!uid) {
        throw new Error('Credenciales de Odoo incorrectas (uid es false)');
      }
      const sessionId = response.headers.get('set-cookie')?.match(/session_id=([^;]+)/)?.[1] ?? '';
      if (!sessionId) {
        this.log.warn('[Odoo] No se encontró session_id en la respuesta. Las llamadas RPC pueden fallar.');
      }
      return { uid, sessionId };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async odooRpc<T>(
    session: OdooSession,
    model: string,
    method: string,
    args: unknown[] = [],
    kwargs: Record<string, unknown> = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      let response: Response;
      try {
        response = await fetch(`${this.url}/web/dataset/call_kw`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session.sessionId ? { Cookie: `session_id=${session.sessionId}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'call',
          id: Math.floor(Math.random() * 100000),
          params: { model, method, args, kwargs },
        }),
        signal: controller.signal,
        });
      } catch (err) {
        // TypeError = red caída/DNS; un timeout (AbortError) no se reintenta para no pasar del límite de la Function.
        if (err instanceof TypeError) throw new OdooTransientError(`Odoo sin red: ${err.message}`);
        throw err;
      }
      if (response.status >= 500) {
        throw new OdooTransientError(`Odoo HTTP error: ${response.status} ${response.statusText}`);
      }
      if (response.status === 401 || response.status === 403) {
        throw new OdooSessionExpiredError(`Odoo HTTP ${response.status} ${response.statusText}`);
      }
      if (!response.ok) {
        throw new Error(`Odoo HTTP error: ${response.status} ${response.statusText}`);
      }
      let json: {
        result?: T;
        error?: { code?: number; message: string; data?: { message?: string; name?: string } };
      };
      try {
        json = (await response.json()) as typeof json;
      } catch (err) {
        if (err instanceof SyntaxError) {
          throw new OdooSessionExpiredError('Odoo devolvió respuesta no JSON (posible sesión expirada)');
        }
        throw err;
      }
      if (json.error) {
        const msg = json.error.data?.message || json.error.message || 'Error desconocido de Odoo';
        if (json.error.code === 100 || json.error.data?.name === 'odoo.http.SessionExpiredException') {
          throw new OdooSessionExpiredError(msg);
        }
        throw new Error(`Odoo RPC Error: ${msg}`);
      }
      return json.result as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  async odooCall<T>(
    model: string,
    method: string,
    args: unknown[] = [],
    kwargs: Record<string, unknown> = {},
  ): Promise<T> {
    if (this.circuitOpenUntil > Date.now()) {
      throw new Error('Odoo temporalmente no disponible (circuit breaker abierto).');
    }
    const initialSession = await this.getSession();
    const usedVersion = this.sessionVersion;
    try {
      const result = await this.rpcWithRetry<T>(initialSession, model, method, args, kwargs);
      this.consecutiveFailures = 0;
      this.circuitOpenUntil = 0;
      return result;
    } catch (err) {
      if (err instanceof OdooTransientError) {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= this.circuitBreakerThreshold) {
          this.circuitOpenUntil = Date.now() + this.circuitBreakerCooldownMs;
          this.log.warn(`[Odoo] Circuit breaker abierto durante ${this.circuitBreakerCooldownMs} ms tras ${this.consecutiveFailures} fallos transitorios.`);
        }
        throw err;
      }
      if (!(err instanceof OdooSessionExpiredError)) throw err;
      this.log.warn('[Odoo] Sesión expirada — reautenticando…');
      let nextSession: OdooSession;
      if (this.sessionVersion === usedVersion) {
        if (!this.reauthing) {
          this.reauthing = this.getSession(true).finally(() => { this.reauthing = null; });
        }
        nextSession = await this.reauthing;
      } else {
        nextSession = await (this.reauthing ?? this.getSession());
      }
      const retried = await this.odooRpc<T>(nextSession, model, method, args, kwargs);
      this.consecutiveFailures = 0;
      this.circuitOpenUntil = 0;
      return retried;
    }
  }

  private async rpcWithRetry<T>(
    session: OdooSession, model: string, method: string, args: unknown[], kwargs: Record<string, unknown>,
  ): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        return await this.odooRpc<T>(session, model, method, args, kwargs);
      } catch (err) {
        if (!(err instanceof OdooTransientError) || !READ_METHODS.has(method) || attempt >= this.maxRetries) {
          throw err;
        }
        const delay = this.retryDelayMs > 0 ? this.retryDelayMs * (2 ** attempt) + Math.random() * 250 : 0;
        attempt += 1;
        this.log.warn(`[Odoo] ${err.message} — reintento ${attempt}/${this.maxRetries} para ${model}.${method}`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }

  private ordersCache: { at: number; promise: ReturnType<OdooClient['fetchInvoiceableOrders']> } | null = null;

  invalidateOrdersCache(): void {
    this.ordersCache = null;
  }

  /**
   * Igual que fetchInvoiceableOrders, pero varias pantallas/pestañas dentro de la
   * ventana `ttlMs` comparten una sola consulta a Odoo (también las simultáneas).
   * Un fallo no se cachea.
   */
  fetchInvoiceableOrdersCached(ttlMs = 60_000): ReturnType<OdooClient['fetchInvoiceableOrders']> {
    if (ttlMs <= 0) return this.fetchInvoiceableOrders();
    const cached = this.ordersCache;
    if (cached && Date.now() - cached.at < ttlMs) return cached.promise;
    const entry: { at: number; promise: ReturnType<OdooClient['fetchInvoiceableOrders']> } = {
      at: Date.now(),
      promise: Promise.resolve({ orders: [], truncated: false }),
    };
    const promise = this.fetchInvoiceableOrders().then(res => {
      if (this.ordersCache === entry) entry.at = Date.now();
      return res;
    });
    entry.promise = promise;
    this.ordersCache = entry;
    promise.catch(() => {
      if (this.ordersCache === entry) this.ordersCache = null;
    });
    return promise;
  }

  async fetchInvoiceableOrders(): Promise<{ orders: NormalizedInvoiceableOrder[]; truncated: boolean }> {
    const found = await this.odooCall<number[]>(
      'sale.order',
      'search',
      [[['invoice_status', 'in', ['to invoice', 'partially_invoiced']], ['state', 'in', ['sale', 'done']]]],
      { limit: MAX_INVOICEABLE_ORDERS + 1, order: 'commitment_date asc, date_order asc' },
    );
    // Se pide una de más para detectar el recorte sin una llamada extra a Odoo.
    const truncated = found.length > MAX_INVOICEABLE_ORDERS;
    const ids = truncated ? found.slice(0, MAX_INVOICEABLE_ORDERS) : found;
    return { orders: await this.readNormalizedOrders(ids), truncated };
  }

  /** Búsqueda bajo demanda sobre todas las órdenes ya facturadas, de la más reciente a la más vieja. */
  async searchInvoicedOrders(query: string, offset = 0): Promise<{ orders: NormalizedInvoiceableOrder[]; hasMore: boolean }> {
    const found = await this.odooCall<number[]>(
      'sale.order',
      'search',
      [[['invoice_status', '=', 'invoiced'], ['state', 'in', ['sale', 'done']], ...buildOrderSearchDomain(query)]],
      { limit: INVOICED_PAGE_SIZE + 1, offset, order: 'date_order desc, id desc' },
    );
    const ids = found.slice(0, INVOICED_PAGE_SIZE);
    const orders = await this.readNormalizedOrders(ids);
    orders.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    await this.attachInvoices(orders);
    return { orders, hasMore: found.length > INVOICED_PAGE_SIZE };
  }

  private async attachInvoices(orders: NormalizedInvoiceableOrder[]): Promise<void> {
    if (!orders.length) return;
    try {
      const links = await this.odooCall<Array<{ id: number; invoice_ids: number[] }>>(
        'sale.order', 'read', [orders.map(o => o.id)], { fields: ['invoice_ids'] },
      );
      const moveIds = Array.from(new Set(links.flatMap(l => l.invoice_ids ?? [])));
      const moves = moveIds.length
        ? await this.odooCall<Array<{ id: number; name: string | false; state: string; invoice_date: string | false }>>(
          'account.move', 'read', [moveIds], { fields: ['name', 'state', 'invoice_date'] },
        )
        : [];
      const byId = new Map(moves.map(m => [m.id, m]));
      for (const order of orders) {
        order.invoices = (links.find(l => l.id === order.id)?.invoice_ids ?? [])
          .flatMap(id => byId.get(id) ?? [])
          .map(m => ({ name: m.name || 'Borrador', state: m.state, date: m.invoice_date || null }));
      }
    } catch (err) {
      this.log.warn(`[Odoo] No se pudieron leer las facturas: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Órdenes por id sin importar su estado de facturación (las que ya salieron del catálogo).
   * Se buscan primero para omitir ids borrados o sin acceso en vez de fallar el `read`.
   */
  async fetchOrdersByIds(ids: number[]): Promise<NormalizedInvoiceableOrder[]> {
    if (!ids.length) return [];
    const found = await this.odooCall<number[]>('sale.order', 'search', [[['id', 'in', ids]]]);
    return this.readNormalizedOrders(found);
  }

  /** Lectura ligera de referencia, orden de compra, requisitor y nota para rellenar solicitudes sin cargar líneas ni traslados. */
  async fetchOrderMetaByIds(ids: number[]): Promise<OdooOrderMeta[]> {
    const unique = Array.from(new Set(ids.filter(id => Number.isInteger(id) && id > 0)));
    if (!unique.length) return [];
    const result: OdooOrderMeta[] = [];
    for (let i = 0; i < unique.length; i += 500) {
      const batch = unique.slice(i, i + 500);
      const rows = await this.odooCall<Array<{
        id: number;
        client_order_ref?: string | false;
        origin?: string | false;
        requisitor?: string | false;
        note?: string | false;
      }>>('sale.order', 'search_read', [[['id', 'in', batch]]], {
        fields: ['id', 'client_order_ref', 'origin', 'requisitor', 'note'],
      });
      for (const r of rows) {
        result.push({
          id: r.id,
          customer_reference: typeof r.client_order_ref === 'string' ? r.client_order_ref : null,
          purchase_order: cleanText(r.origin),
          requisitor: cleanCompactText(r.requisitor),
          note: typeof r.note === 'string' ? r.note : null,
        });
      }
    }
    return result;
  }

  private async readNormalizedOrders(ids: number[]): Promise<NormalizedInvoiceableOrder[]> {
    if (!ids.length) return [];
    const orders = await this.odooCall<RawOrder[]>('sale.order', 'read', [ids], {
      fields: [
        'name', 'client_order_ref', 'origin', 'requisitor', 'partner_id', 'date_order', 'commitment_date',
        'invoice_status', 'currency_id', 'order_line', 'state', 'user_id', 'note',
      ],
    });

    const allLineIds = orders.flatMap(o => o.order_line);
    const linesMap = new Map<number, RawLine>();
    for (let i = 0; i < allLineIds.length; i += 500) {
      const batch = await this.odooCall<RawLine[]>('sale.order.line', 'read', [allLineIds.slice(i, i + 500)], {
        fields: ['name', 'display_type', 'product_uom_qty', 'product_uom', 'qty_invoiced'],
      });
      batch.forEach(line => linesMap.set(line.id, line));
    }

    const orderNameToId = new Map(orders.map(o => [o.name, o.id]));
    const pickingsByOrder = new Map<number, RawPicking[]>();
    try {
      const pickings = await this.odooCall<RawPicking[]>('stock.picking', 'search_read',
        [[['origin', 'in', orders.map(o => o.name)], ['picking_type_code', '=', 'outgoing']]],
        { fields: ['name', 'origin', 'state', 'date_done'], limit: 5000 },
      );
      for (const picking of pickings) {
        const saleId = typeof picking.origin === 'string' ? orderNameToId.get(picking.origin) : undefined;
        if (!saleId) continue;
        if (!pickingsByOrder.has(saleId)) pickingsByOrder.set(saleId, []);
        pickingsByOrder.get(saleId)!.push(picking);
      }
    } catch (err) {
      /* remisiones opcionales */
      this.log.warn(`[Odoo] Error al consultar stock.picking: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Los traslados en Hecho son la fuente de entrega. Nunca sustituir un fallo
    // por qty_delivered de la venta: ese resumen puede discrepar de las remisiones.
    const lineIds = Array.from(linesMap.keys());
    const outgoingMoves: RawMove[] = [];
    for (let i = 0; i < lineIds.length; i += 500) {
      outgoingMoves.push(...await this.readDoneMoves([
        ['sale_line_id', 'in', lineIds.slice(i, i + 500)], ['picking_code', '=', 'outgoing'],
      ]));
    }
    const outgoingById = new Map(outgoingMoves.map(move => [move.id, move]));
    const returnMoves: RawMove[] = [];
    const outgoingIds = Array.from(outgoingById.keys());
    for (let i = 0; i < outgoingIds.length; i += 500) {
      returnMoves.push(...await this.readDoneMoves([
        ['origin_returned_move_id', 'in', outgoingIds.slice(i, i + 500)], ['picking_code', '=', 'incoming'],
      ]));
    }
    const uomIds = Array.from(new Set([
      ...Array.from(linesMap.values()).flatMap(line => line.product_uom ? [line.product_uom[0]] : []),
      ...outgoingMoves.flatMap(move => (Array.isArray(move.product_uom) && move.product_uom[0] ? [move.product_uom[0]] : [])),
      ...returnMoves.flatMap(move => (Array.isArray(move.product_uom) && move.product_uom[0] ? [move.product_uom[0]] : [])),
    ]));
    const uoms = new Map<number, RawUom>();
    for (let i = 0; i < uomIds.length; i += 500) {
      const batch = await this.odooCall<RawUom[]>('uom.uom', 'read', [uomIds.slice(i, i + 500)], {
        fields: ['factor', 'category_id'],
      });
      batch.forEach(unit => uoms.set(unit.id, unit));
    }
    const movesBySaleLine = new Map<number, number>();
    const addMove = (move: RawMove, sign: number, lineId: number | undefined) => {
      const line = lineId === undefined ? undefined : linesMap.get(lineId);
      if (!line || line.display_type) return;
      if (!line.product_uom) throw new Error('Falta la unidad de una partida de Odoo');
      if (!Array.isArray(move.product_uom) || !move.product_uom[0]) {
        throw new Error('Falta la unidad de un traslado de Odoo');
      }
      let quantity = move.quantity_done;
      if (move.product_uom[0] !== line.product_uom[0]) {
        const from = uoms.get(move.product_uom[0]);
        const to = uoms.get(line.product_uom[0]);
        if (!from || !to || from.factor <= 0 || to.factor <= 0 || from.category_id[0] !== to.category_id[0]) {
          throw new Error('No se pueden convertir las unidades de un traslado de Odoo');
        }
        quantity = quantity / from.factor * to.factor;
      }
      movesBySaleLine.set(line.id, (movesBySaleLine.get(line.id) ?? 0) + sign * quantity);
    };
    for (const move of outgoingMoves) addMove(move, 1, move.sale_line_id ? move.sale_line_id[0] : undefined);
    for (const move of returnMoves) {
      const original = move.origin_returned_move_id ? outgoingById.get(move.origin_returned_move_id[0]) : undefined;
      addMove(move, -1, original?.sale_line_id ? original.sale_line_id[0] : undefined);
    }
    // Quitar solo el residuo de la aritmética binaria, sin redondear piezas reales.
    for (const [lineId, quantity] of movesBySaleLine) {
      movesBySaleLine.set(lineId, Number(Math.max(0, quantity).toPrecision(15)));
    }

    const partnerIds = Array.from(new Set(
      orders
        .map(o => (Array.isArray(o.partner_id) ? o.partner_id[0] : null))
        .filter((id): id is number => typeof id === 'number')
    ));

    interface RawPartner {
      id: number;
      name: string;
      delivery_times?: string | false;
      show_in_dashboard?: boolean;
    }

    const partnersMap = new Map<number, RawPartner>();
    if (partnerIds.length > 0) {
      try {
        for (let i = 0; i < partnerIds.length; i += 500) {
          const batch = await this.odooCall<RawPartner[]>('res.partner', 'read', [partnerIds.slice(i, i + 500)], {
            fields: ['id', 'name', 'delivery_times', 'show_in_dashboard'],
          });
          batch.forEach(p => partnersMap.set(p.id, p));
        }
      } catch (err) {
        this.log.warn(`[Odoo] Error al obtener datos de partner (delivery_times / show_in_dashboard): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const normalized = orders.map(order => {
      const lines = order.order_line
        .map(id => linesMap.get(id))
        .filter((line): line is RawLine => !!line && !line.display_type);
      const totalQty = lines.reduce((sum, line) => sum + line.product_uom_qty, 0);
      const deliveredQty = lines.reduce((sum, line) =>
        sum + Math.max(0, movesBySaleLine.get(line.id) ?? 0), 0);

      const partnerId = Array.isArray(order.partner_id) ? order.partner_id[0] : null;
      const partnerInfo = partnerId ? partnersMap.get(partnerId) : undefined;
      const deliveryTimes = typeof partnerInfo?.delivery_times === 'string' && partnerInfo.delivery_times.trim()
        ? partnerInfo.delivery_times.trim()
        : null;
      const showInDashboard = Boolean(partnerInfo?.show_in_dashboard);

      return {
        id: order.id,
        name: order.name,
        customer_reference: typeof order.client_order_ref === 'string' ? order.client_order_ref : null,
        purchase_order: cleanText(order.origin),
        requisitor: cleanCompactText(order.requisitor),
        partner_name: order.partner_id ? order.partner_id[1] : 'Desconocido',
        main_product: lines[0]?.name ?? 'Sin descripción',
        date_order: order.date_order,
        // El compromiso sale del plazo escrito en la nota; sin plazo, la fecha de entrega de Odoo.
        commitment_date: commitmentFromNote(typeof order.note === 'string' ? order.note : null, order.date_order) ?? (order.commitment_date || null),
        invoice_status: order.invoice_status,
        currency: order.currency_id ? order.currency_id[1] : 'MXN',
        qty_total: totalQty,
        qty_delivered: deliveredQty,
        state: order.state,
        salesperson: order.user_id ? order.user_id[1] : null,
        note: typeof order.note === 'string' ? order.note : null,
        lines_count: lines.length,
        lines: lines.map(line => ({
          id: line.id,
          name: line.name,
          qty: line.product_uom_qty,
          delivered: Math.max(0, movesBySaleLine.get(line.id) ?? 0),
          invoiced: typeof line.qty_invoiced === 'number' && Number.isFinite(line.qty_invoiced) ? Math.max(0, line.qty_invoiced) : 0,
          unit: line.product_uom ? line.product_uom[1] : '',
        })),
        deliveries: (pickingsByOrder.get(order.id) ?? []).map(picking => ({
          name: picking.name,
          state: picking.state,
          date_done: typeof picking.date_done === 'string' ? picking.date_done : null,
        })),
        delivery_times: deliveryTimes,
        show_in_dashboard: showInDashboard,
      };
    });

    return normalized;
  }

  private async readDoneMoves(domain: unknown[]): Promise<RawMove[]> {
    const result: RawMove[] = [];
    const limit = 1000;
    for (let offset = 0; ; offset += limit) {
      const batch = await this.odooCall<RawMove[]>('stock.move', 'search_read',
        [[...domain, ['state', '=', 'done'], ['picking_id.state', '=', 'done']]],
        { fields: ['sale_line_id', 'quantity_done', 'product_uom', 'origin_returned_move_id'], limit, offset, order: 'id asc' },
      );
      result.push(...batch);
      if (batch.length < limit) return result;
    }
  }
}
