# Proxy venta teórica Plasticauchos

Back de la venta teórica. Guarda el token fuera de la web y valida los datos antes de registrar.

| Ruta | Qué hace |
|---|---|
| `GET /` | Healthcheck |
| `GET /api/ingreso/:cedula` | Valida el ingreso de hoy y entrega los datos del punto y todos los productos |
| `POST /api/venta/:cedula` | Registra una venta: `{ "producto", "talla", "cantidad", "envio" }` |

`envio` es un código único por venta: si se reintenta con el mismo, no se duplica. Los errores responden `{ codigo, error }`, con el mensaje listo para mostrar.

Hay que tener ingreso registrado hoy (hora de Colombia) y no haber marcado salida.

## Railway

1. Crear un servicio desde este repositorio y elegir la rama `Proxy`, con una sola réplica.
2. Agregar las variables `API_TOKEN` y `ALLOWED_ORIGINS` (ver `.env.example`).
3. Generar un dominio público en Settings → Networking.

## Pruebas

`npm test` usa una base simulada; no toca la real.
