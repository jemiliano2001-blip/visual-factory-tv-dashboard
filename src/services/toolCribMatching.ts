/**
 * Ligado partida Tool Crib ↔ plano de la biblioteca. Portado de SMV Vision
 * (`src/lib/matching.ts`, `aliasKey.ts`): mismos umbrales y veto por identificadores.
 * Cambio deliberado: si dos partes distintas empatan en el mejor puntaje, la
 * partida queda "ambigua" en vez de tomar la primera en silencio.
 */
import type { PlanoOtMask } from './planoOt';
import { TOOL_CRIB_CUSTOMERS, toolCribCustomerKey, type ToolCribLine } from './toolCrib';
import { findCompanionDrawings, getMemberOrder } from './toolCribCompanions';
import { canonicalPartNumber, pickPreferredView, type CompanionInfo, type ToolCribSet } from './toolCribSets';

export const MIN_BLUEPRINT_MATCH_SCORE = 80;

export interface DrawingView {
  partId: string;
  partNumber: string;
  customer: string;
  description: string;
  drawingId: string;
  revision: string;
  sourcePath: string;
  pdfUrl: string | null;
  defaultMasks?: PlanoOtMask[];
}

export interface PartAlias {
  id: string;
  pattern: string;
  partNumber: string;
  drawingId: string;
  customer?: string | null;
}

export type DrawingResolution =
  | {
      kind: 'match';
      view: DrawingView;
      isoView: DrawingView | null;
      isIsoOnly: boolean;
      via: 'alias' | 'exact' | 'fuzzy';
      score: number;
      companions: CompanionInfo[];
      aliasId?: string;
      upgradedFromIsoAlias?: boolean;
    }
  | { kind: 'ambiguous'; candidates: DrawingView[] }
  | { kind: 'none'; unlinkedAliasId?: string };

interface Signals {
  identifiers: string[];
  descriptors: string[];
}

const COMMON_STOP_WORDS = new Set([
  'PART', 'NUMBER', 'DRAWING', 'REV', 'REVISION', 'SUPRAJIT', 'TOOL', 'CRIB', 'PIEZA', 'CODIGO',
  'DETALLE', 'ENSAMBLE', 'ASSEMBLY', 'DETAIL', 'SCALE', 'ESCALA', 'SHEET', 'HOJA', 'CLIENTE', 'CUSTOMER',
  'FABRICACION', 'FABRICAR', 'MAQUINADO', 'MAQUINAR', 'MAQUILA', 'MAQUILADO', 'MODIFICACION', 'MODIFICAR',
  'REPARACION', 'REPARAR', 'RETRABAJO', 'AJUSTE', 'MANTENIMIENTO', 'SERVICIO', 'TRABAJO', 'ELABORACION',
  'PRODUCCION', 'DESARROLLO', 'RECTIFICADO', 'AFILADO', 'CORTE', 'TRATAMIENTO', 'TEMPLE', 'PULIDO',
  'PARA', 'CON', 'POR', 'SIN', 'DEL', 'LOS', 'LAS', 'UNA', 'UNO', 'UNOS', 'UNAS', 'SOBRE', 'ENTRE', 'TIPO',
  'FOR', 'WITH', 'WITHOUT', 'FROM', 'THE', 'AND',
  'TALLER', 'SHOP', 'GENERAL', 'PIEZAS', 'ITEM', 'ITEMS', 'REF', 'LINEA', 'ORDEN', 'PEDIDO', 'SOLICITUD', 'SMV',
]);

/** NFD, mayúsculas, solo A-Z0-9-/. y espacios colapsados. */
export function normalizeAliasKey(pattern: string): string {
  return pattern
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\-/. ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStrongToken(token: string): boolean {
  return /\d{4,}/.test(token) || (/[A-Z]/.test(token) && /\d/.test(token) && token.length >= 3);
}

function compactPartIdentifier(value: string): string {
  return value.replace(/[^A-Z0-9]/g, '').replace(/REV\d*$/g, '');
}

function symmetryBase(compact: string): string | null {
  const base = compact.replace(/(?:LH|RH|IZQ|DER)$/g, '');
  return base.length >= 5 && /\d/.test(base) && base !== compact ? base : null;
}

function extractPartIdentifiers(value: string): string[] {
  const normalized = normalizeAliasKey(value);
  if (!normalized) return [];
  const ids = new Set<string>();
  const candidates = [
    ...(normalized.match(/[A-Z0-9]+(?:[-/.][A-Z0-9]+)+/g) ?? []),
    ...(normalized.match(/[A-Z0-9]{5,}/g) ?? []),
  ];
  for (const candidate of candidates) {
    const compact = compactPartIdentifier(candidate);
    if (compact.length >= 5 && /\d/.test(compact)) {
      ids.add(compact);
      const base = symmetryBase(compact);
      if (base) ids.add(base);
    }
  }
  return [...ids];
}

function descriptiveTokens(value: string): string[] {
  return normalizeAliasKey(value)
    .split(/[^A-Z0-9]+/g)
    .filter(t => t.length >= 3 && /[A-Z]/.test(t) && !/\d{3,}/.test(t) && !COMMON_STOP_WORDS.has(t));
}

function hasStrongIdentifierMatch(a: string[], b: string[]): boolean {
  return a.some(x => b.some(y => x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)))));
}

function lineSignals(line: ToolCribLine): Signals {
  const ids = new Set<string>();
  if (line.partNumber) extractPartIdentifiers(line.partNumber).forEach(id => ids.add(id));
  extractPartIdentifiers(line.line.name).forEach(id => ids.add(id));
  return { identifiers: [...ids], descriptors: descriptiveTokens(line.line.name) };
}

function viewSignals(view: DrawingView): Signals {
  const ids = new Set<string>();
  const tokens = new Set<string>();
  for (const text of [view.partNumber, view.description, view.sourcePath]) {
    extractPartIdentifiers(text).forEach(id => ids.add(id));
    descriptiveTokens(text).forEach(t => tokens.add(t));
  }
  return { identifiers: [...ids], descriptors: [...tokens] };
}

function scoreMatch(order: Signals, candidate: Signals): number {
  if (order.identifiers.length > 0 && candidate.identifiers.length > 0) {
    return hasStrongIdentifierMatch(order.identifiers, candidate.identifiers) ? 95 : 0;
  }
  const a = new Set(order.descriptors);
  const b = new Set(candidate.descriptors);
  const shared = [...a].filter(t => b.has(t));
  if (shared.length === 0) return 0;
  const overlap = shared.length / Math.min(a.size, b.size);
  const strong = shared.some(isStrongToken);
  if (overlap === 1 && shared.length >= 2) return 90;
  if (strong && overlap >= 0.6) return 85;
  if (shared.length >= 2 && overlap >= 0.5) return 82;
  if (strong && overlap >= 0.75) return 80;
  return 0;
}

export function isIsoDrawingView(view: DrawingView): boolean {
  const part = view.partNumber.trim();
  const file = view.sourcePath.trim().split(/[\\/]/).pop() ?? '';
  return /\.iso$/i.test(part) || /\.iso(?:\.pdf)?$/i.test(file);
}

/** Extrae el cliente de un alias (campo explícito o prefijo `<CLIENTE>__` en el ID). */
export function extractAliasCustomer(aliasId: string, explicitCustomer?: unknown): string | null {
  if (typeof explicitCustomer === 'string' && explicitCustomer.trim()) {
    return explicitCustomer.trim().toUpperCase();
  }
  const upperId = aliasId.toUpperCase();
  for (const c of TOOL_CRIB_CUSTOMERS) {
    if (upperId.startsWith(`${c}__`)) return c;
  }
  return null;
}

/** ID determinista de `partAliases`, acotado por cliente cuando se proporciona. */
export function buildAliasDocId(pattern: string, customer?: string | null): string {
  const slug = normalizeAliasKey(pattern).replace(/[^A-Z0-9]/g, '_');
  const cust = customer?.trim().toUpperCase();
  if (cust) return `${cust}__${slug}`.slice(0, 100);
  return slug.slice(0, 100);
}

/** Localiza la vista isométrica hermana del mismo cliente y número de parte canónico. */
export function findIsoSibling(view: DrawingView, sameCustomerViews: readonly DrawingView[]): DrawingView | null {
  const key = canonicalPartNumber(view.partNumber);
  const candidates = sameCustomerViews.filter(v => isIsoDrawingView(v) && canonicalPartNumber(v.partNumber) === key);
  return pickPreferredView(candidates) ?? (isIsoDrawingView(view) ? view : null);
}

/** Localiza el plano acotado (CAD) hermano del mismo cliente y número de parte canónico. */
export function findCadSibling(isoView: DrawingView, sameCustomerViews: readonly DrawingView[]): DrawingView | null {
  const key = canonicalPartNumber(isoView.partNumber);
  const candidates = sameCustomerViews.filter(v => !isIsoDrawingView(v) && canonicalPartNumber(v.partNumber) === key);
  return pickPreferredView(candidates);
}

/** Una vista por parte: si hay varias revisiones activas, la de revisión mayor. */
function collapseByPart(library: readonly DrawingView[]): DrawingView[] {
  const byPart = new Map<string, DrawingView>();
  for (const v of library) {
    const prev = byPart.get(v.partId);
    if (!prev || v.revision > prev.revision) byPart.set(v.partId, v);
  }
  return [...byPart.values()];
}

export function resolveLineDrawing(
  line: ToolCribLine,
  library: readonly DrawingView[],
  aliases: readonly PartAlias[],
  sets: readonly ToolCribSet[] = [],
): DrawingResolution {
  // Solo planos del mismo cliente: el mismo número de parte puede existir en dos clientes.
  const customer = toolCribCustomerKey(line.order.partner_name);
  const views = collapseByPart(library.filter(v => v.customer === customer));

  const keys = [line.partNumber ?? '', line.line.name].map(normalizeAliasKey).filter(Boolean);
  const matchingAliases = aliases.filter(a => keys.includes(normalizeAliasKey(a.pattern)));
  const alias =
    matchingAliases.find(a => Boolean(customer) && a.customer === customer)
    ?? matchingAliases.find(a =>
      !a.customer
      && (!a.drawingId
        || views.some(v => v.drawingId === a.drawingId)
        || !library.some(v => v.drawingId === a.drawingId && v.customer !== customer)),
    );

  if (alias) {
    const aliased = alias.drawingId ? views.find(v => v.drawingId === alias.drawingId) : undefined;
    if (!aliased) {
      // Alias vacío ("sin plano") o apuntando a un plano inactivo/borrado: no vuelve al automático.
      return { kind: 'none', unlinkedAliasId: alias.id };
    }
    if (isIsoDrawingView(aliased)) {
      const cadSibling = findCadSibling(aliased, views);
      if (cadSibling && (cadSibling.pdfUrl || !aliased.pdfUrl)) {
        return {
          kind: 'match',
          view: cadSibling,
          isoView: aliased,
          isIsoOnly: false,
          via: 'alias',
          score: 100,
          companions: findCompanionDrawings(cadSibling, views, sets),
          aliasId: alias.id,
          upgradedFromIsoAlias: true,
        };
      }
      return {
        kind: 'match',
        view: aliased,
        isoView: aliased,
        isIsoOnly: true,
        via: 'alias',
        score: 100,
        companions: findCompanionDrawings(aliased, views, sets),
        aliasId: alias.id,
      };
    }
    return {
      kind: 'match',
      view: aliased,
      isoView: findIsoSibling(aliased, views),
      isIsoOnly: false,
      via: 'alias',
      score: 100,
      companions: findCompanionDrawings(aliased, views, sets),
      aliasId: alias.id,
    };
  }

  const order = lineSignals(line);
  const scored = views
    .map(view => ({ view, score: scoreMatch(order, viewSignals(view)) }))
    .filter(s => s.score >= MIN_BLUEPRINT_MATCH_SCORE);
  if (scored.length === 0) return { kind: 'none' };

  // CAD-first: el taller imprime el plano acotado; solo cae a .iso si no existe CAD.
  const cad = scored.filter(s => !isIsoDrawingView(s.view));
  const pool = cad.length > 0 ? cad : scored;
  const best = Math.max(...pool.map(s => s.score));
  const top = pool.filter(s => s.score === best);
  const via: 'exact' | 'fuzzy' = best >= 95 ? 'exact' : 'fuzzy';
  if (top.length > 1) {
    const ordered = [...top].sort((a, b) =>
      getMemberOrder(a.view.partNumber, sets) - getMemberOrder(b.view.partNumber, sets)
      || a.view.partNumber.localeCompare(b.view.partNumber),
    );
    const primary = ordered[0].view;
    const companions = findCompanionDrawings(primary, views, sets);
    const companionDrawingIds = new Set(companions.map(c => c.view.drawingId));
    const companionPartIds = new Set(companions.map(c => c.view.partId));
    const companionCanonicals = new Set(companions.map(c => canonicalPartNumber(c.view.partNumber)));
    const allMembersOfSameSet = ordered.slice(1).every(s =>
      companionDrawingIds.has(s.view.drawingId)
      || companionPartIds.has(s.view.partId)
      || companionCanonicals.has(canonicalPartNumber(s.view.partNumber)),
    );
    if (allMembersOfSameSet) {
      return {
        kind: 'match',
        view: primary,
        isoView: findIsoSibling(primary, views),
        isIsoOnly: isIsoDrawingView(primary),
        via,
        score: best,
        companions,
      };
    }
    return { kind: 'ambiguous', candidates: top.map(s => s.view).sort((a, b) => a.partNumber.localeCompare(b.partNumber)) };
  }
  const single = top[0].view;
  return {
    kind: 'match',
    view: single,
    isoView: findIsoSibling(single, views),
    isIsoOnly: isIsoDrawingView(single),
    via,
    score: best,
    companions: findCompanionDrawings(single, views, sets),
  };
}
