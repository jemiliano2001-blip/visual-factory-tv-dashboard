/**
 * Solicitudes de factura/remisión sobre órdenes de venta. Lógica pura, sin
 * imports salvo otra lógica pura de shared (la consumen server.ts y las Functions en commonjs).
 */
import { isOhdPartner, isSatOhdCode } from './satOhd';
import { extractOrderNoteMeta } from './orderNoteParser';

export type RequestType = 'factura' | 'remision';
export interface RequestActor { uid: string; email: string | null; name: string | null }
/** `deliveredAtRequest`: piezas ya entregadas al pedir, para no descontar dos veces lo que Mari ya entregó. */
/** `invoicedAtRequest`: lo ya facturado en Odoo al pedir una factura parcial, por la misma razón. */
export interface InvoiceRequestLine { lineId: number; name: string; qty: number; unit: string | null; deliveredAtRequest?: number; invoicedAtRequest?: number }
/** Clave SAT por partida (solo OHD). `code: null` = sin clave; Mary la completa. */
/** `inList`: true solo si hay código de la lista OHD; sin clave siempre `false` (explícito). */
export interface SatKey { lineId: number; name: string; code: string | null; inList: boolean }
export interface InvoiceRequest {
  id: string;
  orderId: number;
  orderName: string;
  partnerName: string;
  customerReference: string | null;
  /** Requisitor del cliente: `undefined` = registro legado por rellenar, `null` = revisado sin requisitor. */
  requester?: string | null;
  type: RequestType;
  lines?: InvoiceRequestLine[];
  /** Solo factura con partidas: false si cubre todo lo que faltaba por facturar. Ausente (viejas) = parcial si trae partidas. */
  partial?: boolean;
  satKeys?: SatKey[];
  /** Nota para facturación (correo / Discord); opcional. */
  note?: string;
  status: 'pendiente' | 'hecha';
  requestedBy: RequestActor;
  requestedAt: string;
  doneBy?: RequestActor;
  doneAt?: string;
  /** Solo factura cerrada sin facturar: nombre de la remisión que Odoo hizo en su lugar. */
  resolvedWithDelivery?: string;
}
export interface IdempotencyRecord {
  at: string;
  payloadHash: string;
  requestIds: string[];
}

export interface InvoiceRequestsState {
  requests: InvoiceRequest[];
  updatedAt: string;
  idempotencyKeys?: Record<string, IdempotencyRecord>;
}
export interface RequestableOrder {
  id: number;
  name: string;
  partner_name: string;
  customer_reference?: string | null;
  purchase_order?: string | null;
  requisitor?: string | null;
  note?: string | null;
  lines: Array<{ id?: number; name: string; qty: number; delivered: number; invoiced?: number; unit?: string | null }>;
}
export interface RequestDraft {
  orderId: number;
  type: RequestType;
  lines?: Array<{ lineId: number; qty: number }>;
  satKeys?: Array<{ lineId: number; code: string }>;
  note?: string;
}

export const MAX_REQUEST_NOTE = 500;
const MAX_REQUESTER_LENGTH = 200;

/** Sanea nota de solicitud: control chars → trim → vacío = undefined; >500 = Error. */
export function sanitizeRequestNote(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new Error('La nota debe ser texto.');
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) return undefined;
  if (cleaned.length > MAX_REQUEST_NOTE) throw new Error(`La nota no puede pasar de ${MAX_REQUEST_NOTE} caracteres.`);
  return cleaned;
}
export interface SkippedRequest { orderId: number; orderName: string | null; reason: string }

export const MAX_DONE_KEPT = 200;
export const MAX_DRAFTS = 100;
export const MAX_LINES_PER_REQUEST = 500;
/** Tope de pendientes: viven en un solo documento de Firestore (1 MiB). */
export const MAX_PENDING = 300;
export const MAX_IDEMPOTENCY_KEYS = 100;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_STATE_BYTES = 800_000;
const HARD_MAX_STATE_BYTES = 950_000;
const EPS = 1e-6;
const utf8Encoder = new TextEncoder();
const utf8ByteLength = (str: string): number => utf8Encoder.encode(str).length;

export function isValidRequestId(id: string): boolean {
  return id.length >= 1 && id.length <= 128 && /^[A-Za-z0-9._-]+$/.test(id);
}

export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('Idempotency-Key inválido.');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    throw new Error('Idempotency-Key inválido.');
  }
  return trimmed;
}

function pruneIdempotencyKeys(
  raw: Record<string, IdempotencyRecord> | undefined,
  nowMs = Date.now(),
): Record<string, IdempotencyRecord> | undefined {
  if (!raw) return undefined;
  const cutoff = nowMs - IDEMPOTENCY_TTL_MS;
  const entries = Object.entries(raw)
    .filter(([, rec]) => {
      const ts = Date.parse(rec.at);
      return Number.isFinite(ts) && ts >= cutoff;
    })
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
    .slice(0, MAX_IDEMPOTENCY_KEYS);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

export type IdempotentReplayResult =
  | { status: 'miss' }
  | { status: 'conflict' }
  | { status: 'hit'; created: InvoiceRequest[] };

export function lookupIdempotentReplay(
  state: InvoiceRequestsState,
  key: string | null,
  payloadHash: string,
): IdempotentReplayResult {
  if (!key || !state.idempotencyKeys) return { status: 'miss' };
  const entry = state.idempotencyKeys[key];
  if (!entry) return { status: 'miss' };
  if (entry.payloadHash !== payloadHash) return { status: 'conflict' };
  const idSet = new Set(entry.requestIds);
  return { status: 'hit', created: state.requests.filter(r => idSet.has(r.id)) };
}

export function recordIdempotencyKey(
  state: InvoiceRequestsState,
  key: string | null,
  payloadHash: string,
  requestIds: string[],
  now: string,
): InvoiceRequestsState {
  if (!key) return state;
  const nowMs = Date.parse(now);
  const nextKeys = pruneIdempotencyKeys({
    ...(state.idempotencyKeys ?? {}),
    [key]: { at: now, payloadHash, requestIds },
  }, Number.isFinite(nowMs) ? nowMs : Date.now());
  return {
    ...state,
    ...(nextKeys ? { idempotencyKeys: nextKeys } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const isPosNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const strOrNull = (v: unknown): string | null | undefined => (v === null || v === undefined ? null : typeof v === 'string' ? v : undefined);
const clampRequester = (value: string | null): string | null => {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact ? compact.slice(0, MAX_REQUESTER_LENGTH) : null;
};

export function linePendingQty(line: { qty: number; delivered: number }): number {
  return round6(Math.max(0, line.qty - line.delivered));
}

/** Lo que aún se puede pedir en una remisión: pendiente de entrega menos lo ya pedido en remisiones pendientes. */
export function lineRemainingQty(line: { id?: number; qty: number; delivered: number }, pendingForOrder: InvoiceRequest[]): number {
  let requested = 0;
  for (const r of pendingForOrder) {
    if (r.status !== 'pendiente' || r.type !== 'remision') continue;
    for (const l of r.lines ?? []) {
      if (l.lineId !== line.id) continue;
      const shipped = l.deliveredAtRequest === undefined ? 0 : Math.max(0, line.delivered - l.deliveredAtRequest);
      requested += Math.max(0, l.qty - shipped);
    }
  }
  return round6(Math.max(0, linePendingQty(line) - requested));
}

/** Solo Fisher y Kohler piden factura parcial (por partida y cantidad); los demás facturan la orden completa. */
export const allowsPartialInvoice = (partnerName: string): boolean => /\b(fisher|kohler)\b/i.test(partnerName);

/**
 * Lo que aún se puede pedir en una factura parcial: lo no facturado en Odoo menos lo ya pedido en
 * facturas pendientes (descontando lo que Odoo facturó desde entonces). Una factura pendiente sin
 * partidas (guardada antes de existir las parciales) cuenta como la orden entera pedida.
 */
export function lineInvoiceRemaining(line: { id?: number; qty: number; invoiced?: number }, pendingForOrder: InvoiceRequest[]): number {
  const invoiced = Math.max(0, line.invoiced ?? 0);
  let requested = 0;
  for (const r of pendingForOrder) {
    if (r.status !== 'pendiente' || r.type !== 'factura') continue;
    if (!r.lines) return 0;
    for (const l of r.lines) {
      if (l.lineId !== line.id) continue;
      const billed = l.invoicedAtRequest === undefined ? 0 : Math.max(0, invoiced - l.invoicedAtRequest);
      requested += Math.max(0, l.qty - billed);
    }
  }
  return round6(Math.max(0, line.qty - invoiced - requested));
}

export function clampQty(qty: number, max: number): number {
  if (!Number.isFinite(qty) || qty <= 0 || !(max > 0)) return 0;
  return round6(Math.min(qty, max));
}

export function actorLabel(actor: RequestActor): string {
  return actor.name || actor.email || actor.uid;
}

function parseActor(raw: unknown): RequestActor | null {
  if (!isRecord(raw) || typeof raw.uid !== 'string' || !raw.uid) return null;
  const email = strOrNull(raw.email);
  const name = strOrNull(raw.name);
  if (email === undefined || name === undefined) return null;
  return { uid: raw.uid, email, name };
}

function parseRequest(raw: unknown): InvoiceRequest | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id || !isPosInt(raw.orderId)) return null;
  if (typeof raw.orderName !== 'string' || typeof raw.partnerName !== 'string' || typeof raw.requestedAt !== 'string') return null;
  if (raw.type !== 'factura' && raw.type !== 'remision') return null;
  if (raw.status !== 'pendiente' && raw.status !== 'hecha') return null;
  const customerReference = strOrNull(raw.customerReference);
  const requestedBy = parseActor(raw.requestedBy);
  if (customerReference === undefined || !requestedBy) return null;
  const out: InvoiceRequest = {
    id: raw.id, orderId: raw.orderId, orderName: raw.orderName, partnerName: raw.partnerName,
    customerReference, type: raw.type, status: raw.status, requestedBy, requestedAt: raw.requestedAt,
  };
  if (raw.requester !== undefined) {
    const requester = strOrNull(raw.requester);
    if (requester === undefined || (requester !== null && requester.length > MAX_REQUESTER_LENGTH)) return null;
    out.requester = requester ? (requester.replace(/\s+/g, ' ').trim() || null) : null;
  }
  if (raw.type === 'remision' || (raw.type === 'factura' && raw.lines !== undefined)) {
    if (!Array.isArray(raw.lines) || raw.lines.length === 0) return null;
    const lines: InvoiceRequestLine[] = [];
    for (const l of raw.lines) {
      const unit = isRecord(l) ? strOrNull(l.unit) : undefined;
      if (!isRecord(l) || !isPosInt(l.lineId) || typeof l.name !== 'string' || !isPosNum(l.qty) || unit === undefined) return null;
      lines.push({ lineId: l.lineId, name: l.name, qty: l.qty, unit, ...(isPosNum(l.deliveredAtRequest) || l.deliveredAtRequest === 0 ? { deliveredAtRequest: l.deliveredAtRequest as number } : {}), ...(isPosNum(l.invoicedAtRequest) || l.invoicedAtRequest === 0 ? { invoicedAtRequest: l.invoicedAtRequest as number } : {}) });
    }
    out.lines = lines;
    if (raw.type === 'factura' && typeof raw.partial === 'boolean') out.partial = raw.partial;
  }
  if (raw.satKeys !== undefined) {
    if (!Array.isArray(raw.satKeys)) return null;
    const satKeys: SatKey[] = [];
    for (const k of raw.satKeys) {
      if (!isRecord(k) || !isPosInt(k.lineId) || typeof k.name !== 'string') return null;
      if (k.code === null) {
        satKeys.push({ lineId: k.lineId, name: k.name, code: null, inList: false });
        continue;
      }
      if (typeof k.code !== 'string' || !k.code) return null;
      satKeys.push({ lineId: k.lineId, name: k.name, code: k.code, inList: k.inList !== false });
    }
    out.satKeys = satKeys;
  }
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string' || !raw.note || raw.note.length > MAX_REQUEST_NOTE) return null;
    out.note = raw.note;
  }
  if (raw.status === 'hecha') {
    const doneBy = parseActor(raw.doneBy);
    if (!doneBy || typeof raw.doneAt !== 'string') return null;
    out.doneBy = doneBy;
    out.doneAt = raw.doneAt;
    if (typeof raw.resolvedWithDelivery === 'string' && raw.resolvedWithDelivery) out.resolvedWithDelivery = raw.resolvedWithDelivery;
  }
  return out;
}

/** Conserva todas las pendientes y las hechas más recientes que quepan en límites de cantidad y tamaño. */
function trim(state: InvoiceRequestsState): InvoiceRequestsState {
  const doneSorted = state.requests
    .filter(r => r.status === 'hecha')
    .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  let kept = doneSorted.slice(0, MAX_DONE_KEPT);
  const updatedMs = Date.parse(state.updatedAt);
  const prunedKeys = pruneIdempotencyKeys(
    state.idempotencyKeys,
    Number.isFinite(updatedMs) ? updatedMs : Date.now(),
  );
  const build = (includeKeys = true): InvoiceRequestsState => {
    const keep = new Set(kept);
    return {
      requests: state.requests.filter(r => r.status === 'pendiente' || keep.has(r)),
      updatedAt: state.updatedAt,
      ...(includeKeys && prunedKeys ? { idempotencyKeys: prunedKeys } : {}),
    };
  };
  let out = build();
  while (kept.length > 0 && utf8ByteLength(JSON.stringify(out)) > MAX_STATE_BYTES) {
    kept = kept.slice(0, Math.max(0, kept.length - Math.max(1, Math.floor(kept.length / 10))));
    out = build();
  }
  return out;
}

/** Hechas que `next` ya no conserva (por el recorte de `trim`): quien escribe las manda al archivo. */
export function droppedRequests(prev: InvoiceRequestsState, next: InvoiceRequestsState): InvoiceRequest[] {
  const kept = new Set(next.requests.map(r => r.id));
  return prev.requests.filter(r => r.status === 'hecha' && !kept.has(r.id));
}

/** `q` ya viene en minúsculas y sin espacios a los lados; `extra` = PO/requisitor leídos de la nota. */
export function matchesRequestSearch(
  request: InvoiceRequest,
  q: string,
  extra?: { poNumber?: string | null; clientContact?: string | null },
): boolean {
  if (!q) return true;
  const fields = [
    request.orderName,
    extra?.poNumber ?? '',
    extra?.clientContact ?? '',
    request.partnerName,
    request.customerReference ?? '',
    request.requester ?? '',
    actorLabel(request.requestedBy),
    request.requestedBy.email ?? '',
    request.note ?? '',
    ...(request.lines?.map(l => l.name) ?? []),
    ...(request.satKeys?.map(k => `${k.name} ${k.code ?? ''}`) ?? []),
  ];
  return fields.some(f => f.toLowerCase().includes(q));
}

export const HISTORY_PAGE_SIZE = 50;
export interface DoneHistoryPage { requests: InvoiceRequest[]; total: number }

/** Hechas del documento + archivo (sin repetir), de la más reciente a la más vieja, filtradas y paginadas. */
export function queryDoneHistory(
  state: InvoiceRequestsState,
  archived: unknown[],
  params: { q?: unknown; offset?: unknown; type?: unknown },
): DoneHistoryPage {
  const q = typeof params.q === 'string' ? params.q.trim().toLowerCase().slice(0, 100) : '';
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const byId = new Map<string, InvoiceRequest>();
  for (const raw of archived) {
    const r = parseRequest(raw);
    if (r) byId.set(r.id, r);
  }
  for (const r of state.requests) byId.set(r.id, r);
  const matches = [...byId.values()]
    .filter(r => r.status === 'hecha' && matchesRequestSearch(r, q))
    .filter(r => (params.type === 'factura' || params.type === 'remision' ? r.type === params.type : true))
    .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return { requests: matches.slice(offset, offset + HISTORY_PAGE_SIZE), total: matches.length };
}

export function normalizeInvoiceRequests(raw: unknown): InvoiceRequestsState {
  const source = isRecord(raw) ? raw : {};
  const requests: InvoiceRequest[] = [];
  if (Array.isArray(source.requests)) {
    for (const item of source.requests) {
      const r = parseRequest(item);
      if (r) requests.push(r);
    }
  }
  let idempotencyKeys: Record<string, IdempotencyRecord> | undefined;
  if (isRecord(source.idempotencyKeys)) {
    const parsed: Record<string, IdempotencyRecord> = {};
    for (const [k, v] of Object.entries(source.idempotencyKeys)) {
      if (!isRecord(v) || typeof v.at !== 'string' || typeof v.payloadHash !== 'string' || !Array.isArray(v.requestIds)) continue;
      try {
        const cleanKey = normalizeIdempotencyKey(k);
        if (!cleanKey) continue;
        parsed[cleanKey] = {
          at: v.at,
          payloadHash: v.payloadHash,
          requestIds: v.requestIds.filter((id): id is string => typeof id === 'string'),
        };
      } catch {
        // descarta claves inválidas
      }
    }
    if (Object.keys(parsed).length > 0) idempotencyKeys = parsed;
  }
  return trim({
    requests,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
    ...(idempotencyKeys ? { idempotencyKeys } : {}),
  });
}

export function parseCreateRequestsBody(body: unknown): RequestDraft[] {
  const list = Array.isArray(body) ? body : isRecord(body) ? body.requests : undefined;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_DRAFTS) {
    throw new Error(`Envía entre 1 y ${MAX_DRAFTS} solicitudes.`);
  }
  return list.map((item): RequestDraft => {
    if (!isRecord(item)) throw new Error('Solicitud inválida.');
    if (!isPosInt(item.orderId)) throw new Error('orderId inválido.');
    const sat = parseSatKeysBody(item.satKeys);
    // La nota se sanea en buildRequest (skipped por draft si pasa de 500); aquí solo tipado.
    if (item.note !== undefined && item.note !== null && typeof item.note !== 'string') {
      throw new Error('La nota debe ser texto.');
    }
    const withNote = typeof item.note === 'string' ? { note: item.note } : {};
    if (item.type !== 'factura' && item.type !== 'remision') throw new Error('Tipo de solicitud inválido.');
    if (item.type === 'factura' && item.lines === undefined) return { orderId: item.orderId, type: 'factura', ...sat, ...withNote };
    if (!Array.isArray(item.lines) || item.lines.length === 0) throw new Error(item.type === 'factura' ? 'La factura parcial necesita al menos una pieza.' : 'La remisión necesita al menos una pieza.');
    if (item.lines.length > MAX_LINES_PER_REQUEST) throw new Error(`Máximo ${MAX_LINES_PER_REQUEST} piezas por solicitud.`);
    const lines = item.lines.map(l => {
      if (!isRecord(l) || !isPosInt(l.lineId) || !isPosNum(l.qty)) throw new Error('Pieza inválida: lineId entero y cantidad mayor a 0.');
      return { lineId: l.lineId, qty: l.qty };
    });
    return { orderId: item.orderId, type: item.type, lines, ...sat, ...withNote };
  });
}

function parseSatKeysBody(raw: unknown): { satKeys?: RequestDraft['satKeys'] } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw) || raw.length > 500) throw new Error('Claves SAT inválidas.');
  return {
    satKeys: raw.map(k => {
      if (!isRecord(k) || !isPosInt(k.lineId) || typeof k.code !== 'string') throw new Error('Clave SAT inválida: lineId entero y clave.');
      return { lineId: k.lineId, code: k.code };
    }),
  };
}

/** OHD: una entrada SAT por partida pedida; la clave es opcional (`code: null` si no vino en el draft). */
function attachSatKeys(request: InvoiceRequest, draft: RequestDraft, order: RequestableOrder, isKnownSatCode?: (code: string) => boolean): DraftResult {
  if (!isOhdPartner(order.partner_name)) return { request };
  const needed = request.type === 'factura'
    ? order.lines.filter(l => l.id !== undefined && l.qty > 0).map(l => ({ lineId: l.id as number, name: l.name }))
    : (request.lines ?? []).map(l => ({ lineId: l.lineId, name: l.name }));
  const satKeys: SatKey[] = [];
  for (const { lineId, name } of needed) {
    const raw = draft.satKeys?.find(k => k.lineId === lineId)?.code;
    if (raw === undefined || raw === null || raw === '') {
      satKeys.push({ lineId, name, code: null, inList: false });
      continue;
    }
    if (typeof raw !== 'string' || !/^\d{8}$/.test(raw)) {
      return { reason: `La clave SAT de ${name} no es válida.` };
    }
    const code = raw;
    const inList = isSatOhdCode(code);
    if (!inList && !isKnownSatCode) return { reason: `La clave SAT ${code} de ${name} no está en el catálogo de OHD.` };
    if (!inList && isKnownSatCode && !isKnownSatCode(code)) return { reason: `La clave SAT ${code} de ${name} no existe en el catálogo.` };
    satKeys.push({ lineId, name, code, inList });
  }
  return { request: { ...request, satKeys } };
}

type DraftResult = { request: InvoiceRequest } | { reason: string };

function buildRequest(draft: RequestDraft, order: RequestableOrder, pendingForOrder: InvoiceRequest[], id: string, actor: RequestActor, now: string, isKnownSatCode?: (code: string) => boolean): DraftResult {
  let note: string | undefined;
  try {
    note = sanitizeRequestNote(draft.note);
  } catch (err) {
    return { reason: err instanceof Error ? err.message : 'Nota inválida.' };
  }
  const meta = extractOrderNoteMeta(order);
  const base: InvoiceRequest = {
    id, orderId: order.id, orderName: order.name, partnerName: order.partner_name,
    customerReference: order.customer_reference?.trim() || meta.poNumber,
    requester: clampRequester(meta.clientContact),
    type: draft.type, status: 'pendiente',
    requestedBy: actor, requestedAt: now,
    ...(note ? { note } : {}),
  };
  if (draft.type === 'factura') {
    if (!allowsPartialInvoice(order.partner_name)) {
      if (draft.lines) return { reason: 'Este cliente solo factura la orden completa.' };
      return attachSatKeys(base, draft, order, isKnownSatCode);
    }
    if (!order.lines.some(l => l.id !== undefined && lineInvoiceRemaining(l, pendingForOrder) > EPS)) {
      return { reason: `La orden ${order.name} ya está toda facturada o pedida en otra factura.` };
    }
    if (!draft.lines || draft.lines.length === 0) return { reason: 'La factura necesita al menos una pieza.' };
    const seen = new Set<number>();
    const lines: InvoiceRequestLine[] = [];
    for (const dl of draft.lines) {
      const line = order.lines.find(l => l.id !== undefined && l.id === dl.lineId);
      if (!line) return { reason: `La pieza ${dl.lineId} no existe en la orden ${order.name}.` };
      if (seen.has(dl.lineId)) return { reason: `La pieza ${line.name} está repetida.` };
      seen.add(dl.lineId);
      const remaining = lineInvoiceRemaining(line, pendingForOrder);
      if (dl.qty > remaining + EPS) return { reason: `La cantidad de ${line.name} excede lo que falta por facturar (${remaining}).` };
      const qty = clampQty(dl.qty, remaining);
      if (!(qty > 0)) return { reason: `La cantidad de ${line.name} debe ser mayor a 0.` };
      lines.push({ lineId: dl.lineId, name: line.name, qty, unit: line.unit ?? null, invoicedAtRequest: Math.max(0, line.invoiced ?? 0) });
    }
    // Parcial = alguna partida queda con algo por facturar fuera de esta solicitud.
    const partial = order.lines.some(l => l.id !== undefined &&
      lineInvoiceRemaining(l, pendingForOrder) - (lines.find(x => x.lineId === l.id)?.qty ?? 0) > EPS);
    return { request: { ...base, lines, partial } };
  }
  if (!order.lines.some(l => l.id !== undefined && lineRemainingQty(l, pendingForOrder) > EPS)) {
    return { reason: `La orden ${order.name} no tiene piezas pendientes de entrega, o ya están pedidas en otra remisión.` };
  }
  if (!draft.lines || draft.lines.length === 0) return { reason: 'La remisión necesita al menos una pieza.' };
  const seen = new Set<number>();
  const lines: InvoiceRequestLine[] = [];
  for (const dl of draft.lines) {
    const line = order.lines.find(l => l.id !== undefined && l.id === dl.lineId);
    if (!line) return { reason: `La pieza ${dl.lineId} no existe en la orden ${order.name}.` };
    if (seen.has(dl.lineId)) return { reason: `La pieza ${line.name} está repetida.` };
    seen.add(dl.lineId);
    const remaining = lineRemainingQty(line, pendingForOrder);
    if (dl.qty > remaining + EPS) return { reason: `La cantidad de ${line.name} excede lo que falta por pedir (${remaining}).` };
    const qty = clampQty(dl.qty, remaining);
    if (!(qty > 0)) return { reason: `La cantidad de ${line.name} debe ser mayor a 0.` };
    lines.push({ lineId: dl.lineId, name: line.name, qty, unit: line.unit ?? null, deliveredAtRequest: line.delivered });
  }
  return attachSatKeys({ ...base, lines }, draft, order, isKnownSatCode);
}

export function createInvoiceRequests(
  state: InvoiceRequestsState,
  drafts: RequestDraft[],
  orders: RequestableOrder[],
  ctx: { actor: RequestActor; now: string; newId: () => string; isKnownSatCode?: (code: string) => boolean },
): { state: InvoiceRequestsState; created: InvoiceRequest[]; skipped: SkippedRequest[] } {
  const pendingAll = state.requests.filter(r => r.status === 'pendiente');
  const pendingFacturas = new Set(pendingAll.filter(r => r.type === 'factura').map(r => r.orderId));
  let pendingCount = pendingAll.length;
  const created: InvoiceRequest[] = [];
  const skipped: SkippedRequest[] = [];
  for (const draft of drafts) {
    const order = orders.find(o => o.id === draft.orderId);
    const skip = (reason: string) => skipped.push({ orderId: draft.orderId, orderName: order?.name ?? null, reason });
    if (!order) { skip('La orden ya no está disponible en el catálogo.'); continue; }
    if (draft.type === 'factura' && !allowsPartialInvoice(order.partner_name) && pendingFacturas.has(order.id)) { skip(`Ya hay una solicitud pendiente de factura para ${order.name}.`); continue; }
    if (pendingCount >= MAX_PENDING) { skip('Hay demasiadas solicitudes pendientes; pide a facturación que marque las que ya están hechas.'); continue; }
    const pendingForOrder = [...pendingAll, ...created].filter(r => r.orderId === order.id);
    const result = buildRequest(draft, order, pendingForOrder, ctx.newId(), ctx.actor, ctx.now, ctx.isKnownSatCode);
    if ('reason' in result) { skip(result.reason); continue; }
    if (draft.type === 'factura') pendingFacturas.add(order.id);
    pendingCount += 1;
    created.push(result.request);
  }
  if (created.length === 0) return { state, created, skipped };
  const next = trim({
    requests: [...[...created].reverse(), ...state.requests],
    updatedAt: ctx.now,
    ...(state.idempotencyKeys ? { idempotencyKeys: state.idempotencyKeys } : {}),
  });
  if (utf8ByteLength(JSON.stringify(next)) > HARD_MAX_STATE_BYTES) {
    throw new Error('El registro de solicitudes alcanzó el tamaño máximo permitido. Marca solicitudes antiguas como hechas.');
  }
  return { state: next, created, skipped };
}

export function markInvoiceRequestDone(
  state: InvoiceRequestsState,
  id: string,
  ctx: { actor: RequestActor; now: string },
): InvoiceRequestsState {
  const target = state.requests.find(r => r.id === id);
  if (!target) throw new Error('No se encontró la solicitud.');
  if (target.status === 'hecha') return state;
  const updated: InvoiceRequest = { ...target, status: 'hecha', doneBy: ctx.actor, doneAt: ctx.now };
  return trim({
    requests: state.requests.map(r => (r === target ? updated : r)),
    updatedAt: ctx.now,
    ...(state.idempotencyKeys ? { idempotencyKeys: state.idempotencyKeys } : {}),
  });
}

/** Lo mínimo de una orden de Odoo para saber si una solicitud ya quedó hecha. */
export interface OdooOrderSnapshot {
  id: number;
  invoice_status: string;
  state: string;
  customer_reference?: string | null;
  purchase_order?: string | null;
  requisitor?: string | null;
  note?: string | null;
  lines: Array<{ id: number; delivered: number; invoiced: number }>;
  /** Remisiones de salida; `date_done` viene de Odoo en UTC ("YYYY-MM-DD HH:MM:SS"). */
  deliveries?: Array<{ name: string; state: string; date_done: string | null }>;
}
export interface OdooOrderMetaSnapshot {
  id: number;
  customer_reference?: string | null;
  purchase_order?: string | null;
  requisitor?: string | null;
  note?: string | null;
}
export interface LineProgress { lineId: number; done: number; qty: number }
/** Avance en Odoo por solicitud pendiente (id → partidas). Se calcula al vuelo, no se guarda. */
export type RequestsProgress = Record<string, LineProgress[]>;
export const ODOO_AUTO_ACTOR: RequestActor = { uid: 'odoo-auto', email: null, name: 'Odoo (automático)' };

/**
 * Marca "hecha" lo que Odoo ya cumplió: remisión = entregado desde que se pidió; factura parcial =
 * facturado desde que se pidió; factura completa = orden `invoiced`. Varias solicitudes de la misma
 * partida se reparten por orden de llegada (cursor): una entrega no completa dos solicitudes.
 * Factura de la orden completa sin facturar pero con una remisión hecha después de pedirla = hecha
 * con `resolvedWithDelivery` (se remisionó en vez de facturar).
 * Sin foto de cantidades, con la orden cancelada o ausente, la solicitud queda como está.
 */
export function reconcileWithOdoo(
  state: InvoiceRequestsState,
  orders: OdooOrderSnapshot[],
  now: string,
): { state: InvoiceRequestsState; progress: RequestsProgress } {
  const byId = new Map(orders.map(o => [o.id, o]));
  const cursors = new Map<string, number>();
  const progress: RequestsProgress = {};
  const doneIds = new Set<string>();
  const remitted = new Map<string, string>();
  // El estado guarda la más reciente primero: al revés = orden de llegada.
  for (let i = state.requests.length - 1; i >= 0; i--) {
    const r = state.requests[i];
    if (r.status !== 'pendiente') continue;
    const order = byId.get(r.orderId);
    if (!order || order.state === 'cancel') continue;
    if (r.type === 'factura' && (!r.lines || r.partial === false) && order.invoice_status !== 'invoiced') {
      const delivery = order.deliveries?.find(d => d.state === 'done' && d.date_done
        && Date.parse(`${d.date_done.replace(' ', 'T')}Z`) >= Date.parse(r.requestedAt));
      if (delivery) {
        doneIds.add(r.id);
        remitted.set(r.id, delivery.name);
        continue;
      }
    }
    if (!r.lines) {
      if (r.type === 'factura' && order.invoice_status === 'invoiced') doneIds.add(r.id);
      continue;
    }
    const field = r.type === 'remision' ? 'delivered' : 'invoiced';
    const lines: LineProgress[] = [];
    let complete = true;
    for (const l of r.lines) {
      const base = r.type === 'remision' ? l.deliveredAtRequest : l.invoicedAtRequest;
      const line = order.lines.find(ol => ol.id === l.lineId);
      if (base === undefined || !line) { complete = false; continue; }
      const key = `${field}:${r.orderId}:${l.lineId}`;
      const start = Math.max(base, cursors.get(key) ?? -Infinity);
      const done = round6(Math.min(l.qty, Math.max(0, line[field] - start)));
      cursors.set(key, start + done);
      lines.push({ lineId: l.lineId, done, qty: l.qty });
      if (done < l.qty - EPS) complete = false;
    }
    if (complete) doneIds.add(r.id);
    else if (lines.length > 0) progress[r.id] = lines;
  }
  if (doneIds.size === 0) return { state, progress };
  const requests = state.requests.map(r => (doneIds.has(r.id) ? { ...r, status: 'hecha' as const, doneBy: ODOO_AUTO_ACTOR, doneAt: now, ...(remitted.has(r.id) ? { resolvedWithDelivery: remitted.get(r.id) } : {}) } : r));
  return { state: trim({ requests, updatedAt: now }), progress };
}

/**
 * Órdenes de Odoo de las solicitudes pendientes: del catálogo por facturar (con caché) y, las que
 * ya salieron de él (p. ej. facturadas completas), buscadas por id. Un fallo de Odoo se propaga.
 */
export async function loadOrderSnapshots(
  state: InvoiceRequestsState,
  deps: {
    fetchCached: () => Promise<{ orders: OdooOrderSnapshot[] }>;
    fetchByIds: (ids: number[]) => Promise<OdooOrderSnapshot[]>;
  },
): Promise<OdooOrderSnapshot[]> {
  const wanted = new Set(state.requests.filter(r => r.status === 'pendiente').map(r => r.orderId));
  if (wanted.size === 0) return [];
  const found = (await deps.fetchCached()).orders.filter(o => wanted.has(o.id));
  const missing = [...wanted].filter(id => !found.some(o => o.id === id));
  return missing.length > 0 ? [...found, ...await deps.fetchByIds(missing)] : found;
}

export function pendingRequestsByOrder(state: InvoiceRequestsState): Map<number, InvoiceRequest[]> {
  const map = new Map<number, InvoiceRequest[]>();
  for (const r of state.requests) {
    if (r.status !== 'pendiente') continue;
    const list = map.get(r.orderId);
    if (list) list.push(r);
    else map.set(r.orderId, [r]);
  }
  return map;
}

/** IDs de órdenes con solicitudes legadas (`requester === undefined`) aún no cargadas en `loadedIds`. */
export function missingMetaOrderIds(state: InvoiceRequestsState, loadedIds: ReadonlySet<number>): number[] {
  const missing = new Set<number>();
  for (const r of state.requests) {
    if (r.requester === undefined && !loadedIds.has(r.orderId)) {
      missing.add(r.orderId);
    }
  }
  return [...missing];
}

/** Rellena PO y requisitor en solicitudes legadas o pendientes incompletas desde snapshots de Odoo. */
export function backfillRequestMeta(
  state: InvoiceRequestsState,
  orders: OdooOrderMetaSnapshot[],
  checkedIds: ReadonlySet<number>,
  now: string,
): InvoiceRequestsState {
  const byId = new Map(orders.map(o => [o.id, o]));
  let changed = false;
  const requests = state.requests.map(r => {
    const needsBackfill = r.requester === undefined || (r.status === 'pendiente' && (!r.customerReference || !r.requester));
    if (!needsBackfill) return r;
    const order = byId.get(r.orderId);
    if (order) {
      const meta = extractOrderNoteMeta(order);
      const nextRef = r.customerReference || order.customer_reference?.trim() || meta.poNumber;
      const nextReq = r.requester || clampRequester(meta.clientContact);
      if (nextRef !== r.customerReference || nextReq !== r.requester) {
        changed = true;
        return { ...r, customerReference: nextRef, requester: nextReq };
      }
      return r;
    }
    if (r.requester === undefined && checkedIds.has(r.orderId)) {
      changed = true;
      return { ...r, requester: null };
    }
    return r;
  });
  if (!changed) return state;
  return trim({ requests, updatedAt: now });
}
