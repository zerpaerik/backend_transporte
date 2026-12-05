// Enlace por nombre a conductores y clientes registrados. Se compara sin mayúsculas ni espacios de
// más (la misma regla que el relleno de la migración 20261205130000_viaje_conductor_cliente_id).

export const claveNombre = (s?: string | null) => (s || '').replace(/\s+/g, ' ').trim().toUpperCase();

/** Id del único registro con ese nombre; vacío si no hay ninguno o si hay más de uno (no se adivina). */
export function idUnicoPorNombre(filas: { id: string; nombre: string }[], nombre?: string | null): string {
  const k = claveNombre(nombre);
  if (!k) return '';
  const coincidencias = filas.filter((f) => claveNombre(f.nombre) === k);
  return coincidencias.length === 1 ? coincidencias[0].id : '';
}
