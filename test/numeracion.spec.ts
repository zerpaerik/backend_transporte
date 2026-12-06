import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capturarLogs, proveedor, tablaBloqueos } from './utils';
import { CorrelativosService } from '../src/facturacion-electronica/correlativos.service';
import { MifactMapper } from '../src/facturacion-electronica/mifact.mapper';
import { FacturasModule } from '../src/facturas/facturas.module';

const logs = capturarLogs();

describe('Correlativos por serie', () => {
  // Tabla de correlativos en memoria con la misma semántica que el upsert de Prisma.
  function servicio() {
    const filas = new Map<string, { siguiente: number }>();
    const correlativo = {
      upsert: async ({ where, create, update }: any) => {
        const k = JSON.stringify(where.sedeId_tipoDoc_serie);
        const fila = filas.get(k);
        if (!fila) { filas.set(k, { siguiente: create.siguiente }); return filas.get(k); }
        fila.siguiente = update.siguiente?.increment ? fila.siguiente + update.siguiente.increment : update.siguiente;
        return fila;
      },
      findUnique: async ({ where }: any) => filas.get(JSON.stringify(where.sedeId_tipoDoc_serie)) ?? null,
    };
    const prisma = { correlativo, $transaction: async (fn: any) => fn({ correlativo }) };
    return new CorrelativosService(prisma as any);
  }

  it('reserva números consecutivos de 8 dígitos desde el 1', async () => {
    const c = servicio();
    assert.equal(await c.reservar('s1', '01', 'FN01'), '00000001');
    assert.equal(await c.reservar('s1', '01', 'FN01'), '00000002');
  });

  it('cada sede, tipo de comprobante y serie lleva su propia numeración', async () => {
    const c = servicio();
    await c.reservar('s1', '01', 'FN01');
    assert.equal(await c.reservar('s2', '01', 'FN01'), '00000001');
    assert.equal(await c.reservar('s1', '07', 'FN01'), '00000001');
    assert.equal(await c.reservar('s1', '01', 'FN02'), '00000001');
  });

  it('consultar el siguiente no lo consume', async () => {
    const c = servicio();
    assert.equal(await c.peek('s1', '01', 'FN01'), '00000001');
    assert.equal(await c.peek('s1', '01', 'FN01'), '00000001');
    assert.equal(await c.reservar('s1', '01', 'FN01'), '00000001');
  });

  it('fijar el inicio continúa la numeración desde ese número', async () => {
    const c = servicio();
    await c.reservar('s1', '01', 'FN01');
    assert.equal(await c.fijarInicio('s1', '01', 'FN01', 150), '00000150');
    assert.equal(await c.reservar('s1', '01', 'FN01'), '00000150');
    assert.equal(await c.reservar('s1', '01', 'FN01'), '00000151');
  });
});

describe('Emisión sin duplicar comprobantes en SUNAT', () => {
  const Emision = proveedor(FacturasModule, 'EmisionService');
  const EMISOR = {
    activo: true, ruc: '20616110340', razonSocial: 'MGR SERVICIOS INTEGRADOS S.A.C.', ubigeo: '150101', direccionFiscal: 'Av. Prueba 123',
    serieFactura: 'FN01', umbralDetraccion: 400, porcDetraccion: 4, codDetraccion: '027', ctaDetraccion: '00-000-123456',
  };
  const ACEPTADO = { estado_documento: '102', sunat_description: 'La Factura ha sido aceptada', codigo_hash: 'h' };
  const YA_EXISTE = { errors: 'El comprobante ya existe en la BD' };

  let n = 0;
  // Comprobante de S/ 118 (sin detracción) y un MiFact simulado que responde en orden lo indicado
  // en `respuestas` (un Error simula que la respuesta no llegó).
  function escenario(opts: { factura?: Record<string, unknown>; respuestas?: any[]; estatus?: any; siguiente?: number } = {}) {
    const id = `f${++n}`;
    let f: any = {
      id, sedeId: 's1', tipoDocCodigo: '01', serie: '', correlativo: '', estadoDocumento: '', fecha: new Date('2026-12-05T12:00:00Z'),
      moneda: 'PEN', tipoCambio: 0, cliente: 'CLIENTE S.A.C.', ruc: '20123456789', direccion: 'Av. 1', monto: 0,
      items: [{ descripcion: 'SERVICIO DE TRANSPORTE', cantidad: 1, valorUnitario: 100 }], serviciosVR: [], valorReferencial: 0,
      vrAmbito: '', viajesCodigos: [], guia: '', guiaTransportista: '', ...opts.factura,
    };
    const respuestas = [...(opts.respuestas ?? [ACEPTADO])];
    const envios: { numero: string; guardadoAntes: string }[] = [];
    let siguiente = opts.siguiente ?? 8;
    const reservas: string[] = [];
    const prisma = {
      factura: {
        findFirst: async () => ({ ...f }),
        update: async ({ data }: any) => { f = { ...f, ...data }; return f; },
      },
      emisorConfig: { findUnique: async () => EMISOR },
      cuentaBancaria: { findMany: async () => [] },
      viaje: { findMany: async () => [] },
    };
    const client = {
      sendInvoice: async (_e: any, p: any) => {
        envios.push({ numero: `${p.NUM_SERIE_CPE}-${p.NUM_CORRE_CPE}`, guardadoAntes: f.correlativo });
        const r = respuestas.shift();
        if (r instanceof Error) throw r;
        if (typeof r === 'function') return r();
        return r;
      },
      getEstatusInvoice: async () => opts.estatus ?? {},
    };
    const correlativos = { reservar: async () => { const c = String(siguiente++).padStart(8, '0'); reservas.push(c); return c; } };
    const cfg = { integracionConfiguradaPara: () => true, esProd: false, ambiente: 'demo' };
    const svc = new Emision(prisma, client, correlativos, new MifactMapper(), cfg, {}, tablaBloqueos().servicio);
    return { svc, id, envios, reservas, actual: () => f };
  }

  it('sin número: reserva uno, lo guarda ANTES de enviar y queda aceptado', async () => {
    const e = escenario();
    const r = await e.svc.emitir('s1', e.id);
    assert.deepEqual(e.reservas, ['00000008']);
    assert.deepEqual(e.envios, [{ numero: 'FN01-00000008', guardadoAntes: '00000008' }]);
    assert.equal(r.respuesta.estado_documento, '102');
    assert.equal(e.actual().estadoSunat, 'Aceptada');
  });

  it('reintento de un envío cuya respuesta se perdió: reenvía con el MISMO número', async () => {
    const e = escenario({ factura: { serie: 'FN01', correlativo: '00000007', estadoDocumento: '' } });
    await e.svc.emitir('s1', e.id);
    assert.deepEqual(e.reservas, []);
    assert.deepEqual(e.envios.map((x) => x.numero), ['FN01-00000007']);
  });

  it('un comprobante rechazado (104) se reemite con un número nuevo', async () => {
    const e = escenario({ factura: { serie: 'FN01', correlativo: '00000007', estadoDocumento: '104' } });
    await e.svc.emitir('s1', e.id);
    assert.deepEqual(e.envios.map((x) => x.numero), ['FN01-00000008']);
  });

  it('si el número recién reservado ya existe en MiFact, pasa al siguiente', async () => {
    const e = escenario({ respuestas: [YA_EXISTE, ACEPTADO] });
    await e.svc.emitir('s1', e.id);
    assert.deepEqual(e.envios.map((x) => x.numero), ['FN01-00000008', 'FN01-00000009']);
    assert.equal(e.actual().correlativo, '00000009');
  });

  it('si el número que ya tenía existe en MiFact, sincroniza su estado y no usa otro número', async () => {
    const e = escenario({ factura: { serie: 'FN01', correlativo: '00000007' }, respuestas: [YA_EXISTE], estatus: ACEPTADO });
    const r = await e.svc.emitir('s1', e.id);
    assert.deepEqual(e.reservas, []);
    assert.deepEqual(e.envios.map((x) => x.numero), ['FN01-00000007']);
    assert.equal(r.respuesta.estado_documento, '102');
    assert.match(e.actual().sunatDescripcion, /se sincronizó su estado sin reenviarlo/);
  });

  it('sin respuesta de MiFact y sin registro allá: error 503 y el número queda guardado para reintentar', async () => {
    const e = escenario({ respuestas: [new Error('Tiempo de espera agotado')] });
    await assert.rejects(e.svc.emitir('s1', e.id), (err: any) => err.getStatus() === 503 && /mismo número/.test(err.message));
    assert.equal(e.actual().correlativo, '00000008');
    assert.equal(e.actual().estadoDocumento, '');
  });

  it('sin respuesta, pero MiFact sí lo registró: toma su estado sin reenviar', async () => {
    const e = escenario({ respuestas: [new Error('Tiempo de espera agotado')], estatus: ACEPTADO });
    const r = await e.svc.emitir('s1', e.id);
    assert.equal(r.respuesta.estado_documento, '102');
    assert.equal(e.envios.length, 1);
  });

  for (const estado of ['101', '102', '103', '105', '108']) {
    it(`un comprobante en estado ${estado} no se vuelve a enviar`, async () => {
      const e = escenario({ factura: { serie: 'FN01', correlativo: '00000007', estadoDocumento: estado } });
      await assert.rejects(e.svc.emitir('s1', e.id), (err: any) => err.getStatus() === 400);
      assert.equal(e.envios.length, 0);
    });
  }

  it('un rechazo de SUNAT (104) queda como alerta en el log; uno aceptado no', async () => {
    const antes = logs.alertas().length;
    const aceptado = escenario();
    await aceptado.svc.emitir('s1', aceptado.id);
    assert.equal(logs.alertas().length, antes);
    const e = escenario({ respuestas: [{ estado_documento: '104', sunat_responsecode: '2017', sunat_description: 'El numero de documento de identidad del receptor debe ser RUC' }] });
    const r = await e.svc.emitir('s1', e.id);
    assert.equal(r.respuesta.estado_documento, '104');
    assert.equal(e.actual().estadoSunat, 'Emitida');
    const ultima = logs.alertas().slice(-1)[0];
    assert.match(ultima, /^\[ALERTA\] MIFACT_RECHAZO · FN01-00000008 rechazado por SUNAT · ruc="20616110340" · codigo="2017" · detalle="El numero/);
  });

  it('un envío que MiFact no acepta (sin estado) también queda como alerta', async () => {
    const e = escenario({ respuestas: [{ errors: 'Token invalido' }] });
    await e.svc.emitir('s1', e.id);
    assert.match(logs.alertas().slice(-1)[0], /^\[ALERTA\] MIFACT_ERROR · MiFact no aceptó FN01-00000008 · ruc="20616110340" · detalle="Token invalido"$/);
  });

  it('doble clic: mientras se envía, un segundo intento se rechaza (409) gracias al bloqueo en la base', async () => {
    let liberar!: () => void;
    const pendiente = new Promise<any>((ok) => { liberar = () => ok(ACEPTADO); });
    const e = escenario({ respuestas: [() => pendiente] });
    const primero = e.svc.emitir('s1', e.id);
    await new Promise((r) => setImmediate(r));
    await assert.rejects(e.svc.emitir('s1', e.id), (err: any) => err.getStatus() === 409);
    liberar();
    assert.equal((await primero).respuesta.estado_documento, '102');
    assert.equal(e.envios.length, 1);
  });
});
