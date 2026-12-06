import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capturarLogs } from './utils';
import { ErrorIa } from '../src/ia/gemini.proveedor';
import { CONSULTAS, ESQUEMA_PREGUNTA, normalizarPregunta, rangoDePeriodo } from '../src/ia/preguntas';
import { IaService, MAX_LECTURAS_POR_HORA } from '../src/ia/ia.module';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { JwtUser } from '../src/common/decorators';

const logs = capturarLogs();
const HOY = '2026-12-06'; // domingo

describe('Preguntas del dashboard: periodos con la fecha de Perú', () => {
  const r = (periodo: string, consulta: any = 'facturado', mes: unknown = null, anio: unknown = null, hoy = HOY) => rangoDePeriodo(periodo, mes, anio, hoy, consulta);

  it('días, semana (lunes a domingo), mes y año', () => {
    assert.deepEqual(r('hoy'), { desde: HOY, hasta: HOY, etiqueta: 'hoy' });
    assert.deepEqual(r('esta_semana'), { desde: '2026-11-30', hasta: '2026-12-06', etiqueta: 'esta semana' });
    assert.deepEqual(r('este_mes'), { desde: '2026-12-01', hasta: '2026-12-31', etiqueta: 'diciembre de 2026' });
    assert.deepEqual(r('mes_pasado'), { desde: '2026-11-01', hasta: '2026-11-30', etiqueta: 'noviembre de 2026' });
    assert.deepEqual(r('mes_pasado', 'facturado', null, null, '2027-01-15'), { desde: '2026-12-01', hasta: '2026-12-31', etiqueta: 'diciembre de 2026' });
    assert.deepEqual(r('este_anio'), { desde: '2026-01-01', hasta: '2026-12-31', etiqueta: 'el año 2026' });
    assert.deepEqual(r('anio_pasado'), { desde: '2025-01-01', hasta: '2025-12-31', etiqueta: 'el año 2025' });
    assert.deepEqual(r('ultimos_30_dias'), { desde: '2026-11-07', hasta: HOY, etiqueta: 'los últimos 30 días' });
    assert.deepEqual(r('proximos_30_dias'), { desde: HOY, hasta: '2027-01-05', etiqueta: 'los próximos 30 días' });
    assert.equal(r('todo'), null);
  });

  it('un mes con nombre: sin año, uno que aún no llega es el del año pasado', () => {
    assert.deepEqual(r('mes', 'facturado', 2, null), { desde: '2026-02-01', hasta: '2026-02-28', etiqueta: 'febrero de 2026' });
    assert.deepEqual(r('mes', 'facturado', 11, null, '2027-02-10'), { desde: '2026-11-01', hasta: '2026-11-30', etiqueta: 'noviembre de 2026' });
    assert.deepEqual(r('mes', 'facturado', 2, 2024), { desde: '2024-02-01', hasta: '2024-02-29', etiqueta: 'febrero de 2024' });
    assert.deepEqual(r('mes', 'facturado', 13, null), r('este_mes'), 'un mes inválido es el mes en curso');
  });

  it('sin periodo: la deuda completa, los documentos de los próximos 30 días y lo demás del mes en curso', () => {
    assert.equal(r('no_indicado', 'por_cobrar'), null);
    assert.deepEqual(r('no_indicado', 'documentos_por_vencer'), r('proximos_30_dias'));
    for (const c of ['facturado', 'viajes', 'combustible']) assert.deepEqual(r('no_indicado', c), r('este_mes'), c);
    assert.deepEqual(r('cualquier cosa', 'viajes'), r('este_mes'));
  });
});

describe('Preguntas del dashboard: interpretación', () => {
  it('el esquema es un catálogo cerrado y no pide montos ni resultados', () => {
    assert.deepEqual(ESQUEMA_PREGUNTA.properties.consulta.enum, [...CONSULTAS, 'otra']);
    assert.deepEqual(Object.keys(ESQUEMA_PREGUNTA.properties), ['consulta', 'cliente', 'placa', 'periodo', 'mes', 'anio']);
  });

  it('deja solo consultas del catálogo y textos cortos', () => {
    assert.deepEqual(normalizarPregunta({ consulta: 'por_cobrar', cliente: '  Agrícola   del Sur ', placa: 'abc-123', periodo: 'este_mes' }, HOY), {
      consulta: 'por_cobrar', cliente: 'Agrícola del Sur', placa: 'ABC-123', periodo: { desde: '2026-12-01', hasta: '2026-12-31', etiqueta: 'diciembre de 2026' },
    });
    assert.equal(normalizarPregunta({ consulta: 'borrar_todo' }, HOY).consulta, 'otra');
    assert.equal(normalizarPregunta({ consulta: 'viajes', cliente: 7 }, HOY).cliente, '');
  });
});

describe('Preguntas del dashboard: servicio', () => {
  const usuario = (rol = 'Administrador', id = 'u1') => ({ id, rol, sedeId: 's1', sedeCodigo: 'mgr' }) as JwtUser;
  function servicio(datos: Record<string, unknown> | Error | null) {
    const creados: any[] = [];
    const pedidos: any[] = [];
    const proveedor = datos === null ? null : {
      nombre: 'gemini', modelo: 'gemini-4-hydrogen',
      async leer(p: any) { pedidos.push(p); if (datos instanceof Error) throw datos; return { datos, modelo: 'gemini-4-hydrogen' }; },
    };
    const prisma = { iaSugerencia: { create: async ({ data }: any) => { creados.push(data); return { id: `ia${creados.length}`, ...data }; } } };
    return { svc: new IaService(prisma as unknown as PrismaService, proveedor), creados, pedidos };
  }

  it('a la IA va solo la pregunta; se guarda la pregunta con su interpretación', async () => {
    const { svc, creados, pedidos } = servicio({ consulta: 'por_cobrar', cliente: 'Agrícola del Sur', placa: '', periodo: 'no_indicado', mes: null, anio: null });
    const r = await svc.interpretarPregunta(usuario('Contable'), { pregunta: ' ¿Cuánto nos  debe Agrícola del Sur? ' });
    assert.equal(r.id, 'ia1');
    assert.deepEqual(r.interpretacion, { consulta: 'por_cobrar', cliente: 'Agrícola del Sur', placa: '', periodo: null });
    assert.equal(pedidos[0].texto, 'Pregunta: ¿Cuánto nos debe Agrícola del Sur?');
    assert.equal(pedidos[0].archivo, undefined);
    assert.equal(creados[0].tipo, 'pregunta_dashboard');
    assert.equal(creados[0].propuesta.pregunta, '¿Cuánto nos debe Agrícola del Sur?');
    assert.equal(creados[0].estado, undefined, 'queda como propuesta hasta el "¿Te sirvió?"');
  });

  it('fuera del catálogo dice qué se puede preguntar y queda registrada como descartada', async () => {
    const { svc, creados } = servicio({ consulta: 'otra', cliente: '', placa: '', periodo: 'no_indicado', mes: null, anio: null });
    const r = await svc.interpretarPregunta(usuario(), { pregunta: 'Borra las facturas de ayer' });
    assert.deepEqual(r.interpretacion, null);
    assert.equal(r.id, '');
    assert.match(r.aviso, /cuánto nos deben/);
    assert.equal(creados[0].estado, 'descartada');
  });

  it('apagada, con error o vacía', async () => {
    assert.match((await servicio(null).svc.interpretarPregunta(usuario(), { pregunta: 'x' })).aviso, /no están configuradas/);
    const { svc, creados } = servicio(new ErrorIa('Gemini no respondió a tiempo.', 'servicio'));
    assert.match((await svc.interpretarPregunta(usuario(), { pregunta: '¿Cuántos viajes?' })).aviso, /no está disponible/);
    assert.equal(creados.length, 0);
    assert.match(logs.alertas().slice(-1)[0], /IA_ERROR · Gemini no respondió a tiempo\. · motivo="servicio" · tipo="pregunta_dashboard"/);
    await assert.rejects(svc.interpretarPregunta(usuario(), { pregunta: '   ' }), (e: any) => e.getStatus() === 400);
  });

  it('cuenta para el límite de usos por hora', async () => {
    const { svc } = servicio({ consulta: 'viajes', cliente: '', placa: '', periodo: 'hoy', mes: null, anio: null });
    for (let i = 0; i < MAX_LECTURAS_POR_HORA; i++) await svc.interpretarPregunta(usuario(), { pregunta: '¿Viajes de hoy?' }, 1000 + i);
    await assert.rejects(svc.interpretarPregunta(usuario(), { pregunta: '¿Viajes de hoy?' }, 2000), (e: any) => e.getStatus() === 429);
  });
});
