import { Injectable, Logger, NotFoundException, BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BloqueosService } from '../prisma/bloqueos.service';
import { inflateRawSync } from 'zlib';
import { alerta } from '../common/alertas';
import { MifactClient } from '../facturacion-electronica/mifact.client';
import { MifactConfigService } from '../facturacion-electronica/mifact-config.service';
import { CorrelativosService } from '../facturacion-electronica/correlativos.service';
import { MifactMapper, leerGuias, type FacturaMap, type ItemMap } from '../facturacion-electronica/mifact.mapper';
import { ValorReferencialService } from '../facturacion-electronica/valor-referencial.service';
import { FACTURA_INCLUDE } from './facturas.service';

// Emisión electrónica con MiFact: emitir, consultar estado, PDF/XML, anular, correo y numeración.

// El campo "factura" de un viaje es texto (antes se llenaba a mano) y puede tener varios números
// separados por coma (un viaje facturado en dos comprobantes). Se agrega o quita uno sin tocar el resto.
function numerosFactura(texto: string): string[] {
  return String(texto || '').split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean);
}

// MiFact devuelve el XML como texto, en base64, o en base64 de un ZIP que lo contiene
// (GetInvoice). Se entrega siempre el XML plano.
function xmlPlano(xml: string): Buffer {
  if (/^\s*</.test(xml)) return Buffer.from(xml, 'utf8');
  const bin = Buffer.from(xml, 'base64');
  if (bin.readUInt32LE(0) !== 0x04034b50) return bin; // no es ZIP: ya es el XML
  // ZIP con un solo archivo: se lee el primer registro. Si los tamaños van al final (bit 3),
  // se toman del directorio central.
  const metodo = bin.readUInt16LE(8);
  let tam = bin.readUInt32LE(18);
  const inicio = 30 + bin.readUInt16LE(26) + bin.readUInt16LE(28);
  if (bin.readUInt16LE(6) & 0x08 || !tam) {
    const cd = bin.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    if (cd >= 0) tam = bin.readUInt32LE(cd + 20);
  }
  const datos = bin.subarray(inicio, inicio + tam);
  return metodo === 8 ? inflateRawSync(datos) : Buffer.from(datos);
}

// Tiempo máximo que se reserva un comprobante mientras se envía a MiFact (con sus reintentos). Si el
// proceso se cae a mitad del envío, la reserva vence sola pasado este tiempo.
const BLOQUEO_EMISION_MS = 10 * 60_000;

@Injectable()
export class EmisionService {
  private readonly log = new Logger('EmisionService');
  constructor(
    private prisma: PrismaService,
    private client: MifactClient,
    private correlativos: CorrelativosService,
    private mapper: MifactMapper,
    private mifactCfg: MifactConfigService,
    private valorRef: ValorReferencialService,
    private bloqueos: BloqueosService,
  ) {}

  // Valor referencial de UN servicio: si tiene ámbito, se recalcula desde las tablas
  // del DS 022-2025-MTC (fuente autoritativa); si no, vale el número ingresado a mano.
  // Si el recálculo falla (ruta/zona que ya no existe en la tabla) se respeta el valor
  // guardado en vez de dejar el comprobante en cero.
  private vrDeServicio(s: { ambito?: string; ruta?: string; destino?: string; puerto?: string; zona?: string; tipoCarga?: string; pesoTM?: number; valor: number }): number {
    if (!s.ambito) return s.valor || 0;
    try {
      const { valorReferencial } = this.valorRef.calcular({
        ambito: s.ambito as 'local' | 'nacional', pesoTM: s.pesoTM,
        ruta: s.ruta, destino: s.destino,
        puerto: s.puerto, zona: s.zona, tipoCarga: s.tipoCarga as any,
      });
      return valorReferencial;
    } catch {
      return s.valor || 0;
    }
  }

  // Valor referencial del comprobante. Si tiene desglose por servicio (una factura
  // puede juntar varios viajes), es la SUMA del valor referencial de cada uno. Si no,
  // se recalcula el valor único desde los insumos sueltos, y a falta de insumos se
  // deja el valorReferencial manual que ya tenga.
  private valorReferencialDe(f: any): number {
    const servicios = (f.serviciosVR ?? []) as any[];
    if (servicios.length) {
      return Math.round(servicios.reduce((s, x) => s + this.vrDeServicio(x), 0) * 100) / 100;
    }
    if (!f.vrAmbito) return f.valorReferencial || 0;
    return this.vrDeServicio({
      ambito: f.vrAmbito, pesoTM: f.pesoTM,
      ruta: f.vrRuta, destino: f.vrDestino,
      puerto: f.vrPuerto, zona: f.vrZona, tipoCarga: f.vrTipoCarga,
      valor: f.valorReferencial || 0,
    });
  }

  private async cargar(sedeId: string, id: string) {
    const f = await this.prisma.factura.findFirst({ where: { id, sedeId }, include: FACTURA_INCLUDE });
    if (!f) throw new NotFoundException('Factura no encontrada');
    return f;
  }
  private async emisor(sedeId: string) {
    const e = await this.prisma.emisorConfig.findUnique({ where: { sedeId } });
    if (!e) throw new BadRequestException('Configura primero los datos del emisor.');
    return e;
  }
  private serieDe(emisor: any, tipoDoc: string): string {
    if (tipoDoc === '03') return emisor.serieBoleta || 'BN01';
    if (tipoDoc === '07') return emisor.serieNotaCredito || emisor.serieFactura || 'FN01';
    if (tipoDoc === '08') return emisor.serieNotaDebito || emisor.serieFactura || 'FD01';
    return emisor.serieFactura || 'FN01';
  }
  private fechaISO(d: any): string { return new Date(d).toISOString().slice(0, 10); }

  private itemsMapper(f: any): ItemMap[] {
    if (f.items?.length) {
      return f.items.map((it: any) => ({ descripcion: it.descripcion, cantidad: it.cantidad, valorUnitario: it.valorUnitario, afectacion: it.afectacion, unidad: it.unidad }));
    }
    const ref = f.viaje && f.viaje !== '-' ? ` ${f.viaje}` : '';
    return [{ descripcion: `SERVICIO DE TRANSPORTE${ref}`.trim(), cantidad: 1, valorUnitario: f.monto || 0 }];
  }
  private mapFactura(f: any, serie: string, correlativo: string): FacturaMap {
    return {
      tipoDocCodigo: f.tipoDocCodigo || '01', serie, correlativo, fecha: this.fechaISO(f.fecha),
      moneda: f.moneda || 'PEN', tipoCambio: f.tipoCambio,
      cliente: f.cliente, ruc: f.ruc && f.ruc !== '-' ? f.ruc : '', direccion: f.direccion,
      items: this.itemsMapper(f),
      valorReferencial: f.valorReferencial, ubigeoOrigen: f.ubigeoOrigen, ubigeoDestino: f.ubigeoDestino, origen: f.origen, destino: f.destino, detalleViaje: f.detalleViaje, observaciones: f.observaciones,
      formaPago: f.formaPago, fechaVencimiento: f.fechaVencimiento ? this.fechaISO(f.fechaVencimiento) : null,
      referencia: f.referenciaVR, guia: f.guia, guiaTransportista: f.guiaTransportista,
      docRefTipo: f.docRefTipo, docRefSerie: f.docRefSerie, docRefCorrelativo: f.docRefCorrelativo, codTipNc: f.codTipNc, motivo: f.motivo,
    };
  }
  private estadoSunatDe(estadoDoc: string): string {
    if (estadoDoc === '102' || estadoDoc === '103') return 'Aceptada';
    if (estadoDoc === '105' || estadoDoc === '108') return 'Anulada';
    return 'Emitida';
  }

  // Revisa TODAS las causas comunes de rechazo de SUNAT antes de enviar, para no
  // gastar numeración ni recibir el 104. Junta todos los problemas en un solo mensaje.
  private preflight(f: any, emisor: any) {
    const e: string[] = [];
    const t = (v: any) => String(v ?? '').trim();
    const tipoDoc = f.tipoDocCodigo || '01';
    // Emisor
    if (!t(emisor.ruc)) e.push('falta el RUC del emisor');
    if (!t(emisor.razonSocial)) e.push('falta la razón social del emisor');
    if (!t(emisor.ubigeo)) e.push('falta el ubigeo del emisor');
    if (!t(emisor.direccionFiscal)) e.push('falta la dirección fiscal del emisor');
    // Cliente / receptor
    if (!t(f.cliente)) e.push('falta el cliente');
    const rucRecep = f.ruc && f.ruc !== '-' ? t(f.ruc) : '';
    if (tipoDoc === '01' && rucRecep.length !== 11) e.push('la factura requiere un RUC de cliente válido de 11 dígitos');
    // Líneas / montos
    const items = (f.items || []) as any[];
    const base = items.length ? items.reduce((s, it) => s + (it.valorUnitario || 0) * (it.cantidad || 1), 0) : f.monto || 0;
    if (base <= 0) e.push('el comprobante no tiene monto (cada línea debe tener un valor unitario mayor a 0)');
    if (items.some((it) => (it.valorUnitario || 0) <= 0)) e.push('hay líneas con valor unitario en 0 (SUNAT no acepta precios en cero)');
    if (items.some((it) => !t(it.descripcion))) e.push('hay líneas sin descripción');
    // Detracción (transporte): se decide con el mismo cálculo que se envía a MiFact. El umbral está
    // en soles, así que una factura en dólares se compara convertida con su tipo de cambio (antes se
    // comparaba en dólares y una de US$ 200 se emitía con detracción sin pasar por esta revisión).
    const { calc } = this.mapper.sendInvoice(this.mapFactura(f, f.serie || '', f.correlativo || ''), emisor);
    if (calc.sujetoDetraccion) {
      if (!t(emisor.ctaDetraccion)) e.push('el comprobante supera el umbral de detracción pero falta la CUENTA DE DETRACCIÓN (Banco de la Nación) en Datos del emisor');
      if (!t(f.ubigeoOrigen) || !t(f.ubigeoDestino)) e.push('la detracción de transporte requiere el ubigeo de origen y de destino');
      // Sin valor referencial el transporte va con VALOR_REF en 0: SUNAT lo rechaza y MiFact
      // (demo) muestra un valor por defecto. Se exige calcularlo/sumarlo por servicio.
      if (!(Number(f.valorReferencial) > 0)) e.push('la detracción de transporte requiere el VALOR REFERENCIAL (calcúlalo con las tablas del MTC y suma el de cada viaje)');
    }
    // Guías de remisión: cada una debe ser SERIE-NÚMERO (pueden ser varias, separadas por coma).
    // Una mal escrita se mandaría deformada a SUNAT, así que se frena aquí con el valor exacto.
    for (const [campo, valor] of [['guía remitente', f.guia], ['guía transportista', f.guiaTransportista]] as const) {
      const { invalidas } = leerGuias(valor);
      if (invalidas.length) {
        e.push(`en ${campo} no se reconoce ${invalidas.map((x) => `"${x}"`).join(', ')} (cada guía va como SERIE-NÚMERO, p. ej. EG07-4314, y varias se separan con coma)`);
      }
    }
    // Nota de crédito / débito
    if ((tipoDoc === '07' || tipoDoc === '08') && !(t(f.docRefSerie) && t(f.docRefCorrelativo))) {
      e.push('la nota de crédito/débito requiere el documento de referencia (serie y número)');
    }
    if (e.length) throw new BadRequestException('No se puede emitir: ' + e.join(' · ') + '.');
  }

  // Un comprobante no puede enviarse dos veces a la vez (doble clic, dos pestañas o dos instancias
  // del backend): el segundo pedido se rechaza mientras el primero espera la respuesta de MiFact. La
  // reserva vive en la base de datos, así vale aunque Railway levante más de una instancia.
  async emitir(sedeId: string, id: string) {
    return this.bloqueos.conBloqueo(
      `emision:${id}`, BLOQUEO_EMISION_MS,
      () => this.emitirUnaVez(sedeId, id),
      () => new ConflictException('Este comprobante ya se está enviando a SUNAT; espera el resultado.'),
    );
  }

  private async emitirUnaVez(sedeId: string, id: string) {
    const emisor = await this.emisor(sedeId);
    if (!emisor.activo) throw new BadRequestException('La emisión electrónica no está habilitada para esta sede.');
    if (!this.mifactCfg.integracionConfiguradaPara(emisor)) {
      throw new BadRequestException(
        this.mifactCfg.esProd
          ? `Falta el token o la URL de MiFact del RUC ${emisor.ruc || '(sin RUC)'}: cárgalos en Datos del emisor.`
          : `Falta configurar MiFact para el ambiente "${this.mifactCfg.ambiente}".`,
      );
    }
    const f = await this.cargar(sedeId, id);
    // Estados terminales: no se reemite (MiFact ya lo tiene). Solo se puede (re)emitir
    // un comprobante Sin emitir ('') o Rechazado ('104', tras corregirlo).
    const ESTADO_TERMINAL: Record<string, string> = {
      '101': 'El comprobante está en proceso en SUNAT; espera su resultado (usa "Estado").',
      '102': 'El comprobante ya fue aceptado por SUNAT; no se reemite.',
      '103': 'El comprobante ya fue aceptado (con observación) por SUNAT; no se reemite.',
      '105': 'El comprobante fue anulado; no se puede volver a emitir.',
      '108': 'El comprobante tiene una solicitud de baja; no se puede volver a emitir.',
    };
    if (ESTADO_TERMINAL[f.estadoDocumento || '']) throw new BadRequestException(ESTADO_TERMINAL[f.estadoDocumento || '']);

    // Recalcula el valor referencial desde las tablas del DS (si hay insumos) y lo
    // persiste, para que la detracción se calcule sobre el mayor entre total y VR.
    const vr = this.valorReferencialDe(f);
    if (vr !== (f.valorReferencial || 0)) {
      f.valorReferencial = vr;
      await this.prisma.factura.update({ where: { id }, data: { valorReferencial: vr } });
    }

    // Validación local COMPLETA antes de reservar correlativo y enviar: evita rechazos de
    // SUNAT (y gastar numeración) por datos faltantes.
    this.preflight(f, emisor);

    const tipoDoc = f.tipoDocCodigo || '01';
    // Serie válida ya asignada (empieza por letra) o la de la config.
    const serie = f.correlativo && /^[A-Za-z]/.test(f.serie || '') ? f.serie : this.serieDe(emisor, tipoDoc);
    // Cuentas bancarias activas de la sede → se envían en el comprobante para que el cliente pague.
    const cuentas = await this.prisma.cuentaBancaria.findMany({ where: { sedeId, activo: true }, orderBy: [{ orden: 'asc' }, { createdAt: 'asc' }] });
    const emisorConCuentas = { ...(emisor as any), cuentas };

    // NUMERACIÓN — regla para no duplicar comprobantes en SUNAT:
    // · Si el comprobante ya tiene número de un intento anterior, se reenvía con ESE número. Si
    //   MiFact dice que ya existe, es ese mismo envío anterior (llegó pero no se registró aquí):
    //   se consulta su estado y se sincroniza. Nunca se reenvía con otro número.
    // · Solo se usa un número nuevo si no tenía, o si el anterior fue RECHAZADO (104: SUNAT no lo
    //   cuenta). Si un número recién reservado ya existe en MiFact (numeración atrasada respecto
    //   de MiFact), se pasa al siguiente: este comprobante aún no se había enviado con ninguno.
    const numeroPrevio = f.correlativo && f.estadoDocumento !== '104' ? f.correlativo : '';
    let correlativo = numeroPrevio || (await this.correlativos.reservar(sedeId, tipoDoc, serie));
    // Persistir el número ANTES de enviar: si la respuesta se pierde, el reintento usa el mismo.
    if (correlativo !== f.correlativo || serie !== f.serie) {
      await this.prisma.factura.update({ where: { id }, data: { serie, correlativo, tipoDocCodigo: tipoDoc } });
    }
    const esDuplicado = (r: any) => /ya existe|already exists|existe en la bd/i.test(String(r?.errors || r?.sunat_description || ''));
    let calc: any;
    let resp: any;
    const MAX_INTENTOS = 10;
    for (let i = 0; i < MAX_INTENTOS; i++) {
      let payload: any;
      ({ payload, calc } = this.mapper.sendInvoice(this.mapFactura(f, serie, correlativo), emisorConCuentas));
      try {
        resp = await this.client.sendInvoice(emisor, payload);
      } catch (err: any) {
        // Timeout o error de red: no se sabe si MiFact lo recibió. Se consulta antes de responder
        // y el número queda guardado en el comprobante para que un reintento no lo duplique.
        const sync = await this.sincronizar(sedeId, id, f, serie, correlativo, tipoDoc, calc, emisor).catch(() => null);
        if (sync) return sync;
        throw new ServiceUnavailableException(
          `${err?.message || 'No se pudo contactar a MiFact.'} No se pudo confirmar si ${serie}-${correlativo} llegó a MiFact: ` +
          'espera unos minutos y usa "Estado" antes de volver a emitir (se reenviará con el mismo número, sin duplicar).',
        );
      }
      if (!esDuplicado(resp)) break;
      if (correlativo === numeroPrevio) {
        const sync = await this.sincronizar(sedeId, id, f, serie, correlativo, tipoDoc, calc, emisor);
        if (sync) return sync;
        throw new BadRequestException(`MiFact indica que ${serie}-${correlativo} ya existe, pero no devolvió su estado. Revísalo en el portal de MiFact antes de volver a emitir.`);
      }
      correlativo = await this.correlativos.reservar(sedeId, tipoDoc, serie);
      await this.prisma.factura.update({ where: { id }, data: { serie, correlativo, tipoDocCodigo: tipoDoc } });
    }
    return this.guardarRespuesta(sedeId, id, serie, correlativo, tipoDoc, calc, emisor, resp);
  }

  // Guarda en el comprobante el resultado de MiFact (envío o consulta de estado).
  private async guardarRespuesta(sedeId: string, id: string, serie: string, correlativo: string, tipoDoc: string, calc: any, emisor: any, resp: any, nota = '') {
    const estadoDoc = String(resp.estado_documento || '');
    // Rechazo de SUNAT (104) o envío que MiFact no aceptó: queda como alerta en el log.
    if (estadoDoc === '104') {
      alerta('MIFACT_RECHAZO', `${serie}-${correlativo} rechazado por SUNAT`, { ruc: emisor.ruc, codigo: resp.sunat_responsecode, detalle: resp.sunat_description || resp.errors });
    } else if (!estadoDoc && resp.errors) {
      alerta('MIFACT_ERROR', `MiFact no aceptó ${serie}-${correlativo}`, { ruc: emisor.ruc, detalle: resp.errors });
    }
    await this.prisma.factura.update({
      where: { id },
      data: {
        serie, correlativo, tipoDocCodigo: tipoDoc,
        gravado: calc.gravado, igv: calc.igv, total: calc.total, monto: calc.gravado,
        sujetoDetraccion: calc.sujetoDetraccion, montoDetraccion: calc.montoDetraccion,
        porcDetraccion: calc.sujetoDetraccion ? (emisor.porcDetraccion ?? 4) : 0,
        codDetraccion: calc.sujetoDetraccion ? (emisor.codDetraccion || '027') : '',
        ctaDetraccion: calc.sujetoDetraccion ? (emisor.ctaDetraccion || '') : '',
        estadoDocumento: estadoDoc, sunatDescripcion: nota || resp.sunat_description || resp.errors || '',
        sunatResponsecode: String(resp.sunat_responsecode || ''), hash: resp.codigo_hash || '',
        qr: resp.cadena_para_codigo_qr || '', ticket: resp.ticket_sunat || '',
        xml: resp.xml_enviado || null, cdr: resp.cdr_sunat || null,
        emitidoEn: new Date(), estadoSunat: this.estadoSunatDe(estadoDoc),
      },
    });
    await this.marcarViajes(sedeId, id);
    const factura = await this.cargar(sedeId, id);
    return { factura, respuesta: { estado_documento: estadoDoc, errors: estadoDoc ? '' : resp.errors || '', sunat_description: nota || resp.sunat_description || '' } };
  }

  // Anota el número del comprobante en el campo "factura" de los viajes de Operaciones que incluye,
  // para que salgan como facturados sin copiarlo a mano. Solo facturas y boletas, y solo mientras el
  // comprobante vale ante SUNAT (en proceso o aceptado). Si queda rechazado o anulado, se quita.
  // Nunca hace fallar la emisión: si algo sale mal aquí, solo se registra.
  private async marcarViajes(sedeId: string, id: string) {
    try {
      const f = await this.prisma.factura.findFirst({
        where: { id, sedeId },
        select: { viajesCodigos: true, serie: true, correlativo: true, tipoDocCodigo: true, estadoDocumento: true },
      });
      if (!f?.viajesCodigos.length || !f.correlativo || !['01', '03'].includes(f.tipoDocCodigo)) return;
      const numero = `${f.serie}-${f.correlativo}`;
      const vale = ['101', '102', '103'].includes(f.estadoDocumento);
      const viajes = await this.prisma.viaje.findMany({
        where: { sedeId, codigo: { in: f.viajesCodigos, mode: 'insensitive' } },
        select: { id: true, factura: true },
      });
      for (const v of viajes) {
        const actuales = numerosFactura(v.factura);
        const nuevos = vale ? (actuales.includes(numero) ? actuales : [...actuales, numero]) : actuales.filter((n) => n !== numero);
        if (nuevos.join(', ') !== v.factura) await this.prisma.viaje.update({ where: { id: v.id }, data: { factura: nuevos.join(', ') } });
      }
    } catch (e: any) {
      this.log.warn(`No se pudo marcar los viajes de la factura ${id}: ${e?.message || e}`);
    }
  }

  // Si MiFact ya tiene el comprobante con ese número, toma su estado (sin reenviar). null si no lo tiene.
  private async sincronizar(sedeId: string, id: string, f: any, serie: string, correlativo: string, tipoDoc: string, calc: any, emisor: any) {
    const resp = await this.client.getEstatusInvoice(emisor, this.mapper.getEstatus(this.mapFactura(f, serie, correlativo), emisor as any));
    if (!resp?.estado_documento) return null;
    const nota = `Ya estaba registrado en MiFact (${serie}-${correlativo}); se sincronizó su estado sin reenviarlo.` + (resp.sunat_description ? ` ${resp.sunat_description}` : '');
    return this.guardarRespuesta(sedeId, id, serie, correlativo, tipoDoc, calc, emisor, resp, nota);
  }

  // Busca comprobantes que existen en MiFact/SUNAT pero no en el sistema: los números que faltan
  // ("huecos") dentro de cada serie. Con la lógica de reintento anterior, un envío cuya respuesta
  // se perdía se reemitía con el número siguiente, dejando el primero duplicado en SUNAT y fuera
  // del sistema. MiFact exige la fecha de emisión para consultar, así que cada hueco se prueba con
  // las fechas de sus vecinos (el duplicado lleva la misma fecha que el comprobante que duplica).
  async revisarNumeracion(sedeId: string) {
    const emisor = await this.emisor(sedeId);
    const emitidas = await this.prisma.factura.findMany({
      where: { sedeId, correlativo: { not: '' } },
      select: { id: true, tipo: true, tipoDocCodigo: true, serie: true, correlativo: true, fecha: true, cliente: true, ruc: true, total: true, moneda: true, estadoDocumento: true },
    });
    const porSerie = new Map<string, typeof emitidas>();
    for (const f of emitidas) {
      if (!/^\d+$/.test(f.correlativo)) continue;
      const k = `${f.tipoDocCodigo}|${f.serie}`;
      porSerie.set(k, [...(porSerie.get(k) || []), f]);
    }
    const MAX_CONSULTAS = 80;
    let consultas = 0;
    const hallazgos: any[] = [];
    const libres: string[] = [];
    let truncado = false;
    for (const [k, fs] of porSerie) {
      const [tipoDoc, serie] = k.split('|');
      const orden = fs.sort((a, b) => Number(a.correlativo) - Number(b.correlativo));
      for (let i = 1; i < orden.length; i++) {
        const prev = orden[i - 1];
        const next = orden[i];
        for (let n = Number(prev.correlativo) + 1; n < Number(next.correlativo); n++) {
          const correlativo = String(n).padStart(8, '0');
          const fechas = [...new Set([this.fechaISO(next.fecha), this.fechaISO(prev.fecha)])];
          let encontrado: any = null;
          let fechaHallada = '';
          for (const fecha of fechas) {
            if (consultas >= MAX_CONSULTAS) { truncado = true; break; }
            consultas++;
            const r = await this.client.getEstatusInvoice(emisor, { NUM_NIF_EMIS: emisor.ruc, COD_TIP_CPE: tipoDoc, NUM_SERIE_CPE: serie, NUM_CORRE_CPE: correlativo, FEC_EMIS: fecha }).catch(() => null);
            if (r?.estado_documento) { encontrado = r; fechaHallada = fecha; break; }
          }
          if (encontrado) {
            hallazgos.push({
              documento: `${serie}-${correlativo}`, tipoDoc, fecha: fechaHallada,
              estado: String(encontrado.estado_documento), descripcion: encontrado.sunat_description || '',
              // El duplicado suele ser del comprobante con el número siguiente (mismos datos y fecha).
              probableDuplicadoDe: { documento: `${next.serie}-${next.correlativo}`, cliente: next.cliente, ruc: next.ruc, total: next.total, moneda: next.moneda, fecha: this.fechaISO(next.fecha) },
            });
          } else if (!truncado) {
            libres.push(`${serie}-${correlativo}`);
          }
        }
      }
    }
    return { consultas, truncado, hallazgos, libres };
  }

  async estado(sedeId: string, id: string) {
    const emisor = await this.emisor(sedeId);
    const f = await this.cargar(sedeId, id);
    if (!f.correlativo) throw new BadRequestException('El comprobante aún no fue emitido.');
    const resp = await this.client.getEstatusInvoice(emisor, this.mapper.getEstatus(this.mapFactura(f, f.serie, f.correlativo), emisor as any));
    const estadoDoc = String(resp.estado_documento || f.estadoDocumento || '');
    if (estadoDoc === '104' && f.estadoDocumento !== '104') {
      alerta('MIFACT_RECHAZO', `${f.serie}-${f.correlativo} rechazado por SUNAT (al consultar su estado)`, { ruc: emisor.ruc, detalle: resp.sunat_description });
    }
    await this.prisma.factura.update({ where: { id }, data: { estadoDocumento: estadoDoc, sunatDescripcion: resp.sunat_description || f.sunatDescripcion, estadoSunat: this.estadoSunatDe(estadoDoc) } });
    await this.marcarViajes(sedeId, id);
    return this.cargar(sedeId, id);
  }

  async pdf(sedeId: string, id: string) {
    const emisor = await this.emisor(sedeId);
    const f = await this.cargar(sedeId, id);
    if (!f.correlativo) throw new BadRequestException('El comprobante aún no fue emitido.');
    const resp = await this.client.getInvoice(emisor, this.mapper.getInvoice(this.mapFactura(f, f.serie, f.correlativo), emisor as any, { pdf: true }));
    if (!resp.pdf_bytes) throw new BadRequestException('MiFact no devolvió el PDF del comprobante.');
    return { nombre: `${f.serie}-${f.correlativo}.pdf`, mime: 'application/pdf', base64: resp.pdf_bytes };
  }

  async xml(sedeId: string, id: string) {
    const emisor = await this.emisor(sedeId);
    const f = await this.cargar(sedeId, id);
    if (!f.correlativo) throw new BadRequestException('El comprobante aún no fue emitido.');
    // Usa el XML guardado al emitir; si no está, lo pide a MiFact.
    let xml = f.xml || '';
    if (!xml) {
      // Si no se guardó al emitir (p. ej. el estado llegó por consulta), se pide a MiFact y se guarda.
      const resp = await this.client.getInvoice(emisor, this.mapper.getInvoice(this.mapFactura(f, f.serie, f.correlativo), emisor as any, { xml: true, cdr: true }));
      xml = resp.xml_enviado || '';
      if (xml) await this.prisma.factura.update({ where: { id }, data: { xml, ...(f.cdr ? {} : { cdr: resp.cdr_sunat || null }) } });
    }
    if (!xml) throw new BadRequestException('No hay XML disponible para este comprobante.');
    return { nombre: `${f.serie}-${f.correlativo}.xml`, mime: 'application/xml', base64: xmlPlano(xml).toString('base64') };
  }

  async anular(sedeId: string, id: string, motivo: string) {
    const emisor = await this.emisor(sedeId);
    const f = await this.cargar(sedeId, id);
    if (!f.correlativo) throw new BadRequestException('El comprobante aún no fue emitido.');
    const resp = await this.client.lowInvoice(emisor, this.mapper.lowInvoice(this.mapFactura(f, f.serie, f.correlativo), emisor as any, motivo || 'ANULACION'));
    const estadoDoc = String(resp.estado_documento || '105');
    await this.prisma.factura.update({ where: { id }, data: { estadoDocumento: estadoDoc, estadoSunat: 'Anulada', sunatDescripcion: resp.sunat_description || 'Anulación solicitada', ticket: resp.ticket_sunat || f.ticket } });
    await this.marcarViajes(sedeId, id);
    return this.cargar(sedeId, id);
  }

  async correo(sedeId: string, id: string, correo: string) {
    const emisor = await this.emisor(sedeId);
    const f = await this.cargar(sedeId, id);
    if (!f.correlativo) throw new BadRequestException('El comprobante aún no fue emitido.');
    const resp = await this.client.sendMailInvoice(emisor, this.mapper.sendMail(this.mapFactura(f, f.serie, f.correlativo), emisor as any, correo));
    return { ok: !resp.errors, mensaje: resp.errors || 'Correo enviado' };
  }
}
