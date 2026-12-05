import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, Get, Module, ForbiddenException, ServiceUnavailableException, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { capturarLogs } from './utils';
import { alerta } from '../src/common/alertas';
import { aplicarFiltrosDeErrores } from '../src/common/errores.filter';
import { MonitoreoService, MAX_ERRORES_POR_MINUTO } from '../src/monitoreo/monitoreo.module';
import type { JwtUser } from '../src/common/decorators';

const logs = capturarLogs();
const ultimaAlerta = () => logs.alertas().slice(-1)[0];

describe('Formato de las alertas en el log', () => {
  it('una sola línea con prefijo, categoría y datos; omite los datos vacíos', () => {
    alerta('ERROR_BD', 'Fallo al guardar', { codigo: 'P2003', status: 500, vacio: '', nulo: null });
    assert.equal(ultimaAlerta(), '[ALERTA] ERROR_BD · Fallo al guardar · codigo="P2003" · status=500');
  });

  it('los saltos de línea y comillas del texto no rompen la línea (no se pueden fabricar líneas falsas)', () => {
    alerta('FRONTEND', 'línea 1\n[ALERTA] falsa', { detalle: 'a\r\nb "c"' });
    assert.equal(ultimaAlerta(), '[ALERTA] FRONTEND · línea 1 [ALERTA] falsa · detalle="a b \\"c\\""');
  });

  it('textos largos se recortan', () => {
    alerta('FRONTEND', 'x'.repeat(2000));
    assert.ok(ultimaAlerta().length < 600);
  });
});

describe('Errores del servidor en una app Nest real (filtros globales en el orden de producción)', () => {
  const PRISMA = (code: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError(`Error ${code} de prueba`, { code, clientVersion: 'prueba', meta });

  @Controller('prueba')
  class PruebaController {
    @Get('inesperado') inesperado() { throw new Error('Se cayó algo inesperado'); }
    @Get('prohibido') prohibido() { throw new ForbiddenException('No tienes permisos para este módulo.'); }
    @Get('mifact') mifact() { throw new ServiceUnavailableException('No se pudo contactar a MiFact.'); }
    @Get('duplicado') duplicado() { throw PRISMA('P2002', { target: ['sedeId', 'placa'] }); }
    @Get('no-existe') noExiste() { throw PRISMA('P2025'); }
    @Get('bd') bd() { throw PRISMA('P2003'); }
  }
  @Module({ controllers: [PruebaController] })
  class PruebaModule {}

  let app: INestApplication;
  let url = '';
  before(async () => {
    app = await NestFactory.create(PruebaModule, { logger: logs.logger });
    app.setGlobalPrefix('api');
    aplicarFiltrosDeErrores(app);
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${app.getHttpServer().address().port}/api/prueba`;
  });
  after(() => app.close());

  const pedir = async (ruta: string) => {
    const antes = logs.alertas().length;
    const r = await fetch(`${url}/${ruta}?id=123`);
    return { status: r.status, body: await r.json(), alertas: logs.alertas().slice(antes) };
  };

  it('error inesperado: misma respuesta 500 de siempre y alerta con la ruta (sin la query)', async () => {
    const r = await pedir('inesperado');
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { statusCode: 500, message: 'Internal server error' });
    assert.deepEqual(r.alertas, ['[ALERTA] ERROR_SERVIDOR · Se cayó algo inesperado · status=500 · ruta="GET /api/prueba/inesperado"']);
  });

  it('503 (p. ej. MiFact sin respuesta): se responde igual y queda como alerta', async () => {
    const r = await pedir('mifact');
    assert.equal(r.status, 503);
    assert.equal(r.body.message, 'No se pudo contactar a MiFact.');
    assert.equal(r.alertas.length, 1);
  });

  it('errores del usuario (403) no son alertas', async () => {
    const r = await pedir('prohibido');
    assert.equal(r.status, 403);
    assert.equal(r.body.message, 'No tienes permisos para este módulo.');
    assert.deepEqual(r.alertas, []);
  });

  it('Prisma sigue respondiendo 409 en un duplicado y 404 si no existe, sin alertas', async () => {
    const dup = await pedir('duplicado');
    assert.equal(dup.status, 409);
    assert.equal(dup.body.message, 'Ya existe un vehículo con esa placa en esta sede.');
    assert.deepEqual(dup.alertas, []);
    const nf = await pedir('no-existe');
    assert.equal(nf.status, 404);
    assert.deepEqual(nf.alertas, []);
  });

  it('otro error de la base de datos: 500 "Error de base de datos." y alerta ERROR_BD', async () => {
    const r = await pedir('bd');
    assert.equal(r.status, 500);
    assert.equal(r.body.message, 'Error de base de datos.');
    assert.equal(r.alertas.length, 1);
    assert.match(r.alertas[0], /^\[ALERTA\] ERROR_BD · Error P2003 de prueba · codigo="P2003" · ruta="GET \/api\/prueba\/bd"$/);
  });
});

describe('Errores del navegador enviados por el frontend', () => {
  const usuario = { id: 'u1', rol: 'Operador', sedeCodigo: 'mgr' } as JwtUser;

  it('quedan como alerta FRONTEND con la pantalla, la sede y el rol', () => {
    const svc = new MonitoreoService();
    assert.equal(svc.registrarErrorCliente(usuario, { mensaje: 'Cannot read properties of undefined', ruta: '/facturacion/nueva', detalle: 'TypeError: ...' }, 0), true);
    assert.equal(ultimaAlerta(), '[ALERTA] FRONTEND · Cannot read properties of undefined · ruta="/facturacion/nueva" · sede="mgr" · rol="Operador" · usuario="u1" · detalle="TypeError: ..."');
  });

  it(`como máximo ${MAX_ERRORES_POR_MINUTO} por usuario y minuto (un error en bucle no llena los logs)`, () => {
    const svc = new MonitoreoService();
    const antes = logs.alertas().length;
    const resultados = Array.from({ length: MAX_ERRORES_POR_MINUTO + 5 }, (_, i) => svc.registrarErrorCliente(usuario, { mensaje: `error ${i}` }, 1000 + i));
    assert.equal(resultados.filter(Boolean).length, MAX_ERRORES_POR_MINUTO);
    assert.equal(logs.alertas().length - antes, MAX_ERRORES_POR_MINUTO);
    assert.equal(svc.registrarErrorCliente({ ...usuario, id: 'u2' }, { mensaje: 'otro usuario' }, 1100), true);
    assert.equal(svc.registrarErrorCliente(usuario, { mensaje: 'un minuto después' }, 61_000), true);
  });
});
