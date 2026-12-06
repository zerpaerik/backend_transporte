import { BadRequestException } from '@nestjs/common';

// Filtro opcional por periodo de las listas grandes: GET /viajes, /facturas o /combustible con
// ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD (cualquiera de los dos puede faltar). Sin ellos la lista sale
// completa, como siempre. Es lo que usarán las pantallas cuando las listas crezcan (la alerta
// LISTA_GRANDE avisa cuándo). Los parámetros desconocidos se siguen ignorando, como hasta ahora.

const DIA = /^\d{4}-\d{2}-\d{2}$/;

function dia(valor: unknown, nombre: string): string | undefined {
  if (valor === undefined || valor === '') return undefined;
  const v = String(valor);
  // 2026-02-30 tiene el formato pero no existe (según el motor, Date lo rechaza o lo pasa a marzo).
  const d = new Date(`${v}T00:00:00Z`);
  if (!DIA.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw new BadRequestException(`"${nombre}" debe ser una fecha AAAA-MM-DD.`);
  }
  return v;
}

/** Lee ?desde y ?hasta. Devuelve null si no vino ninguno (lista completa). */
export function rangoDe(desdeTexto?: unknown, hastaTexto?: unknown): { desde?: string; hasta?: string } | null {
  const desde = dia(desdeTexto, 'desde');
  const hasta = dia(hastaTexto, 'hasta');
  if (desde && hasta && desde > hasta) throw new BadRequestException('"desde" no puede ser posterior a "hasta".');
  return desde || hasta ? { desde, hasta } : null;
}

/** Filtro para una columna de solo fecha (@db.Date): se compara el día tal cual. */
export function filtroDia(r: { desde?: string; hasta?: string }) {
  return {
    ...(r.desde ? { gte: new Date(`${r.desde}T00:00:00Z`) } : {}),
    ...(r.hasta ? { lte: new Date(`${r.hasta}T00:00:00Z`) } : {}),
  };
}

/** El mismo periodo para una marca de tiempo (p. ej. createdAt), en días de Perú. */
export function filtroMomento(r: { desde?: string; hasta?: string }) {
  return {
    ...(r.desde ? { gte: new Date(`${r.desde}T00:00:00-05:00`) } : {}),
    ...(r.hasta ? { lte: new Date(`${r.hasta}T23:59:59.999-05:00`) } : {}),
  };
}
