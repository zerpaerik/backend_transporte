import 'reflect-metadata';
import { Logger, type LoggerService } from '@nestjs/common';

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
