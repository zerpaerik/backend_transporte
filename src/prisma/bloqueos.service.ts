import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from './prisma.service';

/**
 * Bloqueos cortos guardados en la base de datos (tabla "bloqueos"), para que una operación no se
 * haga dos veces a la vez aunque Railway levante más de una instancia del backend: por ejemplo,
 * enviar el mismo comprobante a SUNAT con un doble clic o desde dos pestañas.
 *
 * - Tomar es atómico: se inserta la fila; si ya existe, solo se toma si venció (el proceso que la
 *   tenía se cayó sin soltarla). Con dos intentos simultáneos, PostgreSQL deja pasar a uno solo.
 * - Cada toma lleva un token: un proceso solo suelta su propio bloqueo, nunca el de otro.
 */
@Injectable()
export class BloqueosService {
  constructor(private readonly prisma: PrismaService) {}

  /** Ejecuta fn con la clave tomada; si ya está tomada, lanza el error que devuelve `ocupado`. */
  async conBloqueo<T>(clave: string, duracionMs: number, fn: () => Promise<T>, ocupado: () => Error): Promise<T> {
    const token = randomUUID();
    if (!(await this.tomar(clave, token, duracionMs))) throw ocupado();
    try {
      return await fn();
    } finally {
      await this.soltar(clave, token).catch(() => undefined); // si no se puede soltar, vence sola
    }
  }

  async tomar(clave: string, token: string, duracionMs: number, ahora = new Date()): Promise<boolean> {
    const hasta = new Date(ahora.getTime() + duracionMs);
    try {
      await this.prisma.bloqueo.create({ data: { clave, token, hasta } });
      return true;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      const r = await this.prisma.bloqueo.updateMany({ where: { clave, hasta: { lt: ahora } }, data: { token, hasta } });
      return r.count === 1;
    }
  }

  async soltar(clave: string, token: string): Promise<void> {
    await this.prisma.bloqueo.deleteMany({ where: { clave, token } });
  }
}
