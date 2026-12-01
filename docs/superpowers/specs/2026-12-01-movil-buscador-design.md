# Modo celular: búsqueda rápida en `/`

## Intención
En el celular la app no es un tablero: sirve para consultar una orden, ver qué urge y hacer acciones rápidas.

## Alcance
- Sí: `/` en < 768 px y el detalle de orden. No: Admin móvil, TV ≥ 768 px, rutas o endpoints nuevos.
- Anti-objetivo: duplicar búsqueda/urgencia/asignación o esconder órdenes sin avisar.

## Enfoques
A (elegido): `/` se vuelve buscador en el celular. B: mandar el celular al Admin; menos código, pero pantalla más pesada.

## Diseño
- Buscador fijo (mismo matcher y `vftv:tv:text` que la TV); atajos Vencidas / Por vencer (≤ 2 días) / Mis órdenes.
- Filas planas por urgencia (`src/services/mobileLookup.ts`): más atraso, luego compromiso cercano, sin fecha, entregadas.
- El filtro de cliente guardado de la TV no aplica en el celular.
- Detalle: ingeniero con Soltar / Seguir / Asignármela (mismas reglas que Admin) y remisiones también en órdenes abiertas.
- "Críticas" no se usa como atajo: incluye todas las vencidas.
