import { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { tap } from 'rxjs';
import { alerta } from './alertas';

// Mide las listas que entrega la API (un GET que responde un arreglo). Si una pasa de
// LISTA_ALERTA_FILAS filas (3.000 por defecto) o tarda más de LISTA_ALERTA_MS (3.000 ms), deja una
// alerta LISTA_GRANDE en el log: es la señal para que esa pantalla pida solo un periodo
// (?desde=…&hasta=…) en vez de la lista completa. Como cada ingreso carga varias listas, se avisa una
// vez por hora por ruta y empresa.

const UNA_HORA = 3_600_000;

export class MedicionListasInterceptor implements NestInterceptor {
  private readonly avisadas = new Map<string, number>();

  constructor(
    private readonly maxFilas = Number(process.env.LISTA_ALERTA_FILAS) || 3000,
    private readonly maxMs = Number(process.env.LISTA_ALERTA_MS) || 3000,
    private readonly reloj: () => number = Date.now,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler) {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    if (req.method !== 'GET') return next.handle();
    const inicio = this.reloj();
    return next.handle().pipe(
      tap((respuesta) => {
        if (!Array.isArray(respuesta)) return;
        const ms = this.reloj() - inicio;
        if (respuesta.length <= this.maxFilas && ms <= this.maxMs) return;
        const ruta = req.route?.path ?? req.path;
        const sede = req.user?.sedeCodigo ?? '';
        const clave = `${ruta}|${sede}`;
        const ahora = this.reloj();
        if (ahora - (this.avisadas.get(clave) ?? -Infinity) < UNA_HORA) return;
        this.avisadas.set(clave, ahora);
        alerta('LISTA_GRANDE', `${ruta} entregó ${respuesta.length} filas en ${ms} ms`, {
          filas: respuesta.length, ms, sede, periodo: req.query?.desde || req.query?.hasta ? 'filtrado' : 'completo',
        });
      }),
    );
  }
}
