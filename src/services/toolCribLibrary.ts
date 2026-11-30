/**
 * Acceso a la biblioteca de planos Tool Crib en Firestore `(default)`: colecciones
 * y campos de SMV Vision (`toolcribParts`, `toolcribDrawings`, `toolcribPrintLogs`,
 * `partAliases`). Las reglas ya existen en Vision: cualquier cuenta real lee/escribe.
 */
import {
  addDoc, collection, deleteDoc, doc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc, where, type Timestamp,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { isValidPlanoOtMask, MAX_OT_MASKS, sanitizeSavedMasks, type PlanoOtMask } from './planoOt';
import {
  buildAliasDocId,
  extractAliasCustomer,
  normalizeAliasKey,
  type DrawingView,
  type PartAlias,
} from './toolCribMatching';
import type { PrintLog } from './toolCribPrintIndex';
import type { PrintLogPayload } from './toolCribPrintRun';
import { normalizeSet, type ToolCribSet } from './toolCribSets';
import { TOOL_CRIB_CUSTOMERS } from './toolCrib';

export { buildPrintedIndex, printedKey, type PrintLog } from './toolCribPrintIndex';

const PARTS = 'toolcribParts';
const DRAWINGS = 'toolcribDrawings';
const LOGS = 'toolcribPrintLogs';
const ALIASES = 'partAliases';
const SETS = 'toolcribSets';
const LIMIT = 2000;
const SETS_LIMIT = 500;
const IN_BATCH = 30;
const PRINT_ORIGIN = 'toolcrib-v1-ui';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const iso = (v: unknown): string | null =>
  v && typeof (v as Timestamp).toDate === 'function' ? (v as Timestamp).toDate().toISOString() : null;

/** Partes activas de los clientes Tool Crib con su plano activo más reciente (2 consultas, join en memoria). */
export async function loadLibrary(): Promise<DrawingView[]> {
  const [parts, drawings] = await Promise.all([
    getDocs(query(collection(db, PARTS), where('status', '==', 'active'), where('customer', 'in', [...TOOL_CRIB_CUSTOMERS]), limit(LIMIT))),
    getDocs(query(collection(db, DRAWINGS), where('isActive', '==', true), limit(LIMIT))),
  ]);
  if (parts.size >= LIMIT || drawings.size >= LIMIT) {
    console.warn('[toolcrib] loadLibrary alcanzó el límite de lectura; algunos planos podrían quedar fuera.', {
      parts: parts.size,
      drawings: drawings.size,
    });
  }

  const latest = new Map<string, { id: string; created: string; data: Record<string, unknown> }>();
  drawings.forEach(d => {
    const data = d.data();
    const partId = str(data.partId);
    if (!partId) return;
    const created = iso(data.createdAtUTC) ?? '';
    const prev = latest.get(partId);
    if (!prev || created > prev.created) latest.set(partId, { id: d.id, created, data });
  });

  const views: DrawingView[] = [];
  parts.forEach(p => {
    const d = latest.get(p.id);
    if (!d) return;
    const pdf = str(d.data.pdfUrl);
    const defaultMasks = sanitizeSavedMasks(d.data.defaultMasks);
    views.push({
      partId: p.id,
      partNumber: str(p.data().partNumber),
      customer: str(p.data().customer),
      description: str(p.data().description),
      drawingId: d.id,
      revision: str(d.data.revision),
      sourcePath: str(d.data.sourcePath),
      pdfUrl: pdf || null,
      ...(defaultMasks.length > 0 ? { defaultMasks } : {}),
    });
  });
  return views;
}

export async function loadAliases(): Promise<PartAlias[]> {
  const snap = await getDocs(query(collection(db, ALIASES), limit(LIMIT)));
  if (snap.size >= LIMIT) {
    console.warn('[toolcrib] loadAliases alcanzó el límite de lectura; algunos alias podrían quedar fuera.', {
      aliases: snap.size,
    });
  }
  const out: PartAlias[] = [];
  snap.forEach(d => {
    const data = d.data();
    if (typeof data.pattern === 'string' && typeof data.partNumber === 'string' && typeof data.drawingId === 'string') {
      out.push({
        id: d.id,
        pattern: data.pattern,
        partNumber: data.partNumber,
        drawingId: data.drawingId,
        customer: extractAliasCustomer(d.id, data.customer),
      });
    }
  });
  return out;
}

/** Juegos y pares guardados en `toolcribSets` (solo lectura). */
export async function loadSets(): Promise<ToolCribSet[]> {
  const snap = await getDocs(query(collection(db, SETS), limit(SETS_LIMIT)));
  const sets: ToolCribSet[] = [];
  snap.forEach(d => {
    const set = normalizeSet({ ...(d.data() as Record<string, unknown>), id: d.id });
    if (set) sets.push(set);
  });
  return sets;
}

/** Guarda "esta partida usa este plano" (o `drawingId: ""` para marcar sin plano). */
export async function savePartAlias(input: {
  pattern: string;
  partNumber: string;
  drawingId: string;
  customer?: string | null;
  allowEmptyDrawing?: boolean;
}): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Inicia sesión para guardar el plano.');
  const pattern = normalizeAliasKey(input.pattern);
  const drawingId = input.drawingId.trim();
  const partNumber = input.partNumber.trim().toUpperCase() || (input.allowEmptyDrawing ? 'SIN_PLANO' : '');
  if (!pattern || !partNumber || (!drawingId && !input.allowEmptyDrawing)) {
    throw new Error('Faltan datos para guardar el plano.');
  }
  const id = buildAliasDocId(pattern, input.customer);
  // Se codifica el cliente en el ID y se mantienen los 6 campos base para no fallar si las reglas aún no se despliegan.
  await setDoc(doc(db, ALIASES, id), {
    pattern,
    partNumber,
    drawingId,
    createdByUid: uid,
    createdAtUTC: serverTimestamp(),
    updatedAtUTC: serverTimestamp(),
  }, { merge: true });
}

/** Elimina un alias manual de `partAliases`. */
export async function deletePartAlias(aliasId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Inicia sesión para quitar el vínculo.');
  if (!aliasId.trim()) throw new Error('Falta el identificador del vínculo.');
  await deleteDoc(doc(db, ALIASES, aliasId.trim()));
}

/** Guarda los recuadros de borrado predeterminados para esta revisión (`drawingId`). */
export async function saveDrawingDefaultMasks(drawingId: string, masks: readonly PlanoOtMask[]): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Inicia sesión para guardar los recuadros.');
  if (!drawingId.trim()) throw new Error('Falta el identificador del plano.');
  if (masks.length > MAX_OT_MASKS) throw new Error(`Máximo ${MAX_OT_MASKS} recuadros por plano.`);
  if (masks.some(m => !isValidPlanoOtMask(m))) throw new Error('Hay un recuadro de borrado inválido.');
  await updateDoc(doc(db, DRAWINGS, drawingId.trim()), {
    defaultMasks: masks.map(m => ({ x: m.x, y: m.y, width: m.width, height: m.height })),
    masksUpdatedAtUTC: serverTimestamp(),
    masksUpdatedByUid: uid,
  });
}

/** Bitácora de las SO dadas, en lotes de 30 (límite de `in`); sin orderBy para no pedir índice. */
export async function loadPrintLogs(orderRefs: string[]): Promise<PrintLog[]> {
  const refs = [...new Set(orderRefs.filter(Boolean))];
  const batches: string[][] = [];
  for (let i = 0; i < refs.length; i += IN_BATCH) batches.push(refs.slice(i, i + IN_BATCH));
  const snaps = await Promise.all(batches.map(b => getDocs(query(collection(db, LOGS), where('orderRef', 'in', b)))));
  const logs: PrintLog[] = [];
  for (const snap of snaps) {
    snap.forEach(d => {
      const data = d.data();
      logs.push({
        id: d.id,
        drawingId: str(data.drawingId),
        partId: str(data.partId),
        copies: typeof data.copies === 'number' ? data.copies : 1,
        orderRef: typeof data.orderRef === 'string' ? data.orderRef : null,
        printedByUid: typeof data.printedByUid === 'string' ? data.printedByUid : null,
        printedAtUTC: iso(data.printedAtUTC),
      });
    });
  }
  return logs;
}

/** Escribe un log de impresión. Lanza si falla; el uid sale siempre de la sesión. */
export async function recordPrintLog(input: PrintLogPayload): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Inicia sesión para registrar la impresión.');
  if (!Number.isInteger(input.copies) || input.copies < 1 || input.copies > 50) throw new Error('Copias inválidas.');
  if (!input.orderRef || input.orderRef.length > 128) throw new Error('Orden inválida.');
  await addDoc(collection(db, LOGS), {
    drawingId: input.drawingId,
    partId: input.partId,
    copies: input.copies,
    orderRef: input.orderRef,
    origin: PRINT_ORIGIN,
    printedByUid: uid,
    printedAtUTC: serverTimestamp(),
    ...(input.drawingRevision ? { drawingRevision: input.drawingRevision } : {}),
    ...(input.matchVia ? { matchVia: input.matchVia } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    ...(typeof input.isoEmbedded === 'boolean' ? { isoEmbedded: input.isoEmbedded } : {}),
    ...(typeof input.masksCount === 'number' ? { masksCount: input.masksCount } : {}),
  });
}
