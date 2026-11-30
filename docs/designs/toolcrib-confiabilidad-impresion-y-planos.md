# Confiabilidad de Impresión y Gestión de Planos (Tool Crib)

* **Author:** jemiliano2001-blip
* **Date:** 2026-11-30

## Overview

Esta iniciativa corrige tres fallos operativos en la sección Tool Crib de `visual-factory-tv-dashboard` para Emiliano (operador diario de Tool Crib), los ingenieros de SMV y Lorena (administración/facturación), tanto en escritorio como en móvil (`useMobile()`):

1. Imprimir el **plano acotado (CAD)** en lugar de la vista isométrica (`.iso`) cuando ambos existen, usando la vista `.iso` hermana dentro de la ficha de pizarrón (`addFichaPage`).
2. Permitir **cambiar o desligar** cualquier plano mal ligado (incluso cuando ya tiene match automático, alias previo o `no-pdf`) con vista previa del PDF bajo demanda antes de guardar.
3. Permitir **múltiples recuadros blancos** (`masks: PlanoOtMask[]`) para cubrir cantidades, fechas, notas o bloques obsoletos que ya trae el plano original.

Se mantiene intacto Odoo ERP, la regla de cero IA, Solicitudes/Facturación (confirmado funcional por Lorena) y la propiedad de reglas en Firebase `smv-brain` (`firestore.rules` para `(default)`, Storage administrado por SMV Hub).

---

## Analysis

El análisis proviene de revisar en paralelo el código actual (`src/services/toolCribMatching.ts`, `toolCribLibrary.ts`, `toolCribSets.ts`, `toolCribCompanions.ts`, `toolCribPrint.ts`, `toolCribPrintIndex.ts`, `toolCribPrintRun.ts`, `toolCribUpload.ts`, `planoOt.ts`, `src/hooks/useToolCribLibrary.ts`, `src/components/admin/ToolCribTab.tsx`, `ToolCribPrintDialog.tsx`, `ToolCribDrawingPicker.tsx`, `PlanoOtPreview.tsx`, `firestore.rules`, `firebase.json` y `shared/firestoreRulesOwnership.test.ts`) bajo las 7 lentes Goldfish.

### 1. Emparejamiento CAD-first e isométrica (`.iso`) en la ficha de pizarrón

- **Causa actual:** `resolveLineDrawing` (`src/services/toolCribMatching.ts`) aplica `const iso = scored.filter(s => isIsoDrawingView(s.view)); const pool = iso.length > 0 ? iso : scored;`. Al mismo tiempo, `toolCribSets.ts` y `toolCribCompanions.ts` filtran `!isIsoDrawingView(...)`, provocando que un juego pueda resolver su plano base como `.iso` y sus compañeros como CAD. En paralelo, `addFichaPage` (`src/services/planoOt.ts`) dibuja un recuadro fijo con el texto `'Sin isometrica'`.
- **Separación CAD vs ISO en el modelo:** `DrawingResolution` (`match`) debe mantener `view` como el plano principal de fabricación (CAD-first, con fallback explícito a `.iso` solo si no existe CAD, acompañado de aviso en UI `"Solo vista isométrica (sin cotas)"`) y exponer por separado `isoView: DrawingView | null` emparejada por `canonicalPartNumber()` y mismo `customer`. No debe mezclarse `.iso` dentro de `companions` para no romper conteos ni badges de pares/juegos.
- **Incrustado vectorial puro en `planoOt.ts`:** Pasar `isoPdfBytes?: Uint8Array | null` por cada ítem (`PrintPdfItem` / `PrintItemSpec`, nunca compartido en `baseStamp` para no repetir el `.iso` de la pieza base en `buildSeparatePairJobs`). `addFichaPage` debe embeber la página 0 del `.iso` con `pdfDoc.embedPage` (reutilizando la normalización de `CropBox` y `/Rotate` de `stampPlanoOt`). Nunca usar `pdfjs-dist` ni `fetch` dentro de `planoOt.ts` para no romper pruebas Node (`tsx --test`) ni mezclar `vendor-pdf-lib` con `vendor-pdfjs` (`vite.config.ts`).
- **Economía y tolerancia a fallos:** Descargar el PDF del `.iso` únicamente cuando `withTicket === true` y exista `isoView.pdfUrl`, reutilizando `pdfCacheRef` en `ToolCribPrintDialog` (sin incluir `Uint8Array` en `resultKey`). Envolver la lectura/incrustado en `try/catch` no bloqueante: si el `.iso` falla, carece de páginas o está dañado, degradar a `"Sin isométrica"` sin abortar la impresión del plano acotado.
- **Riesgo de historial (`toolcribPrintLogs`):** `printedKey(orderRef, partId)` (`toolCribPrintIndex.ts`) indexa por `partId`, y en `toolcribParts` el CAD y el `.iso` son documentos con `partId` distintos. Si `printStateForLine` deja de consultar el `partId` del `.iso`, órdenes activas impresas antes como `.iso` aparecerán como `"Imprimir"` sin historial. Al pasar también `isoView?.partId`, la UI puede mostrar un estado diferenciado: `"Impreso (vista isométrica) — plano acotado disponible"`.
- **Riesgo de `partAliases` heredados apuntando a `.iso`:** `resolveLineDrawing` evalúa `partAliases` antes del scoring automático. Un alias viejo que apunte a un `.iso` seguirá imprimiendo `.iso` salvo que se trate explícitamente (auto-promoción en lectura al CAD hermano con aviso u opción de actualizar el alias, o migración única).
- **Detección de `.iso`:** `isIsoDrawingView` usa `.includes('.iso')` sobre `partNumber` y `sourcePath`; una carpeta padre con `.iso` clasificaría mal un plano CAD. Conviene restringir la detección al sufijo en `partNumber` o nombre de archivo antes de `.pdf`.

### 2. Cambiar / desligar un plano mal ligado y vista previa en el selector

- **Puntos de entrada:** Hoy `PrintCell` (`ToolCribTab.tsx`) solo muestra `Elegir plano` cuando `state.kind` es `none` o `ambiguous`, dejando sin salida a `ready`, `printed` y `no-pdf` (`"Plano sin PDF"`). Conviene habilitar el cambio dentro de `ToolCribPrintDialog` (`form` y `preview`, donde el operador ve el plano real) y habilitarlo también en `no-pdf` más un acceso compacto en `PrintCell` sin saturar filas móviles.
- **Confirmación en dos pasos en `ToolCribDrawingPicker`:** Hoy pulsar una fila ejecuta `savePartAlias` de inmediato sin previsualizar el PDF, causando errores táctiles en `Drawer` móvil. El selector debe pasar a 2 pasos: (1) seleccionar candidato (deshabilitando los que no tienen `pdfUrl` y etiquetando claramente `Plano acotado` vs `Vista isométrica`), y (2) inspeccionar la página 1 antes de confirmar. En móvil (`useMobile()`), alternar entre la lista y la vista previa dentro del `Drawer` sin scroll anidado.
- **Restricción de CSP y costo en vista previa:** `firebase.json` fija `object-src 'none'` y `frame-src` restringido a auth de Firebase; usar `<iframe>` o `<object>` fallará en producción. Tampoco deben precargarse miniaturas de los 50 resultados de la lista (implicaría hasta 50 descargas de Storage de hasta 25 MB y saturación de RAM en móvil). Hay que cargar bajo demanda **solo** la página 1 del candidato seleccionado en un componente compartido (`PdfPageCanvas` sobre `pdfjs-dist`, con caché en memoria y cancelación al cambiar rápido de fila) para no duplicar la lógica de `PlanoOtPreview.tsx`.
- **Semántica de desligado y colisión en `partAliases`:**
  - Borrar el doc en `partAliases` (`deleteDoc`, permitido en `firestore.rules`) solo revierte al matching automático: si el match malo fue `exact`/`fuzzy`, volverá a ligarse en el siguiente render. Forzar estado `"Sin plano"` exige un alias centinela (`drawingId: ""`, ya permitido por `isStringMax(data.drawingId, 200)` en `firestore.rules` y soportado en `toolCribMatching.ts`, ajustando `savePartAlias`).
  - `resolveLineDrawing` debe exponer el `aliasId` real cuando `via === 'alias'` para editar/borrar el documento exacto y no dejar alias huérfanos cuando el match original usó `line.name` en lugar de `line.partNumber`.
  - `partAliases` no guarda `customer` (`firestore.rules` usa `hasOnly(['pattern', 'partNumber', 'drawingId', ...])`) y genera el ID solo desde `pattern`. Si dos clientes (`SUPRAJIT`, `KOHLER`, `FISHER`) comparten código/descripción, un alias pisa al otro. La UI debe advertir que el vínculo aplica a todas las órdenes con ese patrón mientras se evalúa aislar `aliasId` por cliente.

### 3. Múltiples recuadros blancos (`masks: PlanoOtMask[]`) y persistencia

- **Modelo y límite:** Reemplazar `quantityMask?: PlanoOtMask | null` por `masks?: readonly PlanoOtMask[]` (aceptando compatibilidad temporal durante la migración), con un tope acotado (p. ej. 10–20 rectángulos en página 1), validado en `stampPlanoOt` con `isValidPlanoOtMask`. Si el plano tiene más de 1 página, mantener explícito en UI que las máscaras y la franja OT aplican a la página 1.
- **UX de edición y rendimiento:**
  - En modo edición (`PlanoOtPreview.tsx`), no pintar los recuadros en blanco opaco (`#ffffff`), sino translúcidos/achurados con número (`1, 2, …`) y borrado individual, dejando legible el texto o cota que está debajo hasta pasar a `Ver resultado`. En `Ver resultado` y en el PDF final se dibujan en blanco sólido.
  - Los overlays de edición se renderizan en HTML/CSS sobre el `<canvas>` ya dibujado; ningún arrastre ni selección debe reconstruir `pdfjs-dist` ni `pdf-lib` hasta pulsar `Ver resultado`.
  - En móvil, `touch-none` sobre todo el canvas bloquea el desplazamiento cuando hay zoom (150–300 %). Añadir selector de modo `Mover` vs `Dibujar recuadro`.
  - Redefinir el copy (hoy fijo en `"Quantity"`) a `"Cubre cantidades o textos obsoletos"` y revisar la compuerta `!hasAnyMask && !skipMask` para juegos multi-plano y planos con máscaras precargadas.
- **Evaluación de persistencia y seguridad (`firestore.rules`):**
  - `firestore.rules` permite `update` en `toolcribDrawings/{drawingId}` a cualquier `isSignedIn()` (incluyendo la cuenta TV de solo lectura) sin validar campos (`hasOnly`) excepto `createdByUid`.
  - **Nunca auto-guardar** en `onPointerUp`/`onChange`: generaría ráfagas de escrituras, condiciones de carrera y riesgo de que una tachadura temporal de una sola SO oculte cotas reales en impresiones futuras de todo el taller.
  - Si se persiste en Firestore (`defaultMasks` dentro de `toolcribDrawings/{drawingId}`): cuesta **0 lecturas extra** porque `loadLibrary()` ya descarga los `toolcribDrawings` activos; al estar atado a `drawingId`, una nueva revisión subida por `uploadDrawing` arranca limpia sin heredar coordenadas viejas; y requiere endurecer `firestore.rules` (validando esquema/límites y desplegando manualmente `firebase deploy --only firestore:rules --project smv-brain`, sin tocar Storage).

### 4. Observabilidad, guardrails y contradicciones TRIZ

- **Trazabilidad sin cambiar reglas de logs:** `toolcribPrintLogs` solo exige `printedByUid == request.auth.uid` en `firestore.rules`. Registrar campos de diagnóstico en `recordPrintLog` (`matchVia`, `drawingRevision`, `mode`, `isoEmbedded`, `masksCount`) permite depurar incidentes en taller sin abrir reglas nuevas. También conviene advertir cuando `loadLibrary()` o `loadAliases()` alcancen `limit(2000)` para evitar truncamientos silenciosos.
- **Guardrail de tokens (`uiTokensGuardrail.test.ts`):** Todo `.tsx` nuevo o editado en `src/components/admin/` debe usar tokens semánticos (`DESIGN.md` / `src/index.css`) y reservar `style={{ backgroundColor: '#ffffff' }}` solo para la hoja del plano.
- **Contradicciones inventivas (TRIZ) y Resultado Final Ideal (IFR):**
  - *Velocidad vs seguridad en tachaduras repetitivas:* Se resuelve atando las plantillas estrictamente a `drawingId` (nunca a `partNumber`), guardando solo bajo acción explícita y mostrándolas translúcidas sobre el plano real antes de imprimir (con aviso si superan un umbral de área), de modo que el ahorro de tiempo en piezas repetitivas nunca oculte cotas reales en silencio.
  - *Limpieza de tabla vs acceso a corregir enlace:* Se resuelve colocando `Cambiar plano` principalmente dentro de `ToolCribPrintDialog` (justo cuando se inspecciona el plano) y en estados bloqueados (`no-pdf`), manteniendo filas limpias en móvil.
  - *Ficha con `.iso` vs resiliencia de impresión:* Se resuelve desacoplando la carga del `.iso` con `embedPage` vectorial y degradación `try/catch` a `"Sin isométrica"` si el `.iso` falla.
  - *IFR:* Al imprimir una partida de Tool Crib siempre sale el plano acotado correcto, su ficha muestra la vista isométrica cuando existe sin frenar si falla, el operador corrige cualquier enlace dudoso viendo el plano antes de guardar, y borra múltiples datos obsoletos sin riesgo de tapar cotas entre revisiones.

---

## Goals vs. Non-Goals

### In-Scope Goals
- Invertir `resolveLineDrawing` a CAD-first manteniendo `isoView` separado por `canonicalPartNumber` y mismo cliente.
- Preservar visibilidad de impresiones previas hechas con `.iso` (`printStateForLine`) y definir manejo seguro para `partAliases` existentes que apuntan a `.iso`.
- Incrustar el `.iso` hermano de forma vectorial (`pdf-lib` `embedPage`) en `addFichaPage` cuando se imprima ficha, con degradación segura si falta o falla.
- Permitir cambiar/desligar cualquier plano ligado desde `ToolCribPrintDialog` y en estados bloqueados de `PrintCell`, con vista previa bajo demanda (pág. 1 vía `PdfPageCanvas` compartido) antes de guardar en `partAliases`.
- Soportar múltiples máscaras blancas (`masks: PlanoOtMask[]`) con edición translúcida, borrado individual, soporte táctil (`Mover` / `Dibujar`) y decisión cerrada sobre persistencia.
- Añadir telemetría básica en `toolcribPrintLogs` y detección de truncamiento al llegar a `limit(2000)`.

### Out-of-Scope Non-Goals
- Cambios en Solicitudes/Facturación, Odoo ERP o cualquier función de IA.
- Editor PDF completo (rotación libre, texto arbitrario, polígonos o máscaras en páginas 2..N).
- Pantalla independiente para administrar masivamente `partAliases`, ni creación/edición de `toolcribSets` o `toolcribPartNotes`.
- Refactors de arquitectura fuera del módulo Tool Crib (como migrar `AdminPanel.tsx` o `invoice_requests`).
- Despliegue de reglas de Storage (pertenecen a SMV Hub).

---

## Alternatives Weighed

1. **Incrustar `.iso` en la ficha rasterizando con `pdfjs-dist` a PNG:**
   - *Rechazada:* acopla `src/services/planoOt.ts` al DOM/worker, rompe las pruebas unitarias en Node (`tsx --test`) y mezcla `vendor-pdfjs` dentro de `vendor-pdf-lib`, además de ser más lenta en móvil. `pdfDoc.embedPage` de `pdf-lib` resuelve la incrustación vectorial sin dependencias nuevas.
2. **Usar `<iframe>` o `<object>` para vista previa en `ToolCribDrawingPicker`:**
   - *Rechazada:* bloqueada en producción por la CSP de `firebase.json` (`object-src 'none'`, `frame-src` restringido) y deficiente en navegadores móviles.
3. **Precargar miniaturas PDF de los 50 resultados en `ToolCribDrawingPicker`:**
   - *Rechazada:* dispara hasta 50 descargas de Firebase Storage (archivos de hasta 25 MB) y satura memoria en móvil. Se elige carga bajo demanda solo del candidato seleccionado.
4. **Auto-guardar máscaras al soltar el puntero o asociarlas a `partNumber`:**
   - *Rechazada:* genera ráfagas de escrituras en Firestore, condiciones de carrera entre operadores y riesgo de heredar tachaduras sobre una revisión nueva ocultando cotas válidas.
5. **Colección nueva en Firestore para máscaras o lista negra de matches:**
   - *Rechazada:* duplica las lecturas al abrir Tool Crib y exige reglas nuevas en `firestore.rules`. Si se persiste en Firestore, `toolcribDrawings/{drawingId}` evita lecturas extra; para suprimir matches automáticos basta el alias centinela `drawingId: ""` en `partAliases`.
6. **Alternativas evaluadas para persistencia de múltiples máscaras:**
   - *Opción A — Efímeras por impresión (Descartada):* obliga a Emiliano y a los ingenieros a redibujar varias zonas obsoletas en cada impresión de piezas repetitivas.
   - *Opción B — `localStorage` por `drawingId` (Descartada):* no se comparte entre la computadora de Emiliano, las de los ingenieros y el celular, y se pierde al limpiar caché del navegador.
   - *Opción C — `defaultMasks` explícito en `toolcribDrawings/{drawingId}` (Elegida):* compartido en todo el taller, cero lecturas adicionales (`loadLibrary()` ya lee los dibujos activos), acotado a la revisión exacta (`drawingId`), guardado solo mediante botón explícito y revisión translúcida antes de imprimir; exige endurecer y desplegar manualmente `firestore.rules`.
7. **Alternativas evaluadas para alias heredados que apuntan a `.iso` y aislamiento de `partAliases`:**
   - *Solo alertar sin auto-promover al CAD (Descartada):* deja activo el riesgo de imprimir vistas `.iso` sin cotas hasta que alguien corrija manualmente cada alias viejo.
   - *Dejar `partAliases` sin campo `customer` (Descartada):* códigos o descripciones iguales entre `SUPRAJIT`, `KOHLER` y `FISHER` seguirían pisándose entre clientes.

---

## Key Decisions & Staging for Next Steps

Decisiones cerradas para llevar directamente a `/egm-draft`:

1. **Persistencia de múltiples máscaras (`masks: PlanoOtMask[]`):** Elegida la **Opción C** (`defaultMasks` opcional en `toolcribDrawings/{drawingId}`), con 0 lecturas adicionales en `loadLibrary()`, acotada estrictamente al `drawingId` de cada revisión (una revisión nueva arranca sin máscaras), guardada únicamente bajo acción explícita (`"Guardar recuadros para esta rev."`), visualizada en modo edición con relleno translúcido y numeración individual, y validada en `firestore.rules` (límite máximo de rectángulos y coordenadas `[0, 1]`).
2. **Alias heredados que apuntan a `.iso` e historial previo:** `resolveLineDrawing` auto-promueve en lectura al plano CAD hermano del mismo cliente cuando existe (`upgradedFromIsoAlias: true`, con aviso y acción para actualizar el alias en Firestore al CAD; si no existe CAD, conserva el `.iso` con aviso `"Solo vista isométrica (sin cotas)"`). En `printStateForLine`, cruzar también `isoView.partId` para mostrar `"Impreso (vista isométrica)"` con botón para imprimir el plano acotado.
3. **Desligado y aislamiento por cliente en `partAliases`:** Exponer `"Quitar vínculo manual"` (`deleteDoc` usando el `aliasId` real expuesto en `DrawingResolution` cuando `via === 'alias'`) y `"Marcar sin plano"` (alias centinela `drawingId: ""`, ajustando `savePartAlias`) para suprimir falsos positivos automáticos cuando aún no existe el PDF. Añadir campo `customer` en `partAliases` (ID `${customer}__${pattern}` en altas nuevas, manteniendo lectura retrocompatible de documentos previos sin `customer`).
4. **Vista `.iso` dentro de la ficha de pizarrón (confirmada):** `DrawingResolution` expone `isoView: DrawingView | null` separado de `companions`. Cuando `withTicket === true`, se descarga el `.iso` correspondiente por pieza (incluyendo `buildSeparatePairJobs`) y `addFichaPage` en `src/services/planoOt.ts` incrusta la página 0 de forma vectorial con `pdf-lib` (`embedPage`, respetando `CropBox` y `/Rotate`), degradando a `"Sin isométrica"` ante cualquier error o ausencia sin frenar la impresión del plano acotado.
5. **Observabilidad, componentes compartidos y despliegue de reglas:** Extraer `PdfPageCanvas` compartido sobre `pdfjs-dist` para `PlanoOtPreview` y `ToolCribDrawingPicker`; enriquecer `recordPrintLog` (`toolcribPrintLogs`) con `matchVia`, `drawingRevision`, `mode`, `isoEmbedded` y `masksCount`; advertir cuando `loadLibrary()` o `loadAliases()` alcancen `limit(2000)`; y contemplar el despliegue manual único de reglas (`firebase deploy --only firestore:rules --project smv-brain`) sin tocar Storage ni `firebase.json`.
