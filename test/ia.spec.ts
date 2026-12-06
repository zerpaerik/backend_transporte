import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Global, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { capturarLogs } from './utils';
import { GeminiProveedor, ErrorIa, crearProveedorIa, textoDeSalida, MODELO_GEMINI_POR_DEFECTO, type ProveedorIa } from '../src/ia/gemini.proveedor';
import { DOCUMENTOS_IA, fechaValida, rucValido, contenedorValido, tamanioContenedor, horaValida, guiaValida, placaValida, galonesDe } from '../src/ia/documentos';
import { IaService, IaModule, mismoValor, MAX_LECTURAS_POR_HORA, MAX_BYTES_IA } from '../src/ia/ia.module';
import { PrismaService } from '../src/prisma/prisma.service';
import type { JwtUser } from '../src/common/decorators';

const logs = capturarLogs();
const ultimaAlerta = () => logs.alertas().slice(-1)[0];

// Respuesta de la API Interactions con el texto indicado en el paso model_output.
const interaccion = (texto: string, extra: Record<string, unknown> = {}) => ({
  id: 'v1_x', model: 'gemini-4-hydrogen', object: 'interaction', status: 'completed',
  steps: [{ type: 'model_output', content: [{ type: 'text', text: texto }] }], ...extra,
});
function fetchSimulado(respuestas: Array<{ status?: number; body?: unknown } | Error>) {
  const pedidos: { url: string; init: any }[] = [];
  const f = (async (url: string, init: any) => {
    pedidos.push({ url, init });
    const r = respuestas.shift()!;
    if (r instanceof Error) throw r;
    const texto = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, text: async () => texto } as Response;
  }) as unknown as typeof fetch;
  return { f, pedidos };
}
const PEDIDO = { instrucciones: 'Lee', esquema: { type: 'object' }, archivo: { mime: 'application/pdf', base64: 'JVBERi0=' } };

describe('Proveedor Gemini (API Interactions)', () => {
  it('arma el pedido: endpoint, llave en cabecera, archivo en base64 y respuesta con esquema JSON', async () => {
    const { f, pedidos } = fetchSimulado([{ body: interaccion('{"monto": 10}') }]);
    await new GeminiProveedor('LLAVE', 'gemini-4-hydrogen', f).leer(PEDIDO);
    const { url, init } = pedidos[0];
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['x-goog-api-key'], 'LLAVE');
    assert.equal(init.headers['Api-Revision'], '2026-05-20');
    const cuerpo = JSON.parse(init.body);
    assert.equal(cuerpo.model, 'gemini-4-hydrogen');
    assert.equal(cuerpo.store, false);
    assert.equal(cuerpo.system_instruction, 'Lee');
    assert.deepEqual(cuerpo.input[1], { type: 'document', mime_type: 'application/pdf', data: 'JVBERi0=' });
    assert.deepEqual(cuerpo.response_format, { type: 'text', mime_type: 'application/json', schema: { type: 'object' } });
    assert.equal(JSON.stringify(cuerpo).includes('LLAVE'), false, 'la llave no va en el cuerpo');
  });

  it('una imagen se envía como parte "image"', async () => {
    const { f, pedidos } = fetchSimulado([{ body: interaccion('{}') }]);
    await new GeminiProveedor('K', undefined, f).leer({ ...PEDIDO, archivo: { mime: 'image/jpeg', base64: '/9j/' } });
    assert.deepEqual(JSON.parse(pedidos[0].init.body).input[1], { type: 'image', mime_type: 'image/jpeg', data: '/9j/' });
    assert.equal(JSON.parse(pedidos[0].init.body).model, MODELO_GEMINI_POR_DEFECTO);
  });

  it('lee el JSON del último paso model_output', async () => {
    const { f } = fetchSimulado([{ body: interaccion('{"monto": 1133.5, "banco": "BCP"}') }]);
    const r = await new GeminiProveedor('K', 'm', f).leer(PEDIDO);
    assert.deepEqual(r.datos, { monto: 1133.5, banco: 'BCP' });
    assert.equal(r.modelo, 'gemini-4-hydrogen');
    assert.equal(textoDeSalida({ steps: [
      { type: 'model_output', content: [{ type: 'text', text: 'viejo' }] },
      { type: 'user_input', content: [] },
      { type: 'model_output', content: [{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }] },
    ] }), '{"a":1}');
  });

  for (const [caso, resp, motivo] of [
    ['cuota agotada (429)', { status: 429, body: { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } } }, 'cuota'],
    ['llave inválida (403)', { status: 403, body: { error: { message: 'API key not valid' } } }, 'credenciales'],
    ['documento no aceptado (400)', { status: 400, body: { error: { message: 'Unsupported file' } } }, 'rechazo'],
    ['servicio caído (503)', { status: 503, body: 'Service Unavailable' }, 'servicio'],
    ['sin conexión', new Error('ECONNREFUSED'), 'servicio'],
    ['estado no completado', { body: { status: 'failed', steps: [] } }, 'respuesta'],
    ['respuesta que no es JSON', { body: interaccion('no es json') }, 'respuesta'],
    ['JSON que no es un objeto', { body: interaccion('[1,2]') }, 'respuesta'],
  ] as const) {
    it(`error clasificado: ${caso} → ${motivo}`, async () => {
      const { f } = fetchSimulado([resp as any]);
      await assert.rejects(new GeminiProveedor('K', 'm', f).leer(PEDIDO), (e: any) => e instanceof ErrorIa && e.motivo === motivo);
    });
  }

  it('tiempo de espera agotado → error de servicio', async () => {
    const lento = ((_u: string, init: any) => new Promise((_ok, mal) => init.signal.addEventListener('abort', () => mal(Object.assign(new Error('abort'), { name: 'AbortError' }))))) as unknown as typeof fetch;
    await assert.rejects(new GeminiProveedor('K', 'm', lento, 20).leer(PEDIDO), (e: any) => e.motivo === 'servicio' && /a tiempo/.test(e.message));
  });

  it('se activa solo con IA_PROVEEDOR=gemini y una llave', () => {
    assert.equal(crearProveedorIa({}), null);
    assert.equal(crearProveedorIa({ IA_PROVEEDOR: 'gemini' }), null);
    assert.equal(crearProveedorIa({ IA_PROVEEDOR: 'otro', GEMINI_API_KEY: 'K' }), null);
    assert.equal(crearProveedorIa({ IA_PROVEEDOR: ' Gemini ', GEMINI_API_KEY: 'K' })?.modelo, MODELO_GEMINI_POR_DEFECTO);
    assert.equal(crearProveedorIa({ IA_PROVEEDOR: 'gemini', GEMINI_API_KEY: 'K', IA_MODELO: 'gemini-3.5-flash-lite' })?.modelo, 'gemini-3.5-flash-lite');
  });
});

describe('Limpieza de lo que propone la IA', () => {
  const HOY = '2026-12-05';
  const pago = (d: Record<string, unknown>) => DOCUMENTOS_IA.comprobante_pago.normalizar({ legible: true, ...d }, HOY);
  const venc = (d: Record<string, unknown>) => DOCUMENTOS_IA.vencimiento_documento.normalizar({ legible: true, ...d }, HOY);

  it('constancia de pago: campos válidos pasan y se quitan los vacíos', () => {
    assert.deepEqual(
      pago({ monto: 1133, moneda: 'S/', fecha: '2026-12-04', banco: ' BCP ', numeroOperacion: '00123456', ordenante: 'CLIENTE\nS.A.C.' }),
      { monto: 1133, moneda: 'PEN', fecha: '2026-12-04', banco: 'BCP', numeroOperacion: '00123456', ordenante: 'CLIENTE S.A.C.' },
    );
    assert.deepEqual(pago({ monto: null, moneda: null, fecha: null, banco: null, numeroOperacion: null, ordenante: null }), {});
  });

  it('monto: acepta "1,133.50", descarta cero, negativos y texto', () => {
    assert.equal(pago({ monto: '1,133.50' }).monto, 1133.5);
    for (const m of [0, -10, 'abc', null]) assert.equal('monto' in pago({ monto: m }), false, String(m));
  });

  it('moneda: reconoce soles y dólares escritos de varias formas; otra moneda se descarta', () => {
    for (const s of ['PEN', 'S/', 'S/.', 'soles', 'Nuevos Soles']) assert.equal(pago({ moneda: s }).moneda, 'PEN', s);
    for (const s of ['USD', 'US$', '$', 'dólares', 'DOLARES AMERICANOS']) assert.equal(pago({ moneda: s }).moneda, 'USD', s);
    assert.equal('moneda' in pago({ moneda: 'EUR' }), false);
  });

  it('fecha de pago: ni futura (más allá de mañana) ni de hace más de dos años, y debe existir', () => {
    assert.equal(pago({ fecha: '2026-12-06' }).fecha, '2026-12-06'); // mañana: tolerado por la zona horaria
    for (const f of ['2026-12-07', '2024-12-01', '2026-02-30', '04/12/2026', '2026-1-4']) assert.equal('fecha' in pago({ fecha: f }), false, f);
  });

  it('un documento que la IA marca como ilegible no propone nada', () => {
    assert.deepEqual(DOCUMENTOS_IA.comprobante_pago.normalizar({ legible: false, monto: 50 }, HOY), {});
    assert.deepEqual(DOCUMENTOS_IA.vencimiento_documento.normalizar({ legible: false, fechaVencimiento: '2027-01-01' }, HOY), {});
  });

  it('documento con vencimiento: fecha válida en formato ISO; otros formatos se descartan', () => {
    assert.deepEqual(venc({ tipoDocumento: 'SOAT', numero: ' 123-456 ', fechaVencimiento: '2027-03-15' }), { tipoDocumento: 'SOAT', numero: '123-456', fechaVencimiento: '2027-03-15' });
    assert.equal('fechaVencimiento' in venc({ fechaVencimiento: '15/03/2027' }), false);
    assert.equal(fechaValida('2027-03-15', '2000-01-01', '2100-12-31'), '2027-03-15');
    assert.equal(fechaValida('1999-12-31', '2000-01-01', '2100-12-31'), '');
  });

  it('el esquema exige todos los campos y no admite otros', () => {
    for (const def of Object.values(DOCUMENTOS_IA)) {
      const e = def.esquema as any;
      assert.deepEqual([...e.required].sort(), Object.keys(e.properties).sort());
      assert.equal(e.additionalProperties, false);
    }
  });
});

describe('Validaciones exactas de lo que lee la IA', () => {
  it('RUC: 11 dígitos, prefijo de contribuyente y dígito verificador', () => {
    assert.equal(rucValido('20100047218'), '20100047218');
    assert.equal(rucValido(' 20.100.047.218 '), '20100047218');
    assert.equal(rucValido(20100047218), '20100047218');
    for (const r of ['20100047219', '30100047218', '2010004721', 'RUC20100047218', null]) assert.equal(rucValido(r), '', String(r));
  });

  it('contenedor: formato ISO 6346 y dígito de control', () => {
    assert.equal(contenedorValido('CSQU3054383'), 'CSQU3054383');
    assert.equal(contenedorValido('csqu 305438-3'), 'CSQU3054383');
    for (const c of ['CSQU3054384', 'CSQA3054383', 'CSU3054383', 'CSQU305438', null]) assert.equal(contenedorValido(c), '', String(c));
  });

  it("tamaño: 20', 40' o 40' HC; el código ISO manda sobre el texto", () => {
    assert.equal(tamanioContenedor('40HC', null), "40' HC");
    assert.equal(tamanioContenedor('40 high cube', null), "40' HC");
    assert.equal(tamanioContenedor("40'", null), "40'");
    assert.equal(tamanioContenedor('20 pies', null), "20'");
    assert.equal(tamanioContenedor(null, '45G1'), "40' HC");
    assert.equal(tamanioContenedor('40', '22G1'), "20'");
    assert.equal(tamanioContenedor(null, '42R1'), "40'");
    assert.equal(tamanioContenedor('45', 'L5G1'), '');
  });

  it('hora: siempre HH:MM en 24 horas', () => {
    const casos: Array<[unknown, string]> = [['8:00', '08:00'], ['14:30:00', '14:30'], ['2:30 PM', '14:30'], ['12:15 a.m.', '00:15'], ['12:00 PM', '12:00'], ['25:00', ''], ['8', ''], ['13:00 PM', ''], [null, '']];
    for (const [v, esperado] of casos) assert.equal(horaValida(v), esperado, String(v));
  });

  it('guía: SERIE-NÚMERO sin ceros a la izquierda', () => {
    assert.deepEqual(guiaValida('T001-00026916'), { serie: 'T001', numero: '26916' });
    assert.deepEqual(guiaValida('v001 1028'), { serie: 'V001', numero: '1028' });
    for (const g of ['T001-0', 'T01-123', 'T001-123456789', null]) assert.equal(guiaValida(g), null, String(g));
  });

  it('placa: 6 caracteres con letras y números, como ABC-123', () => {
    assert.equal(placaValida('abc 123'), 'ABC-123');
    assert.equal(placaValida('A1B-234'), 'A1B-234');
    for (const p of ['ABCDEF', '123456', 'AB-12', null]) assert.equal(placaValida(p), '', String(p));
  });

  it('galones: los litros se convierten en el código; m³ y cantidades absurdas se descartan', () => {
    assert.equal(galonesDe(20, 'galones'), 20);
    assert.equal(galonesDe(75.7, 'litros'), 20);
    assert.equal(galonesDe('37.85', 'Lts'), 10);
    assert.equal(galonesDe(10, 'm3'), 0);
    assert.equal(galonesDe(2000, 'galones'), 0);
    assert.equal(galonesDe(20, null), 0);
  });
});

describe('Lecturas de la fase 5: detracción, cita o guía y voucher de combustible', () => {
  const HOY = '2026-12-05';
  const leer = (tipo: keyof typeof DOCUMENTOS_IA, d: Record<string, unknown>) => DOCUMENTOS_IA[tipo].normalizar({ legible: true, ...d }, HOY);

  it('constancia de detracción: número, fecha, monto y, para cotejar, RUC, comprobante y código', () => {
    assert.deepEqual(
      leer('constancia_detraccion', {
        numeroConstancia: ' 0123 456 789 ', fecha: '2026-12-04', monto: 47, rucProveedor: '20100047218', rucAdquiriente: '20100047219',
        serieComprobante: 'f001', numeroComprobante: '00000123', codigoBienServicio: '27',
      }),
      { numeroConstancia: '0123456789', fecha: '2026-12-04', monto: 47, rucProveedor: '20100047218', comprobante: 'F001-123', codigoBienServicio: '027' },
    );
    assert.equal('numeroConstancia' in leer('constancia_detraccion', { numeroConstancia: 'ABC' }), false);
    assert.equal('fecha' in leer('constancia_detraccion', { fecha: '2026-12-08' }), false, 'un depósito no es futuro');
  });

  it('cita: contenedor, tamaño y hora; nunca un número de guía', () => {
    assert.deepEqual(
      leer('cita_guia', { tipoDocumento: 'cita', contenedor: 'CSQU 305438 3', tamanio: '40HC', codigoIso: null, horaCita: '2:30 PM', numeroGuia: 'T001-1' }),
      { tipoDocumento: 'cita', contenedor: 'CSQU3054383', tamanio: "40' HC", horaCita: '14:30' },
    );
  });

  it('guía: la serie dice si es del remitente (T) o del transportista (V); la hora no se toma', () => {
    assert.deepEqual(
      leer('cita_guia', { tipoDocumento: 'guia_transportista', contenedor: 'CSQU3054384', tamanio: '20', horaCita: '08:00', numeroGuia: 'T001-000123' }),
      { tipoDocumento: 'guia_transportista', tamanio: "20'", guiaRemitente: 'T001-123' },
    );
    assert.equal(leer('cita_guia', { tipoDocumento: 'guia_transportista', numeroGuia: 'EG07-45' }).guiaTransportista, 'EG07-45');
    assert.equal(leer('cita_guia', { tipoDocumento: null, numeroGuia: 'V001-9' }).guiaTransportista, 'V001-9');
    assert.deepEqual(leer('cita_guia', { tipoDocumento: null, numeroGuia: 'EG07-45' }), {}, 'sin serie T/V ni tipo, no se sabe a qué campo va');
  });

  it('voucher de combustible: litros a galones, solo soles y valores de las listas del formulario', () => {
    assert.deepEqual(
      leer('voucher_combustible', {
        fecha: '2026-12-04', placa: 'abc123', cantidad: 75.7, unidad: 'litros', monto: 350.5, moneda: 'S/', tipoCombustible: 'diesel',
        kilometraje: 125430, tipoPago: 'credito', grifo: ' Repsol  Av. Argentina ', numeroVoucher: 'B001-123',
      }),
      { fecha: '2026-12-04', placa: 'ABC-123', galones: 20, monto: 350.5, tipoCombustible: 'Diésel', kilometraje: 125430, tipoPago: 'Crédito', grifo: 'Repsol Av. Argentina', numeroVoucher: 'B001-123' },
    );
    assert.equal('monto' in leer('voucher_combustible', { monto: 100, moneda: 'USD' }), false, 'el registro es en soles');
    assert.equal('galones' in leer('voucher_combustible', { tipoCombustible: 'GNV', cantidad: 12, unidad: 'galones' }), false, 'el GNV se vende en m³');
    assert.equal('tipoPago' in leer('voucher_combustible', { tipoPago: 'Tarjeta' }), false);
  });

  it('cada lectura nueva respeta los roles de su pantalla', () => {
    assert.deepEqual(DOCUMENTOS_IA.constancia_detraccion.roles, ['Administrador', 'Operador', 'Contable']);
    assert.deepEqual(DOCUMENTOS_IA.cita_guia.roles, ['Administrador', 'Operador']);
    assert.deepEqual(DOCUMENTOS_IA.voucher_combustible.roles, ['Administrador', 'Operador', 'Mecánico']);
  });
});

describe('Servicio de IA: permisos, límites y medición', () => {
  const usuario = (rol: string, id = 'u1') => ({ id, rol, sedeId: 's1', sedeCodigo: 'mgr' }) as JwtUser;
  const DOC = { tipo: 'comprobante_pago' as const, mime: 'image/png', base64: 'iVBORw0KGgo=', entidadId: 'f1' };
  function servicio(proveedor: ProveedorIa | null, filas: any[] = []) {
    const creados: any[] = [], actualizados: any[] = [];
    const prisma = {
      iaSugerencia: {
        create: async ({ data }: any) => { creados.push(data); const fila = { id: `ia${creados.length}`, estado: 'propuesta', camposAplicados: 0, camposCorregidos: null, ...data }; filas.push(fila); return fila; },
        findFirst: async ({ where }: any) => filas.find((f) => f.id === where.id && f.sedeId === where.sedeId) ?? null,
        update: async ({ where, data }: any) => { actualizados.push(data); Object.assign(filas.find((f) => f.id === where.id), data); },
        findMany: async () => filas,
      },
    };
    return { svc: new IaService(prisma as unknown as PrismaService, proveedor), creados, actualizados };
  }
  const proveedorFijo = (datos: Record<string, unknown> | Error): ProveedorIa & { llamadas: number } => ({
    nombre: 'gemini', modelo: 'gemini-4-hydrogen', llamadas: 0,
    async leer() { this.llamadas++; if (datos instanceof Error) throw datos; return { datos, modelo: 'gemini-4-hydrogen' }; },
  });

  it('apagada: lo dice y no llama a nadie', async () => {
    const { svc, creados } = servicio(null);
    assert.deepEqual(svc.estado(), { habilitada: false, proveedor: '', modelo: '' });
    const r = await svc.leer(usuario('Operador'), DOC);
    assert.deepEqual(r.campos, {});
    assert.match(r.aviso, /no está configurada/);
    assert.equal(creados.length, 0);
  });

  it('propone los campos limpios y guarda la propuesta (sin el documento)', async () => {
    const p = proveedorFijo({ legible: true, monto: 500, moneda: 'S/', fecha: null, banco: 'BBVA', numeroOperacion: '987', ordenante: null });
    const { svc, creados } = servicio(p);
    const r = await svc.leer(usuario('Contable'), DOC);
    assert.deepEqual(r, { id: 'ia1', campos: { monto: 500, moneda: 'PEN', banco: 'BBVA', numeroOperacion: '987' }, aviso: '' });
    assert.equal(creados[0].tipo, 'comprobante_pago');
    assert.equal(creados[0].entidadId, 'f1');
    assert.equal(creados[0].usuarioId, 'u1');
    assert.equal(JSON.stringify(creados[0]).includes(DOC.base64), false, 'el documento no se guarda');
  });

  it('cada lectura queda limitada a los roles de su pantalla', async () => {
    const { svc } = servicio(proveedorFijo({ legible: true }));
    await assert.rejects(svc.leer(usuario('Mecánico'), DOC), (e: any) => e.getStatus() === 403);
    await assert.rejects(svc.leer(usuario('Contable'), { ...DOC, tipo: 'vencimiento_documento' }), (e: any) => e.getStatus() === 403);
    await svc.leer(usuario('Mecánico'), { ...DOC, tipo: 'vencimiento_documento' });
  });

  it('archivo de más de 10 MB: se rechaza antes de llamar a la IA', async () => {
    const p = proveedorFijo({});
    const { svc } = servicio(p);
    const base64 = 'A'.repeat(Math.ceil((MAX_BYTES_IA + 10) * 4 / 3));
    await assert.rejects(svc.leer(usuario('Operador'), { ...DOC, base64 }), (e: any) => e.getStatus() === 400);
    assert.equal(p.llamadas, 0);
  });

  it(`como máximo ${MAX_LECTURAS_POR_HORA} lecturas por usuario y hora`, async () => {
    const { svc } = servicio(proveedorFijo({ legible: true, monto: 1 }));
    for (let i = 0; i < MAX_LECTURAS_POR_HORA; i++) await svc.leer(usuario('Operador'), DOC, 1000 + i);
    await assert.rejects(svc.leer(usuario('Operador'), DOC, 2000), (e: any) => e.getStatus() === 429);
    await svc.leer(usuario('Operador', 'u2'), DOC, 2000); // otro usuario sí puede
    await svc.leer(usuario('Operador'), DOC, 1000 + 3_600_000); // una hora después, de nuevo
  });

  it('si la IA falla, responde con un aviso para seguir a mano y deja la alerta en el log', async () => {
    const { svc, creados } = servicio(proveedorFijo(new ErrorIa('Se agotó la cuota de Gemini por ahora.', 'cuota', 429)));
    const r = await svc.leer(usuario('Operador'), DOC);
    assert.deepEqual(r.campos, {});
    assert.match(r.aviso, /límite de uso/);
    assert.equal(creados.length, 0);
    assert.equal(ultimaAlerta(), '[ALERTA] IA_ERROR · Se agotó la cuota de Gemini por ahora. · motivo="cuota" · status=429 · tipo="comprobante_pago" · sede="mgr"');
  });

  it('documento sin datos legibles: lo avisa', async () => {
    const { svc } = servicio(proveedorFijo({ legible: false }));
    assert.match((await svc.leer(usuario('Operador'), DOC)).aviso, /no encontró datos legibles/);
  });

  it('cuenta los campos corregidos al guardar; descartar no cuenta como corrección', async () => {
    const filas: any[] = [];
    const { svc, actualizados } = servicio(proveedorFijo({ legible: true, monto: 1133 }), filas);
    const { id } = await svc.leer(usuario('Operador'), DOC);
    const r = await svc.registrarResultado(usuario('Operador'), id, {
      estado: 'aceptada',
      aplicados: { fecha: '2026-12-04', monto: 1133, nota: 'BCP op. 123' },
      final: { fecha: '2026-12-04', monto: '1133.00', nota: 'BCP op. 124' },
    });
    assert.deepEqual(r, { ok: true, camposAplicados: 3, camposCorregidos: 1 });
    // Registrar dos veces no cambia nada.
    await svc.registrarResultado(usuario('Operador'), id, { estado: 'aceptada', aplicados: { a: 1 }, final: { a: 2 } });
    assert.equal(actualizados.length, 1);
    const otro = await svc.leer(usuario('Operador'), DOC);
    assert.equal((await svc.registrarResultado(usuario('Operador'), otro.id, { estado: 'descartada', aplicados: { monto: 1 } })).camposCorregidos, null);
  });

  it('una lectura de otra empresa no se encuentra', async () => {
    const { svc } = servicio(proveedorFijo({ legible: true, monto: 1 }));
    const { id } = await svc.leer(usuario('Operador'), DOC);
    await assert.rejects(svc.registrarResultado({ ...usuario('Operador'), sedeId: 's2' }, id, { estado: 'aceptada' }), (e: any) => e.getStatus() === 404);
  });

  it('métricas: porcentaje de campos corregidos frente a la meta de menos del 10 %', async () => {
    const filas = [
      { tipo: 'comprobante_pago', estado: 'aceptada', camposAplicados: 20, camposCorregidos: 1 },
      { tipo: 'comprobante_pago', estado: 'descartada', camposAplicados: 0, camposCorregidos: null },
      { tipo: 'vencimiento_documento', estado: 'aceptada', camposAplicados: 10, camposCorregidos: 2 },
      { tipo: 'vencimiento_documento', estado: 'propuesta', camposAplicados: 0, camposCorregidos: null },
    ];
    const { svc } = servicio(null, filas);
    const m = await svc.metricas('s1');
    const [pago, venc] = m.porTipo;
    assert.deepEqual(pago, { tipo: 'comprobante_pago', lecturas: 2, aceptadas: 1, descartadas: 1, sinResolver: 0, camposAplicados: 20, camposCorregidos: 1, porcentajeCorregido: 5, cumpleMeta: true });
    assert.equal(venc.porcentajeCorregido, 20);
    assert.equal(venc.cumpleMeta, false);
  });

  it('comparación de valores al medir correcciones', () => {
    assert.equal(mismoValor(1133, '1133.00'), true);
    assert.equal(mismoValor(' BCP  op. 1 ', 'bcp op. 1'), true);
    assert.equal(mismoValor('2026-12-04', '2026-12-05'), false);
    assert.equal(mismoValor(10, 10.01), false);
    assert.equal(mismoValor('x', undefined), false);
  });
});

describe('Módulo de IA en Nest (inyección real del proveedor según el entorno)', () => {
  const guardado = { ...process.env };
  afterEach(() => { for (const k of ['IA_PROVEEDOR', 'GEMINI_API_KEY', 'IA_MODELO']) { if (guardado[k] === undefined) delete process.env[k]; else process.env[k] = guardado[k]; } });

  @Global() @Module({ providers: [{ provide: PrismaService, useValue: {} }], exports: [PrismaService] })
  class PrismaFalso {}
  @Module({ imports: [PrismaFalso, IaModule] })
  class Prueba {}
  const estado = async () => {
    const ctx = await NestFactory.createApplicationContext(Prueba, { logger: logs.logger });
    try { return ctx.get(IaService).estado(); } finally { await ctx.close(); }
  };

  it('sin configuración: el módulo arranca con la IA apagada', async () => {
    delete process.env.IA_PROVEEDOR; delete process.env.GEMINI_API_KEY;
    assert.deepEqual(await estado(), { habilitada: false, proveedor: '', modelo: '' });
  });

  it('con IA_PROVEEDOR=gemini y llave: queda habilitada con el modelo por defecto', async () => {
    process.env.IA_PROVEEDOR = 'gemini'; process.env.GEMINI_API_KEY = 'llave-de-prueba'; delete process.env.IA_MODELO;
    assert.deepEqual(await estado(), { habilitada: true, proveedor: 'gemini', modelo: MODELO_GEMINI_POR_DEFECTO });
  });
});
