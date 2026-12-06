# Backend — Sistema de Gestión de Transporte de Carga Pesada

API REST construida con **NestJS + Prisma + PostgreSQL**. Cubre todos los procesos de la web:
flota, conductores (con documentos), mantenimiento, repuestos, neumáticos, operaciones/despachos,
facturación SUNAT, planilla y usuarios — con autenticación **JWT** y **control por roles**.

## Stack

- **NestJS 11** (TypeScript)
- **Prisma 6** ORM
- **PostgreSQL**
- **JWT** (@nestjs/jwt + passport-jwt) y **bcryptjs**
- Validación con **class-validator**

## Requisitos

- Node 20+
- PostgreSQL (local, Docker o Railway)

## Puesta en marcha (local)

```bash
# 1) Variables de entorno
cp .env.example .env        # ajusta DATABASE_URL si hace falta

# 2) Base de datos (opción A: Docker)
docker compose up -d
# (opción B: Postgres local de Homebrew — ver DATABASE_URL en .env)

# 3) Dependencias, migración y datos de ejemplo
npm install
npx prisma migrate dev
npm run seed

# 4) Levantar en desarrollo
npm run start:dev
```

La API queda en `http://localhost:3001/api`.

## Usuarios de prueba (seed)

| Correo | Contraseña | Rol |
| --- | --- | --- |
| admin@transporte.pe | admin123 | Administrador |
| gerente@transporte.pe | gerente123 | Administrador |
| operador@transporte.pe | operador123 | Operador |
| mecanico@transporte.pe | mecanico123 | Mecánico |

## Endpoints

Todos bajo el prefijo `/api`. Requieren `Authorization: Bearer <token>` salvo los públicos.

| Método | Ruta | Descripción | Roles |
| --- | --- | --- | --- |
| GET | `/sedes` | Empresas/sedes activas (para el login) | público |
| POST | `/auth/login` | Login `{ email, password, sedeId }` → `{ access_token, user }` | público |
| GET | `/auth/me` | Usuario actual (incluye sede) | autenticado |
| GET | `/dashboard/resumen` | KPIs, gráficos y alertas (de la sede) | autenticado |
| GET/POST/PATCH/DELETE | `/vehiculos` | Flota (tractos y carretas) | todos (DELETE: Admin) |
| GET/POST/PATCH/DELETE | `/conductores` | Conductores + documentos | Admin, Operador |
| GET/POST/PATCH/DELETE | `/ordenes` | Mantenimiento (órdenes) | Admin, Mecánico |
| GET/POST/PATCH/DELETE | `/repuestos` | Repuestos | Admin, Mecánico |
| GET/POST/PATCH/DELETE | `/neumaticos` | Neumáticos por posición | Admin, Mecánico |
| GET/POST/PATCH/DELETE | `/viajes` | Operaciones / despachos (GET acepta `?desde=AAAA-MM-DD&hasta=AAAA-MM-DD`) | Admin, Operador |
| GET/POST/PATCH/DELETE | `/facturas` | Facturación SUNAT (GET acepta `?desde=…&hasta=…`, por fecha de emisión) | Admin, Operador |
| GET/POST/PATCH/DELETE | `/empleados` | Planilla / sueldos | Administrador |
| GET/POST/PATCH/DELETE | `/usuarios` | Usuarios (contraseñas hasheadas) | Administrador |

> Nota: el control fino de roles por módulo se aplica en el backend (guard de roles) y refleja
> el mismo mapa que usa el menú del frontend. Ajústalo en los `@Roles(...)` de cada controlador.

### Ejemplo

```bash
TOKEN=$(curl -s -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@transporte.pe","password":"admin123"}' | jq -r .access_token)

curl http://localhost:3001/api/vehiculos -H "Authorization: Bearer $TOKEN"
```

## Multi-sede (multi-empresa)

El sistema maneja **dos sedes**: **MGR** (Transportes y Servicios MGR S.A.C., RUC 20608118153) y
**MJG** (MJG Transportes S.A.C., RUC 20614975831). En el login se elige la sede; el JWT lleva el
`sedeId` y **todos los registros operativos se filtran por sede** (aislamiento de datos). Los
**usuarios son globales** (el mismo admin puede entrar a cualquier sede — pensado para pruebas).
Para agregar/editar sedes, ver la tabla `sedes` (seed en `prisma/seed.ts`).

## Formato de datos

- Las fechas puras (`vencimiento`, `fecha`, `fechaLimite`) se devuelven como `"YYYY-MM-DD"`.
- Los valores de estado/tipo usan exactamente las mismas cadenas que el frontend
  (p. ej. `"En taller"`, `"N. Crédito"`, `"Mecánico"`).
- El IGV de una factura se calcula automáticamente (18%) si no se envía.

## Despliegue en Railway

1. **New Project → Deploy from GitHub repo** → `zerpaerik/backend_transporte`.
2. Agregar el plugin **PostgreSQL** (Railway inyecta `DATABASE_URL`).
3. Variables de entorno:
   - `JWT_SECRET` = un secreto largo y aleatorio (**obligatorio**: sin él, o con el valor de
     ejemplo de `.env.example`, el backend no arranca)
   - `JWT_EXPIRES_IN` = `1d`
   - `FRONTEND_URL` = la URL del frontend (o `*` en demo)
4. Build: `npm run build` · Start: `npm start`
   (el `start` ejecuta `prisma migrate deploy` antes de arrancar).
5. Para cargar datos de ejemplo la primera vez: `npm run seed` (Railway → Shell del servicio).

## Lectura de documentos con IA (piloto, opcional)

Lee constancias de pago (Cobranzas) y documentos con vencimiento (conductores y flota) para
**proponer** los campos del formulario; la persona los revisa antes de guardar. Nunca guarda, emite
ni paga sola, y si la IA falla o no está configurada las pantallas funcionan a mano como siempre.

- Activar: `IA_PROVEEDOR=gemini` y `GEMINI_API_KEY` (llave de Google AI Studio). Modelo opcional en
  `IA_MODELO` (por defecto `gemini-4-hydrogen`). En el **nivel gratuito** Google puede usar los
  documentos enviados para mejorar sus productos; en el de pago no.
- `POST /api/ia/leer-documento` devuelve los campos propuestos; `PATCH /api/ia/sugerencias/:id`
  registra qué guardó la persona.
- `GET /api/ia/metricas?dias=14` (Administrador): campos llenados por la IA y cuántos se corrigieron
  (meta del piloto: menos de 1 de cada 10).
- Los fallos quedan en los logs como `[ALERTA] IA_ERROR`.

## Archivos en almacenamiento de objetos (R2, opcional)

Fotos, documentos de flota y conductores, archivos de citas, adjuntos de facturas y la carpeta de
archivos pueden guardarse en un bucket de **Cloudflare R2** (o cualquier almacenamiento compatible con
S3) en vez de la base. Está **apagado** mientras no se configure: todo sigue en PostgreSQL.

1. Crear un bucket **privado** y un token de API con permiso de lectura y escritura sobre él.
2. Configurar `ALMACEN_ENDPOINT`, `ALMACEN_BUCKET`, `ALMACEN_ACCESS_KEY_ID` y
   `ALMACEN_SECRET_ACCESS_KEY` (ver `.env.example`). Desde ese momento los archivos nuevos van al
   bucket y la base guarda solo su clave.
3. Los anteriores se siguen leyendo de la base. Para pasarlos: `npm run mover-archivos` (solo
   informa) y `npm run mover-archivos -- --mover` (los mueve; se puede cortar y volver a correr).

La API no cambia: las descargas siguen respondiendo `{ nombre, mime, base64 }`. Los fallos quedan en
los logs como `[ALERTA] ALMACEN`. Una vez movidos los archivos, no quitar las variables: sin ellas
esos archivos no se pueden abrir.

## Mantenimiento

- `npm run revisar-sedes`: lista las filas cuyo `sedeId` no corresponde a una empresa (las llaves
  hacia `sedes` se crearon `NOT VALID` para no frenar el despliegue). Con `-- --validar` valida la
  llave de cada tabla que ya está limpia.

## Estructura

```
prisma/
  schema.prisma      # modelo de datos
  seed.ts            # datos de ejemplo (mismos usuarios/volumen que la web)
src/
  main.ts            # bootstrap (CORS, validación, prefijo /api)
  app.module.ts      # guards globales JWT + roles
  auth/              # login, JWT, guards
  common/            # decoradores (@Roles, @Public, @CurrentUser), interceptor de fechas
  prisma/            # PrismaService
  vehiculos/ conductores/ ordenes/ repuestos/ neumaticos/
  viajes/ facturas/ empleados/ usuarios/   # un módulo CRUD por proceso
```
