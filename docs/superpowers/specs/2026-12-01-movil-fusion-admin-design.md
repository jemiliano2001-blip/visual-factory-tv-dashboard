# Celular: una sola pantalla de órdenes (fusión de `/` y `/admin`)

Reemplaza a `2026-12-01-movil-buscador-design.md` en lo que toca a dónde vive el buscador.

## Por qué
En el celular `/` (buscador) y `/admin` mostraban la misma lista con la misma búsqueda y las mismas acciones.

## Enfoques
- **A (elegido):** todo vive en `/admin`; en celular `/` redirige y la lista del Admin usa las filas compactas del buscador. Reutiliza filtros en el link, selección, asignación y barra inferior.
- B: todo en `/`. URL más limpia, pero obligaba a mover o duplicar la lógica del Admin.

## Diseño (< 768 px)
- `/` redirige a `/admin`. Escritorio y TV no cambian.
- Órdenes: buscador fijo + "Filtros", atajos Vencidas / Por vencer / Mis órdenes, "Seleccionar" para varias órdenes, filas compactas ordenadas por urgencia; tocar abre el detalle.
- El detalle gana "Asignar a…" y conserva el horario manual como respaldo.
- Sin agrupado por compañía ni densidad en la lista; sin link "TV en vivo".
- Excel, imprimir, vistas guardadas y copiar link siguen en "Filtros".

## No-objetivos
Endpoints, reglas, rutas nuevas, Tool Crib / Solicitudes / Facturadas / Configuración / Estadísticas por dentro.
