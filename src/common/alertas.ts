import { Logger } from '@nestjs/common';

// Alertas operativas en los logs de Railway, siempre en una línea y con el mismo formato, para
// encontrarlas buscando "[ALERTA]" (o una categoría) en los logs del servicio. Ejemplo:
//   [ALERTA] MIFACT_RECHAZO · FN01-00000012 rechazado por SUNAT · ruc="20616110340" · detalle="..."
// Categorías:
//   ERROR_SERVIDOR  error inesperado de la API (5xx)        ERROR_BD     error de la base de datos
//   MIFACT_RECHAZO  comprobante rechazado por SUNAT (104)   MIFACT_ERROR MiFact no aceptó el envío
//   GRE_RECHAZO     guía rechazada por SUNAT (104)          GRE_ERROR    MiFact no aceptó la guía
//   FRONTEND        error de JavaScript en el navegador     IA_ERROR     la lectura con IA falló (cuota, llave…)
//   LISTA_GRANDE    una lista pasó del tamaño o del tiempo aceptable (es hora de pedirla por periodo)
//   ALMACEN         el almacenamiento de archivos (R2) falló o está mal configurado
export type CategoriaAlerta =
  | 'ERROR_SERVIDOR' | 'ERROR_BD' | 'MIFACT_RECHAZO' | 'MIFACT_ERROR' | 'GRE_RECHAZO' | 'GRE_ERROR' | 'FRONTEND' | 'IA_ERROR'
  | 'LISTA_GRANDE' | 'ALMACEN';

const logger = new Logger('Alertas');

// Una línea por alerta: sin saltos de línea (no se pueden fabricar líneas falsas) y con tope de largo.
const enUnaLinea = (v: unknown, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function alerta(categoria: CategoriaAlerta, mensaje: string, datos: Record<string, unknown> = {}): void {
  const extra = Object.entries(datos)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'number' ? v : JSON.stringify(enUnaLinea(v))}`)
    .join(' · ');
  logger.error(`[ALERTA] ${categoria} · ${enUnaLinea(mensaje)}${extra ? ` · ${extra}` : ''}`);
}
