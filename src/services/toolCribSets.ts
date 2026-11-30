/**
 * Juegos (pares, hojas, complementos) guardados por el operador en `toolcribSets`.
 * Lógica pura: sin Firebase ni React.
 */
import { isIsoDrawingView, type DrawingView } from './toolCribMatching';

export type ToolCribSetType = 'par' | 'hoja' | 'complemento' | 'variante';

export interface ToolCribSetMember {
  partNumber: string;
  rol: string;
  orden: number;
  cantidadPorJuego: number;
}

export interface ToolCribSet {
  id: string;
  nombre: string;
  tipo: ToolCribSetType;
  miembros: ToolCribSetMember[];
}

export type CompanionType = 'sheet' | 'pair' | 'complement' | 'variant';

export interface CompanionInfo {
  view: DrawingView;
  type: CompanionType;
  label: string;
  order: number;
  cantidadPorJuego: number;
}

export const MAX_SET_MEMBERS = 8;

const SET_TYPES: readonly ToolCribSetType[] = ['par', 'hoja', 'complemento', 'variante'];
const TYPE_MAP: Record<ToolCribSetType, CompanionType> = {
  par: 'pair',
  hoja: 'sheet',
  complemento: 'complement',
  variante: 'variant',
};

/** Número de parte canónico: quita el sufijo `.ISO` de catálogo. */
export function canonicalPartNumber(partNumber: string): string {
  return partNumber.trim().toUpperCase().replace(/\.ISO$/i, '');
}

export function setPartKey(partNumber: string): string {
  return canonicalPartNumber(partNumber).trim();
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Valida un documento de Firestore `toolcribSets`; null si no se puede rescatar. */
export function normalizeSet(raw: unknown): ToolCribSet | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const id = asString(data.id);
  const nombre = asString(data.nombre).slice(0, 100);
  const tipo = data.tipo as ToolCribSetType;
  if (!id || !nombre || !SET_TYPES.includes(tipo)) return null;
  if (!Array.isArray(data.miembros)) return null;
  if (data.miembros.length < 2 || data.miembros.length > MAX_SET_MEMBERS) return null;

  const seen = new Set<string>();
  const miembros: ToolCribSetMember[] = [];
  for (const item of data.miembros) {
    if (!item || typeof item !== 'object') return null;
    const m = item as Record<string, unknown>;
    const partNumber = setPartKey(asString(m.partNumber));
    if (!partNumber || seen.has(partNumber)) return null;
    seen.add(partNumber);
    const cantidad = typeof m.cantidadPorJuego === 'number' ? m.cantidadPorJuego : 1;
    miembros.push({
      partNumber,
      rol: asString(m.rol).slice(0, 60),
      orden: Number.isFinite(m.orden) ? Number(m.orden) : miembros.length + 1,
      cantidadPorJuego: Number.isInteger(cantidad) && cantidad >= 1 && cantidad <= 99 ? cantidad : 1,
    });
  }
  return { id, nombre, tipo, miembros };
}

export function findSavedSetForPart(partNumber: string, sets: readonly ToolCribSet[]): ToolCribSet | null {
  const key = setPartKey(partNumber);
  return sets.find((set) => set.miembros.some((m) => m.partNumber === key)) ?? null;
}

export function baseQuantityFactor(partNumber: string, sets: readonly ToolCribSet[]): number {
  const set = findSavedSetForPart(partNumber, sets);
  const key = setPartKey(partNumber);
  return set?.miembros.find((m) => m.partNumber === key)?.cantidadPorJuego ?? 1;
}

export function quantityForMember(juegos: number, cantidadPorJuego: number): number {
  return Math.round(juegos * cantidadPorJuego);
}

/** Prefiere el dibujo con PDF accesible y la revisión mayor. */
export function pickPreferredView(views: readonly DrawingView[]): DrawingView | null {
  if (views.length === 0) return null;
  return views.reduce((best, current) => {
    const bestPdf = best.pdfUrl ? 1 : 0;
    const curPdf = current.pdfUrl ? 1 : 0;
    if (bestPdf !== curPdf) return curPdf > bestPdf ? current : best;
    return current.revision > best.revision ? current : best;
  });
}

/**
 * Compañeros de `base` según un juego guardado (mismo cliente, sin ISOs).
 * `null` = la pieza no está en ningún juego guardado (el llamador usa las reglas fijas).
 * `[]` = está en un juego, pero sus hermanos no están en el catálogo.
 */
export function companionsFromSet(
  base: DrawingView,
  library: readonly DrawingView[],
  sets: readonly ToolCribSet[],
): CompanionInfo[] | null {
  const set = findSavedSetForPart(base.partNumber, sets);
  if (!set) return null;

  const baseKey = setPartKey(base.partNumber);
  const companions: CompanionInfo[] = [];
  for (const member of set.miembros) {
    if (member.partNumber === baseKey) continue;
    const view = pickPreferredView(
      library.filter(
        (candidate) =>
          candidate.customer === base.customer &&
          !isIsoDrawingView(candidate) &&
          setPartKey(candidate.partNumber) === member.partNumber,
      ),
    );
    if (!view) continue;
    companions.push({
      view,
      type: TYPE_MAP[set.tipo],
      label: member.rol || member.partNumber,
      order: member.orden,
      cantidadPorJuego: member.cantidadPorJuego,
    });
  }
  companions.sort((a, b) => a.order - b.order || a.view.partNumber.localeCompare(b.view.partNumber));
  return companions;
}
