import { PrismaClient } from '@prisma/client';

// Revisa las llaves foráneas hacia sedes (migración 20261206120000_sede_llaves_foraneas).
// Esas llaves se crearon NOT VALID: rigen para todo lo que se guarde desde entonces, pero no revisan
// las filas que ya existían. Este script lista, por tabla, las filas cuyo sedeId no es una empresa
// (p. ej. sedeId vacío de antes de las sedes) y NO borra ni cambia datos.
//
//   npm run revisar-sedes              → solo informa
//   npm run revisar-sedes -- --validar → además valida la llave de cada tabla que ya está limpia,
//                                        para que también cubra las filas existentes
//
// En Railway: pestaña Shell del servicio → npm run revisar-sedes

const prisma = new PrismaClient();
const VALIDAR = process.argv.includes('--validar');

// Los nombres vienen del catálogo de PostgreSQL (no del usuario); igual se citan como identificadores.
const id = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function main() {
  const llaves = await prisma.$queryRaw<{ tabla: string; llave: string; columna: string; validada: boolean }[]>`
    SELECT t.relname AS tabla, c.conname AS llave, a.attname AS columna, c.convalidated AS validada
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'sedes'::regclass
    ORDER BY t.relname`;
  if (!llaves.length) {
    console.log('No hay llaves hacia sedes: falta aplicar las migraciones (npm run prisma:deploy).');
    return;
  }

  let pendientes = 0;
  for (const k of llaves) {
    const huerfanas = await prisma.$queryRawUnsafe<{ valor: string; filas: bigint }[]>(
      `SELECT x.${id(k.columna)} AS valor, COUNT(*) AS filas FROM ${id(k.tabla)} x
       WHERE NOT EXISTS (SELECT 1 FROM "sedes" s WHERE s."id" = x.${id(k.columna)})
       GROUP BY x.${id(k.columna)} ORDER BY filas DESC`,
    );
    const total = huerfanas.reduce((s, h) => s + Number(h.filas), 0);
    if (total) {
      pendientes++;
      const detalle = huerfanas.map((h) => `${h.valor === '' ? '(vacío)' : JSON.stringify(h.valor)} ×${h.filas}`).join(', ');
      console.log(`⚠️  ${k.tabla}: ${total} fila(s) sin empresa → ${detalle}`);
      continue;
    }
    if (k.validada) { console.log(`✅ ${k.tabla}: limpia, llave validada`); continue; }
    if (!VALIDAR) { console.log(`✅ ${k.tabla}: limpia (falta validar la llave: ejecuta con --validar)`); continue; }
    await prisma.$executeRawUnsafe(`ALTER TABLE ${id(k.tabla)} VALIDATE CONSTRAINT ${id(k.llave)}`);
    console.log(`✅ ${k.tabla}: limpia, llave validada ahora`);
  }

  if (pendientes) {
    console.log(`\n${pendientes} tabla(s) con filas sin empresa. Esas filas no aparecen en ninguna pantalla:`);
    console.log('asígnalas a la empresa que corresponda o bórralas, y vuelve a ejecutar este script.');
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
