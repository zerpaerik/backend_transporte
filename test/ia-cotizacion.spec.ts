import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capturarLogs } from './utils';
import { ErrorIa, type ProveedorIa } from '../src/ia/gemini.proveedor';
import { correosDelMensaje, esquemaCotizacion, normalizarCotizacion, ocultarDatos, rucsDelMensaje, MAX_SERVICIOS } from '../src/ia/cotizacion';
import { IaService } from '../src/ia/ia.module';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { JwtUser } from '../src/common/decorators';

const logs = capturarLogs();

describe('Cotización desde el mensaje: lo que se oculta antes de enviarlo a la IA', () => {
  it('oculta correos, enlaces, celulares, fijos, RUC, DNI y números largos', () => {
    const texto = [
      'Escribir a ventas.lima@cliente.com.pe o ver https://cliente.pe/pedido?id=5 y www.cliente.pe',
      'Cel +51 987 654 321, 987654321 o 987-654-321. Fijo (01) 234-5678, 01 234 5678 o 234-5678.',
      'RUC 20616110340, DNI 45678912, cuenta 0011-0123-0200123456 y booking 98765432.',
    ].join('\n');
    const oculto = ocultarDatos(texto);
    assert.equal(oculto, [
      'Escribir a [correo] o ver [enlace] y [enlace]',
      'Cel [teléfono], [teléfono] o [teléfono]. Fijo [teléfono], [teléfono] o [teléfono].',
      'RUC [número], DNI [número], cuenta [número] y booking [número].',
    ].join('\n'));
    assert.doesNotMatch(oculto, /\d{7,}/);
  });

  it('conserva lo que describe el servicio: cantidades, tamaños, pesos, fechas y contenedores', () => {
    const texto = "Necesitamos 3 contenedores de 40' HC y 2 de 20' (28,000 kg / 25.500 kg c/u) para el 15/12/2026 o 2026-12-15, a las 08:30. Contenedor MSKU1234565.";
    assert.equal(ocultarDatos(texto), texto);
  });

  it('reconoce RUC válidos y correos del mensaje (para buscar al cliente sin IA)', () => {
    const texto = 'RUC 20616110340 (o el errado 20616110341). Contacto: Ventas@Cliente.com.pe, ventas@cliente.com.pe';
    assert.deepEqual(rucsDelMensaje(texto), ['20616110340']);
    assert.deepEqual(correosDelMensaje(texto), ['ventas@cliente.com.pe']);
  });
});

describe('Cotización desde el mensaje: limpieza de la propuesta', () => {
  const OPS = ['IMPO', 'EXPO', 'CARGA SUELTA'];

  it('el esquema no tiene precios ni montos y limita las operaciones a las de la empresa', () => {
    const e: any = esquemaCotizacion(OPS);
    const campos = Object.keys(e.properties.servicios.items.properties);
    assert.deepEqual(campos, ['operacion', 'tamanio', 'tipoCarga', 'cantidad', 'origen', 'destino', 'devolucion']);
    assert.ok(!JSON.stringify(e).match(/precio|monto|tarifa"|total/i));
    assert.deepEqual(e.properties.servicios.items.properties.operacion.enum, [...OPS, '']);
    assert.equal(e.properties.servicios.maxItems, MAX_SERVICIOS);
  });

  it('deja solo valores del sistema y descarta campos que no pidió (como un precio)', () => {
    const r = normalizarCotizacion({
      servicios: [
        { operacion: 'impo', tamanio: '40 HQ', tipoCarga: 'reefer', cantidad: 3.4, origen: ' Callao ', destino: 'Lurín', devolucion: 'DPW', precio: 1500 },
        { operacion: 'CABOTAJE', tamanio: '45', tipoCarga: 'peligrosa', cantidad: 0, origen: 'Paita', destino: '', devolucion: '' },
        { operacion: 'Carga suelta', tamanio: "20'", tipoCarga: 'GENERAL', cantidad: 999, origen: 'Ate', destino: 'Arequipa', devolucion: '' },
        { operacion: '', tamanio: '', tipoCarga: 'GENERAL', cantidad: 1, origen: '', destino: '', devolucion: '' },
        'no es un servicio',
      ],
      faltantes: ['¿Fecha de retiro?', '', 7, 'x'.repeat(300)],
      total: 9999,
    }, OPS);
    assert.deepEqual(r.servicios, [
      { operacion: 'IMPO', tamanio: "40' HC", tipoCarga: 'REEFER', cantidad: 3, origen: 'Callao', destino: 'Lurín', devolucion: 'DPW' },
      { operacion: '', tamanio: '', tipoCarga: 'GENERAL', cantidad: 1, origen: 'Paita', destino: '', devolucion: '' },
      { operacion: 'CARGA SUELTA', tamanio: '', tipoCarga: 'GENERAL', cantidad: 50, origen: 'Ate', destino: 'Arequipa', devolucion: '' },
    ]);
    assert.equal(r.faltantes.length, 2);
    assert.equal(r.faltantes[1].length, 160);
  });

  it('una respuesta sin forma no rompe nada', () => {
    assert.deepEqual(normalizarCotizacion({ servicios: 'muchos', faltantes: null }, OPS), { servicios: [], faltantes: [] });
  });
});

describe('Cotización desde el mensaje: servicio', () => {
  const usuario = (rol: string) => ({ id: 'u1', rol, sedeId: 's1', sedeCodigo: 'mgr' }) as JwtUser;
  const MENSAJE = 'Buenos días, somos RUC 20616110340. Cotizar 2 contenedores 40 HC de importación del Callao a Lurín, devolución en DPW. Cel 987654321.';
  const SERVICIO = { operacion: 'IMPO', tamanio: "40' HC", tipoCarga: 'GENERAL', cantidad: 2, origen: 'Callao', destino: 'Lurín', devolucion: 'DPW' };

  function servicio(proveedor: ProveedorIa | null, opciones: { tipos?: string[]; clientes?: any[] } = {}) {
    const creados: any[] = [];
    const consultas: any[] = [];
    const prisma = {
      iaSugerencia: { create: async ({ data }: any) => { creados.push(data); return { id: `ia${creados.length}`, ...data }; } },
      tipoOperacion: { findMany: async (q: any) => { consultas.push(q); return (opciones.tipos ?? []).map((nombre) => ({ nombre })); } },
      cliente: {
        findMany: async ({ where }: any) => (opciones.clientes ?? []).filter((c) => c.sedeId === where.sedeId && c.activo),
      },
    };
    return { svc: new IaService(prisma as unknown as PrismaService, proveedor), creados, consultas };
  }
  const proveedorFijo = (datos: Record<string, unknown> | Error) => ({
    nombre: 'gemini', modelo: 'gemini-4-hydrogen', llamadas: 0, ultimo: null as any,
    async leer(pedido: any) { this.llamadas++; this.ultimo = pedido; if (datos instanceof Error) throw datos; return { datos, modelo: 'gemini-4-hydrogen' }; },
  });
  const CLIENTES = [
    { sedeId: 's1', activo: true, nombre: 'Agrícola del Sur SAC', ruc: '20616110340', email: '', direccion: 'Av. Industrial 123' },
    { sedeId: 's1', activo: true, nombre: 'Importadora Norte', ruc: '', email: 'compras@norte.pe', direccion: '' },
    { sedeId: 's2', activo: true, nombre: 'Otra empresa', ruc: '20616110340', email: '', direccion: '' },
  ];

  it('solo para quienes cotizan', async () => {
    const { svc } = servicio(proveedorFijo({}));
    for (const rol of ['Contable', 'Mecánico']) await assert.rejects(svc.redactarCotizacion(usuario(rol), { mensaje: MENSAJE }), (e: any) => e.getStatus() === 403, rol);
    await assert.rejects(svc.redactarCotizacion(usuario('Operador'), { mensaje: '   ' }), (e: any) => e.getStatus() === 400);
  });

  it('envía el mensaje sin datos personales y con las operaciones de la empresa; guarda la propuesta, no el mensaje', async () => {
    const p = proveedorFijo({ servicios: [SERVICIO], faltantes: ['¿Para qué fecha?'] });
    const { svc, creados } = servicio(p, { tipos: ['EXPO', 'IMPO'], clientes: CLIENTES });
    const r = await svc.redactarCotizacion(usuario('Operador'), { mensaje: MENSAJE, cotizacionId: 'c9' });
    assert.deepEqual(r, {
      id: 'ia1', aviso: '',
      propuesta: { servicios: [SERVICIO], faltantes: ['¿Para qué fecha?'] },
      cliente: { nombre: 'Agrícola del Sur SAC', ruc: '20616110340', direccion: 'Av. Industrial 123' },
    });
    assert.doesNotMatch(p.ultimo.texto, /20616110340|987654321/);
    assert.match(p.ultimo.texto, /RUC \[número\].*Cel \[teléfono\]/s);
    assert.deepEqual(p.ultimo.esquema.properties.servicios.items.properties.operacion.enum, ['EXPO', 'IMPO', '']);
    assert.equal(creados[0].tipo, 'cotizacion_mensaje');
    assert.equal(creados[0].entidadId, 'c9');
    assert.ok(!JSON.stringify(creados[0]).includes('Buenos días'), 'el mensaje del cliente no se guarda');
  });

  it('reconoce al cliente por el correo y nunca por una empresa de otra sede', async () => {
    const p = proveedorFijo({ servicios: [SERVICIO], faltantes: [] });
    const { svc } = servicio(p, { clientes: CLIENTES });
    const r = await svc.redactarCotizacion(usuario('Administrador'), { mensaje: 'Pedido de COMPRAS@norte.pe: 1 contenedor 20 del Callao a Ate.' });
    assert.equal(r.cliente?.nombre, 'Importadora Norte');
    const otra = await svc.redactarCotizacion({ ...usuario('Operador'), sedeId: 's3' }, { mensaje: MENSAJE });
    assert.equal(otra.cliente, null);
  });

  it('sin tipos de operación cargados usa IMPO y EXPO', async () => {
    const p = proveedorFijo({ servicios: [SERVICIO], faltantes: [] });
    await servicio(p).svc.redactarCotizacion(usuario('Operador'), { mensaje: MENSAJE });
    assert.deepEqual(p.ultimo.esquema.properties.servicios.items.properties.operacion.enum, ['IMPO', 'EXPO', '']);
  });

  it('apagada o con fallas avisa para completar a mano (y aun así reconoce al cliente)', async () => {
    const apagada = await servicio(null, { clientes: CLIENTES }).svc.redactarCotizacion(usuario('Operador'), { mensaje: MENSAJE });
    assert.equal(apagada.propuesta, null);
    assert.match(apagada.aviso, /no está configurada/);
    assert.equal(apagada.cliente?.ruc, '20616110340');

    const { svc, creados } = servicio(proveedorFijo(new ErrorIa('Se agotó la cuota', 'cuota', 429)));
    const r = await svc.redactarCotizacion(usuario('Operador'), { mensaje: MENSAJE });
    assert.match(r.aviso, /límite de uso/);
    assert.equal(creados.length, 0);
    assert.match(logs.alertas().slice(-1)[0], /IA_ERROR · Se agotó la cuota · motivo="cuota" · status=429 · tipo="cotizacion_mensaje"/);
  });

  it('si la IA no encuentra un pedido de transporte no guarda nada', async () => {
    const { svc, creados } = servicio(proveedorFijo({ servicios: [], faltantes: ['¿Qué necesita?'] }));
    const r = await svc.redactarCotizacion(usuario('Operador'), { mensaje: 'Hola, ¿cómo están?' });
    assert.equal(r.propuesta, null);
    assert.match(r.aviso, /no encontró en el mensaje un pedido/);
    assert.equal(creados.length, 0);
  });
});
