# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**Visual Factory TV** — a manufacturing shop-floor dashboard, originally scaffolded as a Google AI Studio applet. It displays Odoo sale orders on a live TV view and gives admins a read-only console and stats over the same data. The UI is **entirely in Spanish**. The app has **no AI features**: Gemini was removed on 2026-10-02 — do not reintroduce it without an explicit request.

## Getting Started

### Prerequisites
- Node.js 18+
- Odoo instance credentials (required for TV dashboard)
- Firebase project (required for admin panel & stats)

### Environment Setup

Copy `.env.example` to `.env.local` and fill in:

| Variable | Source | Purpose |
|----------|--------|---------|
| `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD` | Your Odoo instance | TV dashboard data |
| `FIREBASE_API_KEY` | `firebase-applet-config.json` or Firebase Console | Server verifies Firebase ID tokens on `/api/*` |
| `DEV_AUTH_BYPASS` | Set to `true` only for local dev (optional) | Opt-in localhost bypass on `server.ts`; default is fail-closed |
| `APP_URL` | Set by AI Studio at runtime (or your domain) | Self-referential links |
| `VITE_ODOO_PROXY_URL` | URL of a remote proxy host (no trailing slash) | Points the frontend at an Odoo proxy on a different host; empty = same origin |

### Firebase Setup

1. Create a Firebase project at [console.firebase.google.com](https://console.firebase.google.com)
2. Initialize Firestore and enable email/password sign-in (anonymous sessions are rejected by `/api/*`)
3. Security rules: `firestore.rules` es de este repo pero se despliega aparte y a mano (ver "Firestore rules" abajo)
4. Firebase config is initialized in `src/firebase.ts` — no additional setup needed in code

### First Run

```bash
npm install
npm run lint              # Verify TypeScript compiles
npm run dev:full          # Start both Vite + Odoo proxy
```

Open http://localhost:3000 — you should see the TV dashboard.

## Commands

```bash
npm run dev        # Vite dev server on :3000 (host 0.0.0.0)
npm run server     # Odoo Express proxy on :3001 (tsx watch server.ts)
npm run dev:full   # Both of the above concurrently (VITE + ODOO) — use this for full local dev
npm run build      # vite build → dist/
npm run preview    # Serve the production build (:4173)
npm run clean      # Remove dist/ build artifacts
npm run deploy     # lint + test + build, then `firebase deploy --only hosting:dashboardsmv,functions:visual-factory` (always both; project smv-brain is shared with other apps)
npm run lint       # tsc --noEmit (strict mode) — there is no ESLint
npm test           # Run all unit & integration tests (tsx --test "src/**/*.test.ts" "shared/**/*.test.ts" "functions/src/**/*.test.ts")
npm run test:tv-page-packing   # tsx --test src/utils/tvPagePacking.test.ts
npm run test:ops-remediation   # tsx --test cardPresentation/companyConfigGuards/rotationPolicy tests
```

There is **no ESLint**, but there are real `node:test`-based unit tests (via `tsx --test`) covering the entire app — run `npm test` or the relevant `test:*` script when touching code, not just `npm run lint`.

CI copies `.github/fixtures/firebase-config.ci.json` to the ignored root config before lint/tests/build. That fixture is synthetic, has no real credentials, and is for CI only: never use it to deploy or replace a local production config. CI builds are not published. The manual Discord smoke script keeps its runtime import of compiled Functions, but its type import points to `functions/src/notifications.ts`, so lint does not require generated JavaScript. Do not run that script as part of CI; it sends real messages.

## Data sources

**Odoo ERP is the single source of truth for orders.** The TV Dashboard (`/`), Admin console (`/admin`) and Stats (`/stats`) all show Odoo `sale.order` records with `invoice_status` in `['to invoice', 'partially_invoiced']`, fetched through the shared `useOdooOrders()` hook (`src/hooks/useOdooOrders.ts`) → React Query polling → Express proxy (`server.ts`). All three pages share one query key (`odooData`), so they share a single request/cache.

Delivery quantities come from `stock.move.quantity_done` linked by `sale_line_id`, with both the movement and its picking in `done` (Hecho). The custom picking field `entregado` is not required. Done incoming returns linked by `origin_returned_move_id` subtract from the original sale line; units are converted to the line's UoM. A movement-query failure fails the refresh instead of falling back to the sale line's potentially inconsistent `qty_delivered`. Overall progress is the mean of the capped delivered/requested ratios for positive-quantity lines, not a sum of pieces and sets. 100% requires every line complete; binary conversion residue is normalized before comparing.

`OdooSaleOrder` includes a `deliveries: OdooDelivery[]` field — the linked `stock.picking` records (outgoing transfers). Each `OdooDelivery` has `name` (e.g. `WH/OUT/00042`), `state` (`draft | confirmed | waiting | assigned | done | cancel`), and `date_done`. `OdooOrderCard` shows a badge row ("Rem.") under the progress bar summarising delivery counts by state, excluding cancelled ones.

**Firestore** only holds `company_configs` (per-client delivery schedules, shown on the TV cards and managed from the Admin → Configuración tab) and backs Firebase **auth**. The Configuración tab rejects duplicate client names via `hasDuplicateCompanyConfig()` (`src/services/companyConfigGuards.ts`), which compares names through `normalizeCompanyName()` (trim, collapse whitespace, lowercase with `es-MX` locale) — so "Bosch " and "bosch" collide even though they're not byte-identical. The legacy `work_orders` / `work_orders_history` collections were retired in 2026-06 (data preserved but rules closed — see `docs/superpowers/specs/2026-06-12-admin-odoo-console-design.md`). The Admin console is **read-only over Odoo** (no order CRUD); the only things the app writes are `company_configs`, engineer assignments and the invoice/remission requests described in "Solicitudes de factura o remisión" below.

### The Odoo proxy (`server.ts`)

A standalone Express server (not part of Vite) that exists to hide Odoo credentials and avoid CORS. It authenticates to Odoo via JSON-RPC (`/web/session/authenticate`), keeps the `session_id` cookie, and re-issues `call_kw` RPCs. Endpoints: `GET /api/odoo/status`, `GET /api/odoo/invoiceable-orders`, `GET/POST /api/order-assignments/*`, `GET/POST /api/invoice-requests*`, `GET /api/team-access` (en producción; en local devuelve `available: false`) y `GET /api/health` (solo en Functions de producción; verifica Odoo y Firestore). **All `/api/*` routes (salvo `/api/health`) require a valid Firebase ID token** (`Authorization: Bearer <idToken>`). **Anonymous sessions get 403** (`crearAuthApi` in `shared/firebaseTokenPolicy.ts`, shared by `server.ts` and Functions): every caller signs in with email/password or SSO del Hub y la identidad viaja en `res.locals.actor`. En producción, cuentas marcadas de solo lectura (`soloLectura`, `readOnly` o `rol: 'tv'`) reciben `403` en mutaciones `POST`, y las mutaciones críticas de negocio registran auditoría en `audit_logs`. `POST /api/invoice-requests` soporta cabecera `Idempotency-Key` (TTL 24 h) para evitar duplicados ante reintentos. Local bypass is **opt-in only**: set `DEV_AUTH_BYPASS=true` in `.env.local` to skip token checks for connections from `127.0.0.1` / `::1` — never rely on `NODE_ENV` alone (Cloudflare Tunnel arrives as localhost). The same auth posture exists in `functions/src/index.ts` for Firebase Hosting deploys — both entry points import the same `OdooClient` from `shared/odooClient.ts` rather than duplicating it. Configured from `.env.local` / `.env` (`ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_PASSWORD`, `ODOO_PROXY_PORT`, `FIREBASE_API_KEY`).

`GET /api/odoo/invoiceable-orders` goes through `OdooClient.fetchInvoiceableOrdersCached()` (60 s TTL, shared by simultaneous callers, failures not cached), so several TVs/tabs cost one Odoo query. Odoo is asked for at most `MAX_INVOICEABLE_ORDERS` (1000) orders; if there are more, the response carries `truncated: true` and the UI shows an "Incompleto" badge (TV header) / amber notice (Admin) instead of silently dropping orders. The frontend `fetchInvoiceableOrders` **throws** on failure, so React Query keeps the last good orders on a failed refresh (header badge turns "Sin Odoo · datos de HH:mm"); connection status is derived from that same query (no separate `/api/odoo/status` poll — the endpoint remains as a health check).

## Discord notifications (`functions/src/notifications.ts`)

A scheduled Firebase Function (`onSchedule`, wired in `functions/src/index.ts`) periodically checks Odoo order age thresholds and delivery events (`checkThresholds`, `checkEvents`) and posts Spanish-language embeds to Discord webhooks (`sendWebhook`, rate-limited to 1.5s between sends). Which webhook a notification goes to is resolved per client/channel via `buildWebhookChannels`. Already-notified state persists via `loadState`/`saveState` so restarts don't re-fire alerts. This is independent of the TV/Admin/Stats app — it exists purely to alert the team in Discord. See `docs/superpowers/specs/2026-06-20-discord-notifications-design.md` for the original design.

Desde 2026-10-01, cada SO genera solo el umbral de antigüedad más alto alcanzado; los inferiores quedan cubiertos después de confirmar el envío. Los avisos se agrupan por webhook/mención, hasta 10 embeds y 6000 caracteres por mensaje, con una mención por grupo. Sin rol de cliente se usa `DISCORD_ROLE_GENERAL`; si tampoco existe, no hay mención automática a `@everyone`. Los grupos de clientes solo vuelven a avisar si cambia su composición o nivel (máximo una vez al día). Los días hábiles de antigüedad no se presentan como días de atraso; el compromiso vencido se informa aparte.

Los callbacks de deduplicación corren únicamente si Discord confirma el lote (`wait=true`); un lote fallido queda pendiente. La lectura de estado falla cerrada; las escrituras usan `mergeFields` sobre los mapas propios de cada tarea para persistir claves borradas sin sobrescribir reportes vecinos. `eventsInitialized` distingue el primer arranque de una línea base vacía. El scan usa una instancia con concurrencia 1. Sigue existiendo una ventana entre envío y persistencia si el proceso se interrumpe: no es entrega exactamente una vez. `npm test` incluye también las regresiones de `functions/src/*.test.ts` y las Functions tienen su compilación propia.

## Búsqueda de SO, PO, OT e ingenieros

TV y Admin comparten `src/services/orderSearch.ts`: búsqueda por todos los términos, sin distinguir acentos/mayúsculas, sobre SO, cliente, referencia de compra, vendedor, todas las líneas de descripción y notas sin HTML. OT e ingeniero se consultan en las descripciones/notas, según la operación del taller; no se inventa una relación con `mrp.workorder` ni se equipara vendedor con ingeniero. `SO1794`/`S01794` y `OT-00427`/`OT 427` se normalizan conservando cada prefijo junto a su número; también se conserva la búsqueda numérica con ceros.

PO significa la referencia de compra del cliente (`client_order_ref` → `customer_reference`), distinta del número de SO. Una referencia numérica como `20264321` admite `PO20264321`, `PO 20264321` y `PO-20264321`; un PO prefijado no se satisface solo con una SO de igual número. La referencia aparece como dato secundario en tarjetas TV, Pendientes, Órdenes y Entregas, además del reporte donde ya existía; las alertas Discord también la incluyen cuando Odoo la proporciona. El catálogo de la app sigue limitado a SO por facturar: la ausencia de una referencia no permite inventar una orden vinculada.

**Las variables no secretas viven en `functions/.env`, no en el `.env.local` raíz.** `DISCORD_ROLE_GENERAL`, `DISCORD_LARGE_ORDER_LINES`, `DASHBOARD_URL`, `STALL_THRESHOLD_DAYS`, `NOTIFICATIONS_ENABLED`, `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `GMAIL_USER`, `INVOICE_MAIL_TO` e `INVOICE_MAIL_CC` se leen desde `functions/.env` — copia `functions/.env.example` a `functions/.env`. Los 5 secretos sensibles (`ODOO_PASSWORD`, `GMAIL_APP_PASSWORD`, `DISCORD_WEBHOOK_URL`, `DISCORD_WEBHOOK_URL_CRITICAS`, `DISCORD_WEBHOOK_URL_REPORTES`) usan Firebase Secret Manager (`defineSecret` en `functions/src/index.ts`) con mínimo privilegio (`API_SECRETS` vs `NOTIFICATION_SECRETS`) y lectura perezosa en runtime; no deben duplicarse en `functions/.env` al desplegar. `server.ts` nunca toca estas variables de Functions.

## Fecha compromiso (desde la nota)

El compromiso de cada orden sale del plazo escrito en su nota (`TIEMPO DE ENTREGA 2 A 3 SEMANAS`): fecha de la orden (`date_order`) + el plazo más largo, en días hábiles lun-vie (semana = 5, mes = 20; sin festivos). Se calcula en el servidor (`commitmentFromNote`, `shared/deliveryTerm.ts`, usado por `OdooClient`) y reemplaza el campo `commitment_date` que reciben TV, Admin, Stats, exportes y alertas de Discord, así todo coincide. Si la nota no trae plazo se usa la fecha de entrega de Odoo. El día hábil se cuenta en UTC.

## Admin: secciones y estado en el link

Desde 2026-11-11 las secciones del Admin (Por compañía, Pendientes, Solicitudes, Configuración) viven en el sidebar y en la barra inferior móvil (`AdminNav`, `src/services/adminSections.ts`) en lugar de pestañas; siguen siendo combinaciones de `tab` + `vista` del mismo link. Los controles van en una sola fila (`AdminToolbar`) y la selección en una barra fija (`SelectionBar`). Spec: `docs/superpowers/specs/2026-11-11-admin-shell-redesign-design.md`.

`/admin` guarda pestaña y filtros en la URL (`?tab=requests&q=…&cliente=…&estado=…`) vía `src/services/adminFilters.ts` (los valores se validan; un link manipulado cae a los defaults). Al entrar sin parámetros se restaura el último filtro usado (localStorage `adminFilters`, sin la pestaña), y el botón "Copiar link" comparte la vista exacta. Desde 2026-11-12 se quitaron las vistas **Agenda** (agrupaba por fecha compromiso) y **Entregas** (lista de remisiones): se usaban poco y repetían lo de Pendientes y Por compañía; el código está en el historial de git. Los links viejos `tab=agenda`/`vista=agenda` caen en Pendientes y `tab=deliveries` en Por compañía.

## Configuración: horarios y acceso

Desde 2026-11-11 **Admin → Configuración** muestra por cliente el horario de Odoo (`delivery_times`) y el manual (`company_configs`), y dice cuál usa la TV: **Odoo manda y el manual es respaldo** (la prioridad sigue en `getEffectiveDeliverySchedule`; la vista no la cambia). `buildScheduleRows` (`src/services/configView.ts`, probado) junta clientes con órdenes abiertas y los que ya tienen horario (huérfanos, editables/borrables); `validateScheduleInput` fija los límites de las reglas (nombre 100, horario 500). `ScheduleList` carga con "Cargando…" hasta el primer snapshot y desactiva los controles si la cuenta no tiene el claim `admin` (`useCanEditSchedules`). Para editores, `TeamAccess` consulta `GET /api/team-access` (solo Functions de producción; verifica el claim `admin` en servidor con `getUser`, cruza `usuarios` del Hub con Firebase Auth vía `shared/teamAccess.ts` y no devuelve uids ni correos). `server.ts` local responde `available: false`. Dar o quitar acceso sigue siendo en SMV Hub. Spec: `docs/superpowers/specs/2026-11-11-config-tab-design.md`.

## Solicitudes de factura o remisión

Los ingenieros piden factura o remisión (parcial, por pieza y cantidad con +/−) desde **Admin → Órdenes** (casillas + "Pedir factura o remisión") o desde el botón del detalle de orden (`OrderDetailsModal`); ambos abren `RequestDialog` (`src/components/RequestDialog.tsx`). Lógica pura en `shared/invoiceRequests.ts` (validación de cantidades contra lo pendiente, duplicados a `skipped`, recorte a 200 hechas); persistencia en el doc `visual_factory_state/invoice_requests` vía Admin SDK + transacción (en dev, `.local-invoice-requests.json`). Endpoints: `GET/POST /api/invoice-requests`, `POST /api/invoice-requests/:id/done`; el servidor copia los datos desde Odoo y la identidad sale del token. Al crear, `POST` manda un correo (Gmail, `buildRequestsEmail`) y un aviso opcional a Discord (`DISCORD_WEBHOOK_URL_FACTURACION`); si fallan, la solicitud queda guardada y la respuesta trae `emailed`/`notified` en `false`. El correo necesita `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `INVOICE_MAIL_TO` (y `INVOICE_MAIL_CC`) en `functions/.env`; `server.ts` local no envía correo. La pestaña **Solicitudes** (`RequestsTab`) marca "Hecha" a mano, pero desde 2026-11-11 también se marcan **solas**: cada `GET /api/invoice-requests` toma las órdenes de las pendientes (catálogo con caché de 60 s + `OdooClient.fetchOrdersByIds` para las que ya salieron de él) y aplica `reconcileWithOdoo` (`shared/invoiceRequests.ts`, probado en `invoiceRequestsReconcile.test.ts`): remisión = entregado desde `deliveredAtRequest`, factura parcial = facturado desde `invoicedAtRequest`, factura completa = orden `invoiced`. Varias solicitudes de la misma partida se reparten por orden de llegada (una entrega no completa dos). Una factura de orden completa sin facturar, con una remisión `done` posterior a la solicitud, se cierra con `resolvedWithDelivery` ("Se hizo remisión … en vez de factura"); las facturas parciales no. Quedan como "Hecha por Odoo (automático)" (`ODOO_AUTO_ACTOR`); las pendientes traen `progress` ("6 de 10 en Odoo", calculado, no guardado). Sin foto de cantidades (solicitudes viejas), con la orden cancelada o si Odoo falla, no se marca nada y el GET devuelve lo guardado. Se pueden pedir remisiones sucesivas de la misma orden: cada una descuenta lo ya pedido en remisiones pendientes (`lineRemainingQty`); la factura no se repite mientras haya una pendiente. Máximo 300 solicitudes pendientes. Las cantidades se validan contra Odoo sin caché. La ruta antigua `POST /api/invoice-request` se retiró. **Factura parcial (solo Fisher y Kohler):** `allowsPartialInvoice` (`shared/invoiceRequests.ts`, `/(fisher|kohler)/i`) deja pedir factura completa o parcial por partida y cantidad (+/− y atajo "Toda la orden"), además de remisión. Toda factura de esos clientes se guarda con `lines` (`invoicedAtRequest` evita descontar dos veces lo que Odoo facture después); los demás clientes siguen con factura completa sin `lines` y el servidor rechaza partidas para ellos. Lo facturado sale de `qty_invoiced` de `sale.order.line` (solo lectura, `invoiced` por partida; ausente = 0) y `lineInvoiceRemaining` descuenta además las facturas pendientes; para ellos se permiten varias facturas pendientes mientras quede cantidad (una factura histórica pendiente sin `lines` cuenta como orden completa pedida). El correo rotula "(parcial)". Estas dos compañías no llevan clave SAT. **Clave SAT (solo OHD):** en órdenes de OHD (`isOhdPartner`) cada partida pedida (en factura, todas) lleva una clave del catálogo `shared/satOhd.ts` (sacado del Excel de OHD); el diálogo la sugiere por palabras clave (`suggestSatOhdCode`, sin sugerencia si hay empate) y el ingeniero la confirma. El servidor rechaza la solicitud sin clave o con clave fuera del catálogo, la guarda en `satKeys` y el correo la muestra por partida. Si la lista de Mary no sugiere nada, el diálogo ofrece hasta 3 candidatas del catálogo SAT oficial (`shared/satSearch.ts`, sin IA, nunca preseleccionadas); el catálogo recortado (12,152 claves, divisiones 23-24, 26-27, 30-32, 39-41, 43, 56, 72-73, 81) está en `shared/satCatalogData.ts`, generado con `node scripts/build-sat-catalog.mjs <catalogo.json del SMV Hub>` (regenerar al cambiar divisiones o versión). `src/` lo carga con `import()` dinámico (`useSatCatalog`) y nunca de forma estática; el servidor valida con `shared/satCatalogServer.ts` (`isKnownSatCode`, inyectado en `createInvoiceRequests`). Una clave fuera de la lista de Mary se guarda con `inList: false` y el correo la marca "(fuera de la lista de OHD, validar)".

## Historial de solicitudes y órdenes facturadas

Desde 2026-11-30 las hechas que `trim()` saca del documento principal ya no se pierden: `droppedRequests` (`shared/invoiceRequests.ts`) las detecta y quien escribe las manda a la colección `invoice_requests_archive` (Functions, misma transacción) o a `.local-invoice-requests-archive.json` (local). `GET /api/invoice-requests/history?q=&type=&offset=` junta documento y archivo (`queryDoneHistory`). Lo recortado antes de esa fecha no se recupera. Solicitudes muestra pendientes por cliente y hechas por mes (`src/services/requestsView.ts`).

**Admin → Facturadas** (`?tab=invoiced`, `InvoicedTab`) busca bajo demanda en todas las órdenes con `invoice_status = invoiced`: `GET /api/odoo/invoiced-orders?q=&offset=` → `OdooClient.searchInvoicedOrders` (30 por página, incluye facturas de `account.move`). `shared/orderQuery.ts` traduce SO/PO/OT y texto libre a un dominio de Odoo. Una orden facturada abre `OrderDetailsModal` en solo lectura (sin urgencia ni solicitudes; con facturado, facturas y remisiones).

## Asignación de órdenes

Cada persona se asigna órdenes a sí misma (`POST /api/order-assignments/claim`, `/follow` y `/release`) o asigna órdenes a un ingeniero desde el diálogo `AssignEngineerDialog` (`POST /api/order-assignments/assign` con `{orderKeys, engineerId?, engineerName?}`); la identidad del solicitante sale del token (en producción, con el nombre del operador del Hub). Tomar una orden que tenía otra persona se permite y la reasigna; soltar solo quita lo propio (o limpia ingenieros manuales sin cuenta `m-*` si ya nadie los sigue). `DEFAULT_ENGINEERS` está vacío y los registros legados sembrados se descartan al leer. Lógica en `shared/orderAssignments.ts`.

## Auth & routing

- **Acceso por SMV Hub (solo Functions de producción):** tras validar el token, `/api/*` exige que `usuarios/{uid}` (colección del Hub, en la base Firestore nombrada `compras-americanas` del proyecto `smv-brain`, no en la `(default)`) tenga `activo === true` (`shared/hubAccess.ts`, caché de 60 s por uid; el correo `jemiliano2001@gmail.com` entra siempre). Si no, 403 con mensaje claro; si la lectura falla, 503. El `operadorNombre` del Hub reemplaza el nombre en solicitudes y correos. Para dar o quitar acceso se activa/desactiva a la persona en SMV Hub; las cuentas de Google del Hub no tienen contraseña, así que no entran por el login email/contraseña de este dashboard. `server.ts` local no aplica esta regla.
- Every page needs a real signed-in account to reach `/api/*`; anonymous Firebase sessions are not used and are rejected (403). The "pedir factura o remisión" button is hidden for anonymous sessions.
- Sign in is **email/password** (`Login.tsx`). Both `/admin` and `/stats` are guarded by the same `ProtectedRoute` (`src/components/ProtectedRoute.tsx`), which only requires `isRealUser()` — any signed-in, non-anonymous account, no email verification and no special claim. `/admin` is a shared work tool for the design/production team (Pendientes/Entregas/Excel export), not a restricted supervisor console, so there is deliberately no extra gate beyond "not the public anonymous TV session." The TV header title (`DashboardHeader`) is a button that navigates to `/admin` — that's the only way in from `/`, since `Layout.tsx` renders the bare full-screen shell there and its `/admin` sidebar link is not shown.
- The Firebase custom claim `admin: true` still exists and still matters — see Firestore rules below — but it no longer gates *page access* to `/admin`. Grant it with `functions/scripts/set-admin-claim.mjs` (run from `functions/`, needs `GOOGLE_APPLICATION_CREDENTIALS` or `gcloud auth application-default login`) only when someone needs to write `company_configs` from the Configuración tab; it preserves other claims and revokes refresh tokens so the new claim propagates. **A freshly-granted claim is absent from a cached ID token** — the user must sign out/in (or the code calling `getIdTokenResult` must pass `true` to force-refresh) before the claim takes effect.
- `Layout.tsx` renders a bare full-screen shell for `/` (the TV view) and the sidebar chrome for everything else.

## Firestore rules (`firestore.rules`)

Only `company_configs` is writable, and only by an **admin** (`isAdmin()` = verified user + `admin` custom claim, enforced server-side in `firestore.rules` — this is now independent of `/admin` page access, see Auth & routing above); create/update are also validated (exact field set, string lengths, timestamp). A non-admin designer can open the Configuración tab but a create/update/delete will be rejected by these rules; grant the claim via `functions/scripts/set-admin-claim.mjs` if they need to edit delivery schedules. `work_orders` and `work_orders_history` are **closed** (`allow read, write: if false`) — legacy data is preserved in Firestore but unreachable. If you add a field to `CompanyConfig`, update both `src/types.ts` **and** `isValidCompanyConfig()` here, or writes will be rejected. Desde la Fase 4 (2026-11-21) este repo es el **dueño de las reglas de `(default)`**: `firestore.rules` incluye las de Tool Crib (`toolcribParts`, `toolcribDrawings`, `toolcribPrintLogs`, `partAliases`), `user_settings`, `company_configs` y los módulos de SMV Vision que siguen en la base. La base es compartida y un deploy REEMPLAZA las reglas anteriores: se despliegan solo a mano con `firebase deploy --only firestore:rules --project smv-brain` (`npm run deploy` no las incluye; `shared/firestoreRulesOwnership.test.ts` lo vigila). **Storage no es de este repo:** sus reglas las despliega SMV Hub (incluyen `tool-crib/`); no declares `storage` en `firebase.json`. Las reglas del Hub viven en la base nombrada `compras-americanas`, nunca en `(default)`. Plan: `docs/superpowers/plans/2026-11-21-fase-4-apagar-vision.md`.

## TV Dashboard — view modes & layout

`TVDashboard` has two rendering modes toggled by the `viewMode` state (`'tv' | 'desktop'`):

- **TV mode** (default): paginated view — orders are grouped by `partner_name`, each group split into pages of `ordersPerPage` cards. Pages auto-rotate every 10 seconds (`setInterval`), gated by `shouldAutoRotate()` (`src/services/rotationPolicy.ts`): it only rotates when in TV mode, there's more than one page, and the operator hasn't paused it. That pause is a deliberate **operational** action, not a persisted preference — it resets on reload by design. The page index resets to 0 when a client/text filter is applied.
- **Desktop mode**: all groups shown at once in a single scrollable column; no pagination, no auto-rotate.

**Page packing** (`src/utils/tvPagePacking.ts`) decides how companies fill pages, not just plain per-company chunking. A company with **≥20 orders** (`EXCLUSIVE_COMPANY_ORDER_THRESHOLD`) always gets exclusive pages — even its trailing partial page — so a big client's last few orders never get visually mixed with another client's. Smaller companies are packed together onto **shared pages** (`type: 'shared'`, rendered by `SharedTVPage.tsx`), laid out as `split` (up to a few clients) or `quad` (up to `MAX_CLIENTS_PER_SHARED_PAGE` clients, up to `MAX_ORDERS_PER_QUAD_SEGMENT` orders each) depending on how many clients/orders need to fit. Card color/label is centralized in `getCardPresentation()` (`src/services/cardPresentation.ts`): it encodes **urgency** — days late (0–7 amber, 8–30 orange, >30 red), on time cyan, no date zinc, delivered fuchsia — plus a timing label ("Atraso 12 d"); see DESIGN.md. Progress is shown only by the % and the bar. Cards have no glow/blur.

**TV card fit (2026-10-23).** In TV mode (`viewMode === 'tv'`) each `OdooOrderCard` measures itself (`useElementSize`, `src/hooks/useElementSize.ts`) and calls `getCardFit()` (`src/services/cardFit.ts`, tested). Rule "letra primero": pick the largest type tier (`xs`…`xl`, classes in `CARD_FIT_CLASSES`) where SO + footer + up to two lines fit; spare rows then go to fuller descriptions (`lineClamp` 2-3, unabbreviated), then the commitment date, then the "Rem." badges. Only whole rows are counted, so a line is never drawn cut in half; overflow shows `+N más` (or `+N` next to the quantity when only one row fits). In TV mode `isDense`/`isWide`/`screenTier` no longer drive the card's type — the measured tier does. Desktop keeps the old fixed path (all lines). If you change `CARD_FIT_CLASSES` spacing or sizes, recalibrate `CARD_FIT_METRICS`. The line list sits in a `flex-1 min-h-0 overflow-hidden` block — **don't give it a `min-h-*` floor**, that clips the progress bar instead.

A `ResizeObserver` on the grid container calls `computeTVGrid()` (`src/services/tvGrid.ts`, tested) to get `gridCols` / `gridRows` / `ordersPerPage`. In TV mode it applies a **legibility floor** (`MIN_TV_CARD_WIDTH` 340, `MIN_TV_CARD_HEIGHT` 185 = the `md` tier, max 6 columns; it receives the grid area, which already excludes header and footer): first every card must be readable at 3-4 m, then as many cards as fit; the rest rotate on more pages ("Balance", 2026-10-23 — e.g. 1920×1080 → 5×4 = 20 cards at 24 px SO). The TV should run at 100 % browser zoom. It also derives:
- `isWide`: few columns + few rows + wide aspect ratio (desktop-mode card sizing)
- `isDense`: `cols >= 5` in TV mode — only for the skeleton and hiding the client name; card type comes from `getCardFit()`

`SmartText` (`src/components/SmartText.tsx`) renders order text with adaptive abbreviation and font-size based on the `isWide`/`isDense` flags — it consumes those same flags and must receive them for text to size correctly in each layout mode.

**Temas festivos (2026-11-20).** `src/services/holidayTheme.ts` (puro, probado) elige por fecha local Navidad, Año Nuevo, Reyes, San Valentín o Madres; `useActiveHoliday` lo refresca cada 10 min. Cambia solo la paleta de `GeminiOledBackground`, las partículas (`HolidayParticles`) y un chip de saludo en `DashboardHeader` (no en móvil); nunca el color de las tarjetas. **Ronda 2:** `HolidayGarland` (header), `HolidayScene` (footer, prop `holiday`) y `HolidayIntro` (saludo 3.5 s a pantalla completa, `useHolidayIntro`/`shouldShowIntro` en `src/services/holidayIntro.ts`): una vez por día y equipo con localStorage `vftv:festivo:visto:<id>:<aaaa-mm-dd>`; `?festivo=` siempre lo muestra; con movimiento reducido no sale. `/?festivo=navidad` (o `anio-nuevo`, `reyes`, `san-valentin`, `madres`) fuerza uno para ver la vista previa.

**Cumpleaños sorpresa.** `useActiveHoliday` lee `/festivos/cumple/config.json` (`{nombre, mes, dia}`, `parseBirthdayConfig`); ese día `buildBirthdayTheme` reemplaza al festivo de calendario. Los assets (config + webp) viven en `public/festivos/cumple/` y se despliegan normalmente; solo se activa el día configurado (o con `?festivo=cumple`). Su saludo a pantalla completa se repite cada hora (la clave de `introStorageKey` incluye la hora; `now` se refresca cada 10 min, así que puede tardar hasta 10 min tras la hora en salir). Sin config el rewrite SPA devuelve HTML, el JSON falla y no hay tema.

Status filter types accepted by `setStatusFilter` (the `StatusFilter` type exported from `TVControlBar.tsx`): `'all' | 'overdue' | 'pending' | 'delivered' | 'critical'`, chosen from the status select in the control bar (the header "vencidas" button also sets `'overdue'`). There is also a separate `clientFilter` string state, combinable with it; clearing the controls resets both.

**Delivered orders stay visible while invoicing is pending.** The default TV filter includes every received order, even at 100% delivery. `matchesTVStatus()` (`src/services/orderSignals.ts`) provides the status filter; `'delivered'` selects orders whose net done movements cover every requested line. Completion does not depend on all pickings being done: backorders can remain open, and all existing pickings being done does not itself prove the requested quantities were fulfilled. Fully-delivered orders show their invoicing status and are excluded from delivery-overdue/critical counts. They leave the source query when Odoo reports a fully-invoiced status.

## Conventions & gotchas

- **PO number format**: canonical form is `YYYY/SXXXXX` (current year + 5 zero-padded digits). Always run user-supplied PO strings through `formatPONumber` (`src/utils/formatters.ts`) before display or matching.
- **Customer logos**: each client has an original flat SVG mark in `public/logos/<name>.svg` (generated by a small script; all share one style: 64×64, flat fills, no gradients, shown on the same `bg-card` tile). They are inspired by each company's identity, NOT their official logos. Mapped by `partner_name` keyword in `src/utils/customerLogos.ts`; a client without an entry gets a neutral monogram from `CompanyBadge`. Add a new client by adding an SVG in the same style and a keyword entry (+ a test).
- **xlsx-js-style** needs Node built-ins in the browser — `vite-plugin-node-polyfills` in `vite.config.ts` provides them. Don't remove it. It's configured with `globals: { process: false }` so the process shim doesn't shadow injected variables.
- **PWA**: `vite-plugin-pwa` with `registerType: 'autoUpdate'`, registered in `main.tsx` via `registerSW({ immediate: true })`. Enabled in dev too. The `dev-dist/` directory holds the compiled service-worker output (`sw.js`, `workbox-*.js`) — these are **auto-generated on every dev start, never edit them**.
- **HMR** is controlled by `DISABLE_HMR` env var (set by AI Studio to prevent flicker during agent edits) — leave the `server.hmr` logic in `vite.config.ts` alone.
- The `@` import alias resolves to the **repo root** (`vite.config.ts` + `tsconfig.json`), but `src/` code currently uses relative imports throughout — match the surrounding style.
- Odoo datetimes arrive as non-ISO strings (`"YYYY-MM-DD HH:MM:SS"` in UTC); always parse them through `parseOdooDate` (`src/services/odoo.ts`), which normalizes to a JS `Date` (or `null`). Don't `new Date()` raw Odoo strings — Safari rejects them and Chrome misreads the timezone.
- **`order.note` is HTML**: Odoo sends `order.note` as raw HTML. Always sanitize with `DOMPurify.sanitize()` before `dangerouslySetInnerHTML`. Never render it raw.
- **Mobile layout**: `useMobile()` (breakpoint: `< 768px`) drives two separate rendering paths. `OrderDetailsModal` renders as a shadcn `Drawer` (bottom sheet) on mobile, `Dialog` on desktop. On mobile there is no TV: `/` redirects to `/admin`, which is the single orders screen. In the company section `AdminPanel` renders `MobileOrderList` (urgency-sorted compact rows, `src/components/mobile/`) instead of `OrdersTable`, with Vencidas / Por vencer / Mis órdenes shortcuts (`MobileShortcuts`, `src/services/mobileLookup.ts`), a "Seleccionar" mode for multi-order actions and "Asignar a…" inside the order detail. Spec: `docs/superpowers/specs/2026-12-01-movil-fusion-admin-design.md`. When adding new interactive UI, check `useMobile()` and handle both paths.
- **shadcn/ui primitives**: New UI components go in `src/components/ui/` following the existing shadcn pattern. Don't install a new component library for something shadcn already covers.

## Project Structure

```
.
├── src/
│   ├── main.tsx           # Entry point, PWA registration
│   ├── App.tsx            # Root router & auth initialization
│   ├── firebase.ts        # Firebase & Firestore initialization
│   ├── types.ts           # Shared TypeScript types (CompanyConfig, Odoo re-exports)
│   ├── pages/             # Route components (Admin, Stats, TV Dashboard)
│   ├── hooks/
│   │   ├── useOdooOrders.ts  # Shared React Query hook (TV, Admin, Stats)
│   │   ├── useMobile.ts   # Breakpoint hook (< 768 px) — drives mobile vs. desktop layout
│   │   ├── usePersistedState.ts  # localStorage-backed useState
│   │   └── useProximityVisible.ts
│   ├── components/
│   │   ├── admin/         # OrdersTable, ConfigTab, RequestsTab, ToolCribTab, OrderReportTab, AdminLoadingSkeletons
│   │   ├── ui/            # shadcn/ui primitives (dialog, drawer, badge, button, …)
│   │   ├── TVControlBar.tsx  # Client/status/text filters + pause (floating bar)
│   │   ├── OdooStatusBadge.tsx
│   │   ├── ErrorBoundary.tsx
│   │   └── ...            # Other reusable UI components
│   ├── services/
│   │   ├── companyConfigs.ts  # Firestore CRUD for delivery schedules
│   │   ├── odoo.ts        # Odoo API client (via proxy)
│   │   └── ...
│   └── utils/             # Helpers (formatPONumber, customerLogos, etc.)
├── shared/                # Logic shared between server.ts and functions/src/index.ts
│   ├── odooClient.ts      # OdooClient — Odoo JSON-RPC session + call_kw
├── server.ts             # Express proxy for Odoo (auth + CORS wrapper)
├── functions/src/
│   ├── index.ts           # Firebase Hosting deploy of the same /api/* routes
│   └── notifications.ts   # Scheduled Discord webhook alerts (order age/events)
├── firestore.rules       # Security rules for Firestore collections
├── vite.config.ts        # Vite + PWA + polyfills config
├── .env.example          # Environment variable template
├── docs/superpowers/     # Implementation plans & design specs (useful architectural context)
│   ├── plans/            # Numbered implementation plans per sprint
│   └── specs/            # Design spec docs referenced in CLAUDE.md
├── dev-dist/             # Auto-generated by vite-plugin-pwa — DO NOT EDIT
├── .stitch/              # Stitch design-tool artifact — safe to ignore
└── dist/                 # Build output (git-ignored)
```

## gstack

gstack es un conjunto de skills para Claude Code. Instalar con:

```bash
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack && cd ~/.claude/skills/gstack && ./setup
```

Regla: usar siempre `/browse` para navegación web — **nunca** usar herramientas `mcp__claude-in-chrome__*` directamente.

Skills disponibles:
`/office-hours`, `/plan-ceo-review`, `/plan-eng-review`, `/plan-design-review`, `/design-consultation`, `/design-shotgun`, `/design-html`, `/review`, `/ship`, `/land-and-deploy`, `/canary`, `/benchmark`, `/browse`, `/connect-chrome`, `/qa`, `/qa-only`, `/design-review`, `/setup-browser-cookies`, `/setup-deploy`, `/setup-gbrain`, `/retro`, `/investigate`, `/document-release`, `/document-generate`, `/codex`, `/cso`, `/autoplan`, `/plan-devex-review`, `/devex-review`, `/careful`, `/freeze`, `/guard`, `/unfreeze`, `/gstack-upgrade`, `/learn`

## Design System
Always read `DESIGN.md` before making any visual or UI decisions.
All font choices, colors, spacing, status/urgency rules, and aesthetic direction are defined there.
The implemented tokens live in `src/index.css` (`@theme`); `DESIGN.md` explains intent and the rules code must follow.
Do not deviate without explicit user approval. In QA/review, flag any code that doesn't match `DESIGN.md`.

