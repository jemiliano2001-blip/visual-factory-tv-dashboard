/**
 * Detección y emparejamiento de planos complementarios, piezas en par y planos de múltiples hojas.
 * Portado de SMV Vision (`src/lib/companionDrawings.ts`) con aislamiento estricto por cliente.
 */
import { isIsoDrawingView, type DrawingView } from './toolCribMatching';
import {
  canonicalPartNumber,
  companionsFromSet,
  findSavedSetForPart,
  pickPreferredView,
  setPartKey,
  type CompanionInfo,
  type CompanionType,
  type ToolCribSet,
} from './toolCribSets';

interface KnownCompanionRule {
  match: RegExp;
  groupKey: string;
  type: CompanionType;
  getLabel: (partNumber: string, isBase: boolean) => string;
  getOrder: (partNumber: string) => number;
}

const KNOWN_RULES: KnownCompanionRule[] = [
  // 1. 90-1012-06 (Punzón de corte - 2 hojas de blueprints)
  {
    match: /^(90-)?1012-0?6(-2)?$/i,
    groupKey: '90-1012-06',
    type: 'sheet',
    getLabel: (p, isBase) => (p.includes('-2') || !isBase ? 'Hoja 2 (Componente secundario)' : 'Hoja 1 (Plano base)'),
    getOrder: (p) => (p.includes('-2') ? 2 : 1),
  },
  // 2. 90-1012-05 (Hex Swage Block - Chico y Grande)
  {
    match: /^(90-)?1012-0?5(-(chico|grande|001))?$/i,
    groupKey: '90-1012-05',
    type: 'pair',
    getLabel: (p) => {
      const upper = p.toUpperCase();
      if (upper.includes('CHICO')) return 'Par: Mitad Chica';
      if (upper.includes('GRANDE')) return 'Par: Mitad Grande';
      return 'Juego 1012-05';
    },
    getOrder: (p) => {
      const upper = p.toUpperCase();
      if (upper.includes('CHICO') || !upper.includes('GRANDE')) return 1;
      return 2;
    },
  },
  // 3. 90-4150-06 (Gavilanes en set - Corto y Largo / Variante A y B)
  {
    match: /^(90-)?4150-0?6(\s*[-_ ]\s*(corto|largo|[ab]))?$/i,
    groupKey: '90-4150-06',
    type: 'pair',
    getLabel: (p) => {
      const upper = p.toUpperCase();
      if (upper.includes('CORTO') || upper.includes('-A') || upper.includes(' -A')) return 'Par: Gavilán Corto (-A)';
      if (upper.includes('LARGO') || upper.includes('-B') || upper.includes(' -B')) return 'Par: Gavilán Largo (-B)';
      return 'Gavilán 4150-06';
    },
    getOrder: (p) => {
      const upper = p.toUpperCase();
      if (upper.includes('CORTO') || upper.includes('-A')) return 1;
      return 2;
    },
  },
  // 4. Navajas Artos 143272 (Base y Complemento)
  {
    match: /(143272|NAVAJA\s*ARTOS)/i,
    groupKey: 'NAVAJA-ARTOS-143272',
    type: 'complement',
    getLabel: (p) => (p.toUpperCase().includes('COMPLEMENTO') ? 'Cuchilla Complemento' : 'Cuchilla Base'),
    getOrder: (p) => (p.toUpperCase().includes('COMPLEMENTO') ? 2 : 1),
  },
];

/**
 * Normaliza un número de parte para extraer la raíz común antes de sufijos de hojas o pares.
 * Ej: "90-1012-06-2" -> "90-1012-06", "4150-06-CORTO" -> "4150-06".
 */
export function extractBasePartRoot(partNumber: string): string {
  let clean = canonicalPartNumber(partNumber).toUpperCase().trim();
  clean = clean.replace(/[-_ ]+(MOD|REV).*$/i, '').trim();
  if (/[-_ ]+(COMPLEMENTO|COMPLEMENT)$/i.test(clean)) {
    return clean.replace(/[-_ ]+(COMPLEMENTO|COMPLEMENT)$/i, '').trim();
  }
  return clean
    .replace(/[-_ ]+(CHICO|GRANDE|CHICA|MAYOR|MENOR)$/i, '')
    .replace(/[-_ ]+(CORTO|LARGO|CORTA|LARGA)$/i, '')
    .replace(/[-_ ]+([AB])$/i, '')
    .replace(/[-_ ]+([2-5])$/i, '')
    .trim();
}

/** Orden preferido dentro del juego/par: juego guardado > regla conocida > heurística genérica. */
export function getMemberOrder(partNumber: string, sets: readonly ToolCribSet[]): number {
  const savedSet = findSavedSetForPart(partNumber, sets);
  if (savedSet) {
    const key = setPartKey(partNumber);
    const member = savedSet.miembros.find((m) => m.partNumber === key);
    if (member) return member.orden;
  }

  const canonical = canonicalPartNumber(partNumber).toUpperCase().trim();
  const knownRule = KNOWN_RULES.find((r) => r.match.test(canonical));
  if (knownRule) return knownRule.getOrder(partNumber);

  if (/[-_ ]+([2-5])$/i.test(canonical)) return Number(canonical.match(/[-_ ]([2-5])$/)?.[1] ?? '2');
  if (/GRANDE|LARGO|[-_ ]B$|COMPLEMENTO/i.test(canonical)) return 2;
  return 1;
}

/** Colapsa múltiples dibujos por parte canónica (prefiriendo el que tiene PDF y mayor revisión). */
function collapseByCanonicalPart(views: readonly DrawingView[]): DrawingView[] {
  const byKey = new Map<string, DrawingView[]>();
  for (const view of views) {
    const key = canonicalPartNumber(view.partNumber);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(view);
    else byKey.set(key, [view]);
  }
  const collapsed: DrawingView[] = [];
  for (const bucket of byKey.values()) {
    const preferred = pickPreferredView(bucket);
    if (preferred) collapsed.push(preferred);
  }
  return collapsed;
}

/**
 * Encuentra todos los planos complementarios (hojas secundarias, pares o complementos)
 * para un plano base dado dentro del mismo cliente del catálogo.
 */
export function findCompanionDrawings(
  base: DrawingView,
  library: readonly DrawingView[],
  sets: readonly ToolCribSet[] = [],
): CompanionInfo[] {
  const sameCustomer = library.filter((v) => v.customer === base.customer);

  // 0. Un juego guardado siempre gana sobre las reglas fijas.
  const saved = companionsFromSet(base, sameCustomer, sets);
  if (saved) return saved;

  const canonicalBase = canonicalPartNumber(base.partNumber).toUpperCase().trim();
  const candidates = collapseByCanonicalPart(
    sameCustomer.filter((v) => v.drawingId !== base.drawingId && !isIsoDrawingView(v)),
  );

  // 1. Revisar si aplica alguna regla de pieza conocida
  const matchedRule = KNOWN_RULES.find((r) => r.match.test(canonicalBase));
  const companions: CompanionInfo[] = [];

  if (matchedRule) {
    for (const view of candidates) {
      const viewPart = canonicalPartNumber(view.partNumber).toUpperCase().trim();
      if (matchedRule.match.test(viewPart) && viewPart !== canonicalBase) {
        companions.push({
          view,
          type: matchedRule.type,
          label: matchedRule.getLabel(view.partNumber, false),
          order: matchedRule.getOrder(view.partNumber),
          cantidadPorJuego: 1,
        });
      }
    }
    if (companions.length > 0) {
      companions.sort((a, b) => a.order - b.order || a.view.partNumber.localeCompare(b.view.partNumber));
      return companions;
    }
  }

  // 2. Reglas genéricas basadas en prefijos y convenciones estándar de SolidWorks/Taller
  const baseRoot = extractBasePartRoot(canonicalBase);
  if (!baseRoot || baseRoot.length < 4) return [];

  for (const view of candidates) {
    const viewPart = canonicalPartNumber(view.partNumber).toUpperCase().trim();
    if (viewPart === canonicalBase) continue;

    const viewRoot = extractBasePartRoot(viewPart);
    if (viewRoot === baseRoot) {
      let type: CompanionType = 'variant';
      let label = view.partNumber;
      let order = 2;

      if (/[-_ ](2|3|4|5)$/i.test(viewPart) || /HOJA\s*2/i.test(view.description || '')) {
        type = 'sheet';
        const sheetNum = viewPart.match(/[-_ ]([2-5])$/)?.[1] ?? '2';
        label = `Hoja ${sheetNum}`;
        order = Number(sheetNum);
      } else if (/CHICO|GRANDE/i.test(viewPart)) {
        type = 'pair';
        label = viewPart.includes('CHICO') ? 'Par: Chico' : 'Par: Grande';
        order = viewPart.includes('CHICO') ? 1 : 2;
      } else if (/CORTO|LARGO/i.test(viewPart) || /[-_ ][AB]$/i.test(viewPart)) {
        type = 'pair';
        label = viewPart.includes('CORTO') || viewPart.endsWith('-A') ? 'Par: Corto (-A)' : 'Par: Largo (-B)';
        order = viewPart.includes('CORTO') || viewPart.endsWith('-A') ? 1 : 2;
      } else if (/COMPLEMENTO/i.test(viewPart) || /COMPLEMENTO/i.test(view.description || '')) {
        type = 'complement';
        label = 'Complemento';
        order = 2;
      }

      companions.push({
        view,
        type,
        label,
        order,
        cantidadPorJuego: 1,
      });
    }
  }

  companions.sort((a, b) => a.order - b.order || a.view.partNumber.localeCompare(b.view.partNumber));
  return companions;
}

/**
 * Resumen legible de los planos que componen una orden o pieza.
 * Ej: "2 planos: 90-1012-06 + 90-1012-06-2 (Hoja 2)"
 */
export function formatCompanionsSummary(basePart: string, companions: readonly CompanionInfo[]): string {
  if (companions.length === 0) return basePart;
  const parts = [basePart, ...companions.map((c) => `${c.view.partNumber} (${c.label})`)];
  return `${companions.length + 1} planos: ${parts.join(' + ')}`;
}
