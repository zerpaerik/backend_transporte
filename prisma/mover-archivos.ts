import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { ClienteS3, configAlmacen } from '../src/almacen/s3';

// Mueve al almacenamiento de objetos (Cloudflare R2 u otro compatible con S3) los archivos que
// todavía están en la base. Los archivos nuevos van al almacenamiento en cuanto se configuran las
// variables ALMACEN_*; este script pasa los anteriores. Mientras tanto se siguen leyendo de la base,
// así que se puede correr cuando convenga, cortar y volver a correr: cada archivo se sube y se marca
// de uno en uno, y los que ya tienen clave no se vuelven a tocar.
//
//   npm run mover-archivos             → solo informa cuántos archivos quedan en la base y cuánto pesan
//   npm run mover-archivos -- --mover  → los sube y deja en la base solo su clave
//
// En Railway: pestaña Shell del servicio (ya tiene las variables) → npm run mover-archivos

if (existsSync('.env')) process.loadEnvFile('.env');
const prisma = new PrismaClient();
const MOVER = process.argv.includes('--mover');
const LOTE = 5; // filas leídas por consulta (un archivo puede pesar hasta 20 MB)

interface Tabla {
  titulo: string;
  tipo: string; // grupo de la clave, el mismo que usa el servidor al subir
  tabla: string;
  bytes: string;
  clave: string;
  mime: string; // expresión SQL
  sede: string; // expresión SQL
  union?: string; // JOIN hasta la tabla que tiene la sede
  obligatoria: boolean; // la columna de bytes es NOT NULL: se deja vacía en vez de NULL
}

// Nombres fijos del esquema (no vienen del usuario).
const TABLAS: Tabla[] = [
  { titulo: 'Fotos de vehículos', tipo: 'vehiculos/fotos', tabla: 'vehiculos', bytes: 'foto', clave: 'fotoClave', mime: `coalesce(t."fotoMime", 'image/jpeg')`, sede: 't."sedeId"', obligatoria: false },
  { titulo: 'Fotos de conductores', tipo: 'conductores/fotos', tabla: 'conductores', bytes: 'foto', clave: 'fotoClave', mime: `coalesce(t."fotoMime", 'image/jpeg')`, sede: 't."sedeId"', obligatoria: false },
  {
    titulo: 'Documentos de vehículos', tipo: 'vehiculos/documentos', tabla: 'documentos_vehiculo', bytes: 'archivo', clave: 'archivoClave',
    mime: `coalesce(t."archivoMime", 'application/pdf')`, sede: 'p."sedeId"', union: 'JOIN "vehiculos" p ON p."id" = t."vehiculoId"', obligatoria: false,
  },
  {
    titulo: 'Documentos de conductores', tipo: 'conductores/documentos', tabla: 'documentos_conductor', bytes: 'archivo', clave: 'archivoClave',
    mime: `coalesce(t."archivoMime", 'application/pdf')`, sede: 'p."sedeId"', union: 'JOIN "conductores" p ON p."id" = t."conductorId"', obligatoria: false,
  },
  { titulo: 'Carpeta de archivos', tipo: 'archivos', tabla: 'archivos', bytes: 'data', clave: 'dataClave', mime: 't."mime"', sede: 't."sedeId"', obligatoria: true },
  {
    titulo: 'Archivos de citas', tipo: 'citas', tabla: 'cita_archivos', bytes: 'archivo', clave: 'archivoClave',
    mime: 't."mime"', sede: 'p."sedeId"', union: 'JOIN "viajes" p ON p."id" = t."viajeId"', obligatoria: true,
  },
  {
    titulo: 'Adjuntos de facturas', tipo: 'facturas/adjuntos', tabla: 'factura_comprobantes_pago', bytes: 'archivo', clave: 'archivoClave',
    mime: 't."mime"', sede: 'p."sedeId"', union: 'JOIN "facturas" p ON p."id" = t."facturaId"', obligatoria: true,
  },
];

const pendiente = (t: Tabla) => `t."${t.clave}" IS NULL AND octet_length(t."${t.bytes}") > 0`;
const md5 = (datos: Uint8Array) => createHash('md5').update(datos).digest('hex');
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function main() {
  const { config, problema } = configAlmacen();
  console.log(config ? `Almacenamiento: ${new URL(config.endpoint).host}/${config.bucket}` : `Almacenamiento sin configurar. ${problema}`.trim());

  const resumen: { t: Tabla; filas: number; bytes: number }[] = [];
  for (const t of TABLAS) {
    const [r] = await prisma.$queryRawUnsafe<{ filas: number; bytes: bigint }[]>(
      `SELECT count(*)::int AS filas, coalesce(sum(octet_length(t."${t.bytes}")), 0)::bigint AS bytes FROM "${t.tabla}" t WHERE ${pendiente(t)}`,
    );
    resumen.push({ t, filas: r.filas, bytes: Number(r.bytes) });
  }
  const total = resumen.reduce((s, r) => s + r.bytes, 0);
  console.log('\nArchivos que siguen en la base:');
  for (const r of resumen) console.log(`  ${r.t.titulo.padEnd(28)} ${String(r.filas).padStart(6)}  ${mb(r.bytes).padStart(10)}`);
  console.log(`  ${'Total'.padEnd(28)} ${String(resumen.reduce((s, r) => s + r.filas, 0)).padStart(6)}  ${mb(total).padStart(10)}`);

  if (!MOVER) {
    console.log('\nNo se cambió nada. Para moverlos: npm run mover-archivos -- --mover');
    return;
  }
  if (!config) throw new Error('Configura las variables ALMACEN_* (ver .env.example) antes de mover los archivos.');
  const cliente = new ClienteS3(config);

  let movidos = 0;
  let pesoMovido = 0;
  let cambiados = 0;
  for (const { t, filas } of resumen) {
    if (!filas) continue;
    console.log(`\n${t.titulo}…`);
    let ultimo = '';
    let enTabla = 0;
    for (;;) {
      const lote = await prisma.$queryRawUnsafe<{ id: string; sede: string; mime: string; datos: Uint8Array }[]>(
        `SELECT t."id" AS id, ${t.sede} AS sede, ${t.mime} AS mime, t."${t.bytes}" AS datos
         FROM "${t.tabla}" t ${t.union ?? ''}
         WHERE ${pendiente(t)} AND t."id" > $1 ORDER BY t."id" LIMIT ${LOTE}`,
        ultimo,
      );
      if (!lote.length) break;
      for (const f of lote) {
        ultimo = f.id;
        const datos = Buffer.from(f.datos);
        const clave = `${f.sede || 'sin-sede'}/${t.tipo}/${randomUUID()}`;
        await cliente.guardar(clave, datos, f.mime);
        // Se marca solo si el archivo sigue igual: si alguien lo reemplazó mientras tanto, se deja
        // como está y se borra la copia recién subida.
        const n = await prisma.$executeRawUnsafe(
          `UPDATE "${t.tabla}" SET "${t.clave}" = $1, "${t.bytes}" = ${t.obligatoria ? `''::bytea` : 'NULL'}
           WHERE "id" = $2 AND "${t.clave}" IS NULL AND md5("${t.bytes}") = $3`,
          clave, f.id, md5(datos),
        );
        if (n === 1) {
          movidos++;
          enTabla++;
          pesoMovido += datos.length;
        } else {
          await cliente.borrar(clave);
          cambiados++;
        }
      }
      console.log(`  ${enTabla} de ${filas} movidos`);
    }
  }
  console.log(`\nListo: ${movidos} archivos movidos (${mb(pesoMovido)}).${cambiados ? ` ${cambiados} cambiaron mientras tanto y se dejaron como estaban: vuelve a correr el script.` : ''}`);
  console.log('PostgreSQL reutiliza el espacio liberado; para devolverlo al disco hace falta un VACUUM FULL en una ventana de mantenimiento.');
}

main()
  .catch((e) => {
    console.error(`\nError: ${e?.message ?? e}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
