import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

// Límite de intentos fallidos de inicio de sesión, por cuenta (correo). Frena la prueba de
// contraseñas sin afectar a quien entra bien: los ingresos correctos no cuentan y limpian el
// contador. Es por cuenta y no por IP porque detrás del proxy de Railway, y en una oficina con una
// sola salida a internet, muchos usuarios comparten la misma IP y se bloquearían entre sí.
// Vive en memoria: se reinicia al desplegar y, con varias instancias, cada una lleva su cuenta.
export const MAX_FALLOS = 5;
export const VENTANA_MS = 15 * 60_000; // los fallos se cuentan dentro de esta ventana
export const BLOQUEO_MS = 15 * 60_000; // espera al llegar al máximo de fallos
const MAX_REGISTROS = 10_000; // tope de memoria ante correos inventados

interface Registro {
  fallos: number;
  desde: number; // primer fallo de la ventana actual
  bloqueadoHasta: number;
}

@Injectable()
export class LoginAttemptsService {
  private readonly registros = new Map<string, Registro>();

  private clave(email: string): string {
    return (email || '').trim().toLowerCase();
  }

  /** Rechaza con 429 si la cuenta está bloqueada por intentos fallidos. */
  verificar(email: string, ahora = Date.now()): void {
    const r = this.registros.get(this.clave(email));
    if (!r || r.bloqueadoHasta <= ahora) return;
    const minutos = Math.ceil((r.bloqueadoHasta - ahora) / 60_000);
    throw new HttpException(
      `Demasiados intentos fallidos. Vuelve a intentarlo en ${minutos} minuto${minutos === 1 ? '' : 's'}.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Cuenta un intento fallido; al llegar al máximo, bloquea la cuenta por BLOQUEO_MS. */
  registrarFallo(email: string, ahora = Date.now()): void {
    const k = this.clave(email);
    let r = this.registros.get(k);
    if (!r || (r.bloqueadoHasta <= ahora && ahora - r.desde > VENTANA_MS)) {
      r = { fallos: 0, desde: ahora, bloqueadoHasta: 0 };
    }
    r.fallos += 1;
    if (r.fallos >= MAX_FALLOS) r.bloqueadoHasta = ahora + BLOQUEO_MS;
    this.registros.delete(k); // reinsertar deja los más recientes al final (para el tope de memoria)
    this.registros.set(k, r);
    this.podar(ahora);
  }

  /** Ingreso correcto: se olvidan los fallos de la cuenta. */
  limpiar(email: string): void {
    this.registros.delete(this.clave(email));
  }

  private podar(ahora: number): void {
    if (this.registros.size <= MAX_REGISTROS) return;
    for (const [k, r] of this.registros) {
      if (r.bloqueadoHasta <= ahora && ahora - r.desde > VENTANA_MS) this.registros.delete(k);
    }
    // Si aún se pasa del tope, se descartan los más antiguos.
    for (const k of this.registros.keys()) {
      if (this.registros.size <= MAX_REGISTROS) break;
      this.registros.delete(k);
    }
  }
}
