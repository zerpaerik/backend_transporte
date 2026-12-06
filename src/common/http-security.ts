import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { json, urlencoded } from 'express';

// Rutas que reciben archivos en base64 dentro del JSON (fotos, documentos, adjuntos): solo ellas
// aceptan cuerpos de hasta 25 MB; el resto, hasta 1 MB. Al agregar un endpoint que reciba
// archivos, súmalo aquí o responderá 413. Express no distingue mayúsculas en las rutas: aquí tampoco.
const RUTAS_CON_ARCHIVOS: RegExp[] = [
  /^\/api\/archivos(\/|$)/i, // gestor documental
  /^\/api\/(conductores|vehiculos)\/[^/]+\/(foto|documentos)(\/|$)/i, // foto y documentos con adjunto
  /^\/api\/conductores(\/[^/]+)?\/?$/i, // alta y edición de conductor (puede traer documentos adjuntos)
  /^\/api\/devoluciones\/[^/]+\/archivos(\/|$)/i, // citas de devolución
  /^\/api\/facturas\/[^/]+\/comprobantes-pago(\/|$)/i, // constancias de pago y documentos para el cobro
  /^\/api\/ia\/leer-documento\/?$/i, // documento que lee la IA
];
export const LIMITE_ARCHIVOS = '25mb';
export const LIMITE_GENERAL = '1mb';

export function esRutaConArchivos(path: string): boolean {
  return RUTAS_CON_ARCHIVOS.some((r) => r.test(path));
}

// Encabezados de seguridad para una API que solo responde JSON. Se fijan a mano (sin helmet) para
// no incluir políticas pensadas para páginas web, como Cross-Origin-Resource-Policy, que podrían
// afectar al frontend, que está en otro dominio.
function encabezadosSeguridad(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
}

/**
 * Encabezados de seguridad y lectura del cuerpo con límite según la ruta. Requiere crear la app
 * con { bodyParser: false }, para que Nest no registre su propio lector con otro límite.
 */
export function aplicarSeguridadHttp(app: INestApplication) {
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  app.use(encabezadosSeguridad);

  const grande = [json({ limit: LIMITE_ARCHIVOS }), urlencoded({ extended: true, limit: LIMITE_ARCHIVOS })];
  const normal = [json({ limit: LIMITE_GENERAL }), urlencoded({ extended: true, limit: LIMITE_GENERAL })];
  app.use((req: Request, res: Response, next: NextFunction) => {
    const [leerJson, leerForm] = esRutaConArchivos(req.path) ? grande : normal;
    leerJson(req, res, (err?: unknown) => (err ? next(err) : leerForm(req, res, next)));
  });

  // Cuerpo demasiado grande: respuesta JSON con mensaje claro (como el resto de errores de la API).
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (err?.type !== 'entity.too.large') return next(err);
    const archivos = esRutaConArchivos(req.path);
    res.status(413).json({
      statusCode: 413,
      error: 'Payload Too Large',
      message: archivos
        ? `El archivo supera el máximo permitido (${LIMITE_ARCHIVOS.toUpperCase()}).`
        : 'La solicitud es demasiado grande.',
    });
  });
}
