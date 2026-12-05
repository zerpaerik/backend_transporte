import { ArgumentsHost, Catch, HttpException, type INestApplication } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import { alerta } from './alertas';
import { PrismaExceptionFilter } from './prisma-exception.filter';

/**
 * Deja como alerta todo error del servidor (5xx o inesperado) con el contexto de la petición. La
 * respuesta no cambia: la arma el filtro base de Nest, que además escribe el detalle del error.
 * Los errores del usuario (4xx: validación, permisos, no encontrado) no son alertas.
 */
@Catch()
export class ErroresFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() === 'http') {
      const status = exception instanceof HttpException ? exception.getStatus() : 500;
      if (status >= 500) {
        const req = host.switchToHttp().getRequest<Request & { user?: { id?: string; rol?: string; sedeCodigo?: string } }>();
        alerta('ERROR_SERVIDOR', (exception as Error)?.message || String(exception), {
          status,
          ruta: `${req.method} ${(req.originalUrl || req.url || '').split('?')[0]}`,
          sede: req.user?.sedeCodigo,
          rol: req.user?.rol,
          usuario: req.user?.id,
        });
      }
    }
    super.catch(exception, host);
  }
}

/**
 * Filtros globales de errores, en el orden correcto: Nest prueba los filtros globales del último
 * registrado al primero, así que el de Prisma va al final para atender primero sus errores
 * (duplicado → 409, no encontrado → 404) y ErroresFilter se encarga de todo lo demás.
 */
export function aplicarFiltrosDeErrores(app: INestApplication) {
  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new ErroresFilter(httpAdapter), new PrismaExceptionFilter());
}
