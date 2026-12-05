import 'reflect-metadata';
import { Logger, type LoggerService } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BloqueosService } from '../src/prisma/bloqueos.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * Tabla "bloqueos" en memoria con las mismas reglas que PostgreSQL: la clave es única (crear una
 * repetida da P2002) y updateMany/deleteMany solo tocan las filas que cumplen el filtro.
 */
export function tablaBloqueos() {
  const filas = new Map<string, { clave: string; token: string; hasta: Date }>();
  const bloqueo = {
    create: async ({ data }: any) => {
      if (filas.has(data.clave)) throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'prueba' });
      filas.set(data.clave, { ...data });
      return data;
    },
    updateMany: async ({ where, data }: any) => {
      const f = filas.get(where.clave);
      if (!f || !(f.hasta < where.hasta.lt)) return { count: 0 };
      Object.assign(f, data);
      return { count: 1 };
    },
    deleteMany: async ({ where }: any) => {
      const f = filas.get(where.clave);
      if (!f || f.token !== where.token) return { count: 0 };
      filas.delete(where.clave);
      return { count: 1 };
    },
  };
  return { filas, bloqueo, servicio: new BloqueosService({ bloqueo } as unknown as PrismaService) };
}

/**
 * Servicio de un módulo aunque no esté exportado (los módulos llevan DTO, servicio y controlador
 * en un solo archivo y solo exportan lo que usan otros módulos).
 */
export function proveedor(modulo: object, nombre: string): any {
  const p = (Reflect.getMetadata('providers', modulo) || []).find((x: any) => x?.name === nombre);
  if (!p) throw new Error(`El módulo no tiene el proveedor ${nombre}`);
  return p;
}

/** Captura lo que se escribe con el Logger de Nest (y evita que ensucie la salida de las pruebas). */
export function capturarLogs() {
  const lineas: { nivel: string; mensaje: string; contexto?: string }[] = [];
  const registrar = (nivel: string) => (mensaje: any, ...resto: any[]) => {
    lineas.push({ nivel, mensaje: String(mensaje), contexto: resto.length ? String(resto[resto.length - 1]) : undefined });
  };
  const logger: LoggerService = { log: registrar('log'), error: registrar('error'), warn: registrar('warn'), debug: registrar('debug'), verbose: registrar('verbose') };
  Logger.overrideLogger(logger);
  return { lineas, logger, alertas: () => lineas.filter((l) => l.mensaje.startsWith('[ALERTA]')).map((l) => l.mensaje) };
}
