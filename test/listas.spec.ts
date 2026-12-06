import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { of, lastValueFrom } from 'rxjs';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { capturarLogs } from './utils';
import { rangoDe, filtroDia, filtroMomento } from '../src/common/rango-fechas';
import { MedicionListasInterceptor } from '../src/common/medicion-listas.interceptor';
import { ViajesService } from '../src/viajes/viajes.module';
import { FacturasService } from '../src/facturas/facturas.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const logs = capturarLogs();
const status = (fn: () => unknown) => { try { fn(); return 200; } catch (e: any) { return e.getStatus?.() ?? 500; } };

describe('Periodo opcional de las listas (?desde y ?hasta)', () => {
  it('sin parámetros no hay filtro: la lista sale completa, como siempre', () => {
    assert.equal(rangoDe(undefined, undefined), null);
    assert.equal(rangoDe('', ''), null);
  });

  it('acepta uno o los dos extremos', () => {
    assert.deepEqual(rangoDe('2026-01-01', '2026-12-31'), { desde: '2026-01-01', hasta: '2026-12-31' });
    assert.deepEqual(rangoDe('2026-06-01', undefined), { desde: '2026-06-01', hasta: undefined });
    assert.deepEqual(rangoDe(undefined, '2026-06-30'), { desde: undefined, hasta: '2026-06-30' });
  });

  it('una fecha mal escrita, inexistente o un periodo al revés es un 400 (nunca un 500)', () => {
    for (const [d, h] of [['01/12/2026', ''], ['2026-13-01', ''], ['2026-02-30', ''], ['', '2026-04-31'], ['2026-12-31', '2026-01-01']]) {
      assert.equal(status(() => rangoDe(d, h)), 400, `${d} → ${h}`);
    }
  });

  it('fecha de solo día: se compara el día tal cual; marca de tiempo: el día completo de Perú', () => {
    const r = { desde: '2026-12-01', hasta: '2026-12-31' };
    assert.deepEqual(filtroDia(r), { gte: new Date('2026-12-01T00:00:00Z'), lte: new Date('2026-12-31T00:00:00Z') });
    const m = filtroMomento(r);
    assert.equal(m.gte?.toISOString(), '2026-12-01T05:00:00.000Z');
    assert.equal(m.lte?.toISOString(), '2027-01-01T04:59:59.999Z');
    assert.deepEqual(filtroDia({ hasta: '2026-12-31' }), { lte: new Date('2026-12-31T00:00:00Z') });
  });

  it('viajes: por fecha del viaje o, si no se ingresó, por el día de registro; el conductor sigue viendo solo los suyos', async () => {
    const consultas: any[] = [];
    const prisma = { viaje: { findMany: async (q: any) => { consultas.push(q); return []; } } } as unknown as PrismaService;
    const svc = new ViajesService(prisma, {} as any, {} as any);
    await svc.findAll('s1');
    await svc.findAll('s1', 'JUAN PEREZ', { desde: '2026-12-01' });
    assert.deepEqual(consultas[0].where, { sedeId: 's1' });
    assert.deepEqual(consultas[1].where, {
      sedeId: 's1', conductor: 'JUAN PEREZ',
      OR: [{ fechaViaje: { gte: new Date('2026-12-01T00:00:00Z') } }, { fechaViaje: null, createdAt: { gte: new Date('2026-12-01T05:00:00Z') } }],
    });
  });

  it('facturas: por fecha de emisión; sin periodo, la misma consulta de siempre', async () => {
    const consultas: any[] = [];
    const prisma = { factura: { findMany: async (q: any) => { consultas.push(q); return []; } } } as unknown as PrismaService;
    const svc = new FacturasService(prisma, {} as any);
    await svc.findAll('s1');
    await svc.findAll('s1', { desde: '2026-01-01', hasta: '2026-01-31' });
    assert.deepEqual(consultas[0].where, { sedeId: 's1' });
    assert.deepEqual(consultas[1].where, { sedeId: 's1', fecha: { gte: new Date('2026-01-01T00:00:00Z'), lte: new Date('2026-01-31T00:00:00Z') } });
    assert.deepEqual(consultas[1].omit, { xml: true, cdr: true }, 'la lista sigue sin XML ni CDR');
  });
});

describe('Medición de las listas (alerta LISTA_GRANDE)', () => {
  function contexto(metodo = 'GET', query: Record<string, string> = {}) {
    const req = { method: metodo, route: { path: '/api/viajes' }, path: '/api/viajes', query, user: { sedeCodigo: 'mgr' } };
    return { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  }
  const responde = (valor: unknown, demora = 0, reloj?: { t: number }): CallHandler => ({
    handle: () => { if (reloj) reloj.t += demora; return of(valor); },
  });
  const filas = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i }));
  const alertas = () => logs.alertas().filter((a) => a.includes('LISTA_GRANDE'));

  it('avisa cuando una lista pasa del tope de filas, una vez por hora por ruta y empresa', async () => {
    const reloj = { t: 0 };
    const medir = new MedicionListasInterceptor(100, 3000, () => reloj.t);
    const antes = alertas().length;
    await lastValueFrom(medir.intercept(contexto(), responde(filas(100))));
    assert.equal(alertas().length, antes, '100 filas está dentro del tope');
    await lastValueFrom(medir.intercept(contexto(), responde(filas(101))));
    assert.equal(alertas().length, antes + 1);
    assert.match(alertas().slice(-1)[0], /LISTA_GRANDE · \/api\/viajes entregó 101 filas en 0 ms · filas=101 · ms=0 · sede="mgr" · periodo="completo"/);
    reloj.t += 30 * 60_000;
    await lastValueFrom(medir.intercept(contexto(), responde(filas(150))));
    assert.equal(alertas().length, antes + 1, 'dentro de la hora no se repite');
    reloj.t += 31 * 60_000;
    await lastValueFrom(medir.intercept(contexto('GET', { desde: '2026-01-01' }), responde(filas(150))));
    assert.equal(alertas().length, antes + 2, 'pasada la hora vuelve a avisar');
    assert.match(alertas().slice(-1)[0], /periodo="filtrado"/);
  });

  it('avisa cuando una lista tarda demasiado, aunque sea corta', async () => {
    const reloj = { t: 0 };
    const medir = new MedicionListasInterceptor(3000, 2000, () => reloj.t);
    const antes = alertas().length;
    await lastValueFrom(medir.intercept(contexto(), responde(filas(5), 2500, reloj)));
    assert.equal(alertas().length, antes + 1);
    assert.match(alertas().slice(-1)[0], /5 filas en 2500 ms/);
  });

  it('no mide lo que no es una lista ni lo que no es GET, y no altera la respuesta', async () => {
    const medir = new MedicionListasInterceptor(1, 0, () => 0);
    const antes = alertas().length;
    const objeto = { id: 'f1' };
    assert.equal(await lastValueFrom(medir.intercept(contexto(), responde(objeto))), objeto);
    const lista = filas(10);
    assert.equal(await lastValueFrom(medir.intercept(contexto('POST'), responde(lista))), lista);
    assert.equal(alertas().length, antes);
  });
});
