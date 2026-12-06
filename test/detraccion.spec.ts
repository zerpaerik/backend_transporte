import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capturarLogs, proveedor } from './utils';
import { MifactMapper, type FacturaMap } from '../src/facturacion-electronica/mifact.mapper';
import { ValorReferencialService } from '../src/facturacion-electronica/valor-referencial.service';
import { ANEXO_II_NACIONAL } from '../src/facturacion-electronica/tarifas-referenciales.data';
import { FacturasModule } from '../src/facturas/facturas.module';

capturarLogs();

const EMISOR = {
  ruc: '20616110340', razonSocial: 'MGR SERVICIOS INTEGRADOS S.A.C.', ubigeo: '150101', direccionFiscal: 'Av. Prueba 123',
  ctaDetraccion: '00-000-123456', porcDetraccion: 4, codDetraccion: '027', umbralDetraccion: 400,
};
// Una línea de flete con el valor (sin IGV) indicado.
const factura = (valorUnitario: number, extra: Partial<FacturaMap> = {}): FacturaMap => ({
  tipoDocCodigo: '01', serie: 'FN01', correlativo: '00000001', fecha: '2026-12-05', moneda: 'PEN',
  cliente: 'CLIENTE S.A.C.', ruc: '20123456789', items: [{ descripcion: 'SERVICIO DE TRANSPORTE', cantidad: 1, valorUnitario }],
  ...extra,
});
const mapper = new MifactMapper();
const calc = (f: FacturaMap) => mapper.sendInvoice(f, EMISOR).calc;

describe('Detracción del transporte de carga (SPOT 027, 4 %)', () => {
  it('total con IGV y detracción del 4 % redondeada a soles enteros', () => {
    const c = calc(factura(1000)); // 1,000 + IGV 180 = 1,180 → 4 % = 47.20 → S/ 47
    assert.deepEqual(c, { gravado: 1000, igv: 180, total: 1180, sujetoDetraccion: true, montoDetraccion: 47 });
  });

  it('el umbral es "mayor a S/ 400": 400.00 no lleva detracción y 400.02 sí', () => {
    const justo = calc(factura(338.98)); // IGV 61.02 → total 400.00
    assert.equal(justo.total, 400);
    assert.equal(justo.sujetoDetraccion, false);
    assert.equal(justo.montoDetraccion, 0);
    const encima = calc(factura(339)); // IGV 61.02 → total 400.02
    assert.equal(encima.total, 400.02);
    assert.equal(encima.sujetoDetraccion, true);
    assert.equal(encima.montoDetraccion, 16);
  });

  it('se calcula sobre el MAYOR entre el total y el valor referencial', () => {
    assert.equal(calc(factura(1000, { valorReferencial: 2000 })).montoDetraccion, 80); // VR 2,000 > 1,180
    assert.equal(calc(factura(1000, { valorReferencial: 500 })).montoDetraccion, 47); // total 1,180 > VR 500
  });

  it('en dólares: umbral comparado en soles con el T.C. y detracción en dólares con decimales', () => {
    const c = calc(factura(200, { moneda: 'USD', tipoCambio: 3.75 })); // US$ 236 = S/ 885 > 400
    assert.equal(c.total, 236);
    assert.equal(c.sujetoDetraccion, true);
    assert.equal(c.montoDetraccion, 9.44);
  });

  it('en dólares: el valor referencial (en soles) se convierte con el T.C. antes de comparar', () => {
    const c = calc(factura(200, { moneda: 'USD', tipoCambio: 3.75, valorReferencial: 1000 })); // VR S/ 1,000 = US$ 266.67
    assert.equal(c.montoDetraccion, 10.67);
  });

  it('en dólares: bajo el umbral en soles no hay detracción aunque el monto parezca grande', () => {
    const c = calc(factura(80, { moneda: 'USD', tipoCambio: 3.75 })); // US$ 94.40 = S/ 354
    assert.equal(c.sujetoDetraccion, false);
  });

  it('las notas de crédito y de débito no llevan detracción', () => {
    assert.equal(calc(factura(1000, { tipoDocCodigo: '07' })).sujetoDetraccion, false);
    assert.equal(calc(factura(1000, { tipoDocCodigo: '08' })).sujetoDetraccion, false);
  });

  it('el envío a MiFact marca la operación sujeta a detracción y su monto', () => {
    const con = mapper.sendInvoice(factura(1000), EMISOR).payload;
    assert.equal(con.COD_TIP_OPE_SUNAT, '1004');
    assert.equal(con.MNT_TOT_DETRACCION, '47.00');
    const sin = mapper.sendInvoice(factura(100), EMISOR).payload;
    assert.equal(sin.COD_TIP_OPE_SUNAT, '0101');
    assert.equal(sin.MNT_TOT_DETRACCION, undefined);
    const usd = mapper.sendInvoice(factura(200, { moneda: 'USD', tipoCambio: 3.7 }), EMISOR).payload;
    assert.equal(usd.TIP_CAMBIO, '3.700');
  });
});

describe('Revisión previa a emitir: datos que exige la detracción', () => {
  const Emision = proveedor(FacturasModule, 'EmisionService');
  const svc = new Emision({}, {}, {}, new MifactMapper(), {}, {});
  const comprobante = (valorUnitario: number, extra: Record<string, unknown> = {}) => ({
    tipoDocCodigo: '01', serie: '', correlativo: '', fecha: new Date('2026-12-05T12:00:00Z'), moneda: 'PEN', tipoCambio: 0,
    cliente: 'CLIENTE S.A.C.', ruc: '20123456789', items: [{ descripcion: 'FLETE', cantidad: 1, valorUnitario }],
    ubigeoOrigen: '', ubigeoDestino: '', valorReferencial: 0, guia: '', guiaTransportista: '', ...extra,
  });
  const revisar = (f: any) => () => svc['preflight'](f, EMISOR);

  it('en soles sobre el umbral exige ubigeos y valor referencial', () => {
    assert.throws(revisar(comprobante(1000)), /ubigeo de origen y de destino.*VALOR REFERENCIAL/s);
  });

  it('en dólares sobre el umbral (en soles) también los exige', () => {
    // US$ 236 = S/ 885: lleva detracción. Antes la revisión comparaba 236 con 400 y la dejaba pasar.
    assert.throws(revisar(comprobante(200, { moneda: 'USD', tipoCambio: 3.75 })), /VALOR REFERENCIAL/);
  });

  it('bajo el umbral no pide datos de detracción', () => {
    assert.doesNotThrow(revisar(comprobante(300))); // 354 con IGV
    assert.doesNotThrow(revisar(comprobante(80, { moneda: 'USD', tipoCambio: 3.75 }))); // S/ 354
  });

  it('con los datos completos pasa la revisión', () => {
    assert.doesNotThrow(revisar(comprobante(1000, { ubigeoOrigen: '070101', ubigeoDestino: '150103', valorReferencial: 568.98 })));
  });
});

describe('Valor referencial (DS 022-2025-MTC)', () => {
  const vr = new ValorReferencialService();

  it('contenedor en el Callao: tarifa por viaje, sin importar el peso', () => {
    const r = vr.calcular({ ambito: 'local', puerto: 'Puerto del Callao', zona: 'Zona I (0-7 Km)', tipoCarga: 'contenedorLleno', pesoTM: 25 });
    assert.equal(r.base, 'viaje');
    assert.equal(r.valorReferencial, 568.98);
  });

  it('carga general en el Callao: tarifa por tonelada × peso', () => {
    const r = vr.calcular({ ambito: 'local', puerto: 'Puerto del Callao', zona: 'Zona I (0-7 Km)', tipoCarga: 'cargaGeneral', pesoTM: 10 });
    assert.equal(r.base, 'tonelada');
    assert.equal(r.valorReferencial, 175.3); // 17.53 × 10
  });

  it('ámbito nacional: S/ por TM de la ruta × peso, y exige el peso', () => {
    const ruta = ANEXO_II_NACIONAL[0];
    const destino = ruta.destinos[0];
    const r = vr.calcular({ ambito: 'nacional', ruta: ruta.ruta, destino: destino.destino, pesoTM: 20 });
    assert.equal(r.valorReferencial, Math.round(destino.sxTM * 20 * 100) / 100);
    assert.throws(() => vr.calcular({ ambito: 'nacional', ruta: ruta.ruta, destino: destino.destino }), /peso/);
  });
});
