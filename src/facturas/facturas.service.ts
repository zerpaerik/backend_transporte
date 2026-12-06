import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AlmacenService } from '../almacen/almacen.module';
import { Prisma } from '@prisma/client';
import { filtroDia } from '../common/rango-fechas';
import { ItemDto, ServicioVRDto, CreateFacturaDto, UpdateFacturaDto, PagoDto, AbonoDto, DetraccionDto, MIME_PAGO, ComprobantePagoDto } from './facturas.dto';

// Registro de comprobantes y cobranza: crear, editar, borrar, pagos, abonos, detracción y adjuntos.

const TIPO_COD: Record<string, string> = { Factura: '01', Boleta: '03', 'N. Crédito': '07', 'N. Débito': '08' };

const r2 = (n: number) => Math.round(n * 100) / 100;

// Quién deposita la detracción según lo que se cobró: si el cliente pagó el neto, la
// descontó y le toca depositarla a él (lo normal); si pagó el total, la empresa recibió
// ese dinero y le toca depositarla a ella. Se decide por el más cercano de los dos.
// (El frontend usa la misma regla para sugerirlo mientras se escribe el monto.)
function responsableDetraccion(montoCobrado: number, neto: number, detraccion: number): 'Cliente' | 'Empresa' {
  return montoCobrado >= neto + detraccion / 2 ? 'Empresa' : 'Cliente';
}

// Campos escalares (sin items) que van directo a la tabla.
function toData(dto: Partial<CreateFacturaDto>) {
  const { fecha, fechaVencimiento, monto, igv, items, serviciosVR, tipo, tipoDocCodigo, motivo, ...rest } = dto;
  const data: any = { ...rest };
  if (tipo !== undefined) {
    data.tipo = tipo;
    data.tipoDocCodigo = tipoDocCodigo || TIPO_COD[tipo] || '01';
  } else if (tipoDocCodigo !== undefined) {
    data.tipoDocCodigo = tipoDocCodigo;
  }
  if (rest.viajesCodigos !== undefined) data.viajesCodigos = codigosViaje(rest.viajesCodigos);
  if (fecha) data.fecha = new Date(fecha);
  if (fechaVencimiento !== undefined) data.fechaVencimiento = fechaVencimiento ? new Date(fechaVencimiento) : null;
  if (monto !== undefined) {
    data.monto = monto;
    data.igv = igv !== undefined ? igv : Math.round(monto * 0.18 * 100) / 100;
  } else if (igv !== undefined) {
    data.igv = igv;
  }
  return data;
}

// Códigos de viaje limpios: en mayúsculas, sin vacíos ni repetidos.
function codigosViaje(codigos?: string[]): string[] {
  return [...new Set((codigos ?? []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))];
}

function itemsCreate(items?: ItemDto[]) {
  return (items ?? []).map((it, i) => ({
    descripcion: it.descripcion, cantidad: it.cantidad ?? 1, valorUnitario: it.valorUnitario,
    afectacion: it.afectacion ?? '10', unidad: it.unidad ?? 'ZZ', orden: i,
  }));
}

function serviciosVRCreate(servicios?: ServicioVRDto[]) {
  return (servicios ?? []).map((s, i) => ({
    detalle: s.detalle ?? '', valor: s.valor, ambito: s.ambito ?? '',
    ruta: s.ruta ?? '', destino: s.destino ?? '', puerto: s.puerto ?? '', zona: s.zona ?? '',
    tipoCarga: s.tipoCarga ?? '', pesoTM: s.pesoTM ?? 0, orden: i,
  }));
}

// Lo que se incluye al leer una factura: sus líneas y el desglose del valor referencial.
// Numeración descendente (el correlativo va con ceros a la izquierda, así que el orden
// de texto coincide con el numérico). Los borradores (correlativo vacío) se suben al inicio.
const ORDEN_COMPROBANTES: Prisma.FacturaOrderByWithRelationInput[] = [
  { correlativo: 'desc' },
  { serie: 'asc' },
  { createdAt: 'desc' },
];

export const FACTURA_INCLUDE = {
  items: { orderBy: { orden: 'asc' as const } },
  serviciosVR: { orderBy: { orden: 'asc' as const } },
  // Solo metadatos de los comprobantes de pago (el archivo se descarga aparte).
  comprobantesPago: { select: { id: true, nombre: true, mime: true, tipo: true, createdAt: true }, orderBy: { createdAt: 'asc' as const } },
  abonos: { orderBy: [{ fecha: 'asc' as const }, { createdAt: 'asc' as const }] },
};

@Injectable()
export class FacturasService {
  constructor(private prisma: PrismaService, private almacen: AlmacenService) {}
  // La lista no lleva el XML ni el CDR de cada comprobante: pesan y la respuesta crecía con cada
  // emisión. Se entregan aparte al descargarlos (GET :id/xml).
  // Con periodo, por fecha de emisión.
  async findAll(sedeId: string, periodo?: { desde?: string; hasta?: string } | null) {
    const where = { sedeId, ...(periodo ? { fecha: filtroDia(periodo) } : {}) };
    const fs = await this.prisma.factura.findMany({ where, orderBy: ORDEN_COMPROBANTES, include: FACTURA_INCLUDE, omit: { xml: true, cdr: true } });
    return [...fs.filter((f) => !f.correlativo), ...fs.filter((f) => f.correlativo)];
  }
  async findOne(sedeId: string, id: string) {
    const f = await this.prisma.factura.findFirst({ where: { id, sedeId }, include: FACTURA_INCLUDE });
    if (!f) throw new NotFoundException('Factura no encontrada');
    return f;
  }
  create(sedeId: string, dto: CreateFacturaDto) {
    const data = toData(dto);
    return this.prisma.factura.create({
      data: {
        ...data, sedeId, serie: dto.serie ?? '',
        items: { create: itemsCreate(dto.items) },
        serviciosVR: { create: serviciosVRCreate(dto.serviciosVR) },
      },
      include: FACTURA_INCLUDE,
    });
  }
  async update(sedeId: string, id: string, dto: UpdateFacturaDto) {
    await this.findOne(sedeId, id);
    if (dto.items) {
      await this.prisma.facturaItem.deleteMany({ where: { facturaId: id } });
      await this.prisma.facturaItem.createMany({ data: itemsCreate(dto.items).map((it) => ({ ...it, facturaId: id })) });
    }
    // El desglose se reemplaza completo cuando viene en el cuerpo (incluso vacío:
    // así se puede volver a un valor referencial único desde la pantalla de edición).
    if (dto.serviciosVR) {
      await this.prisma.facturaServicioVR.deleteMany({ where: { facturaId: id } });
      await this.prisma.facturaServicioVR.createMany({ data: serviciosVRCreate(dto.serviciosVR).map((s) => ({ ...s, facturaId: id })) });
    }
    await this.prisma.factura.update({ where: { id }, data: toData(dto) });
    return this.findOne(sedeId, id);
  }
  // Solo se borra un borrador que nunca se envió a MiFact. Uno enviado ya existe en SUNAT: se
  // anula con comunicación de baja o nota de crédito, nunca se borra del sistema.
  async remove(sedeId: string, id: string) {
    const f = await this.findOne(sedeId, id);
    if (f.correlativo || f.estadoDocumento) {
      throw new BadRequestException(`${f.serie}-${f.correlativo || ''} ya se envió a SUNAT: no se puede eliminar. Anúlalo (baja o nota de crédito).`);
    }
    const adjuntos = await this.prisma.facturaComprobantePago.findMany({ where: { facturaId: id, archivoClave: { not: null } }, select: { archivoClave: true } });
    await this.prisma.factura.delete({ where: { id } });
    await this.almacen.borrar(adjuntos.map((a) => a.archivoClave)); // la cascada de la base no llega al almacenamiento
    return { ok: true };
  }

  // --- Cobranzas ---
  async registrarPago(sedeId: string, id: string, dto: PagoDto) {
    const f = await this.findOne(sedeId, id);
    const data: any = {};
    if (dto.pagada) {
      // Registra lo cobrado como un abono que cancela la factura (por defecto, lo que falta del neto).
      const { neto } = this.cuentas(f);
      const cobradoPrevio = r2(f.abonos.reduce((s: number, a: any) => s + a.monto, 0));
      const monto = dto.montoCobrado !== undefined ? r2(dto.montoCobrado - cobradoPrevio) : r2(neto - cobradoPrevio);
      return this.agregarAbono(sedeId, id, {
        fecha: dto.fechaPago || new Date().toISOString().slice(0, 10), monto: Math.max(monto, 0.01), nota: dto.notaPago, cerrar: true,
        detraccionResponsable: dto.detraccionResponsable,
      });
    }
    // Volver a pendiente: se conservan los abonos (lo cobrado a cuenta sigue contando).
    Object.assign(data, { pagada: false });
    // Si el depósito de la detracción ya está registrado, se conserva quién lo hizo.
    if (!f.detraccionNumero) data.detraccionResponsable = '';
    await this.prisma.factura.update({ where: { id }, data });
    return this.findOne(sedeId, id);
  }

  private cuentas(f: any) {
    const total = f.total || f.monto + f.igv;
    const detraccion = f.sujetoDetraccion ? f.montoDetraccion || 0 : 0;
    return { total, detraccion, neto: r2(total - detraccion) };
  }

  // Lo cobrado = suma de los abonos; la fecha y nota de pago son las del último.
  private async recalcularCobro(id: string, extra: Record<string, any> = {}) {
    const abonos = await this.prisma.facturaAbono.findMany({ where: { facturaId: id }, orderBy: [{ fecha: 'asc' }, { createdAt: 'asc' }] });
    const ultimo = abonos[abonos.length - 1];
    await this.prisma.factura.update({
      where: { id },
      data: {
        montoCobrado: r2(abonos.reduce((s, a) => s + a.monto, 0)),
        fechaPago: ultimo ? ultimo.fecha : null,
        notaPago: ultimo ? ultimo.nota : '',
        ...extra,
      },
    });
  }

  // Pago completo o a cuenta. Con "cerrar" la factura queda pagada; si no, sigue por cobrar con su saldo.
  async agregarAbono(sedeId: string, id: string, dto: AbonoDto) {
    const f = await this.findOne(sedeId, id);
    if (!f.correlativo || !['102', '103'].includes(f.estadoDocumento)) throw new BadRequestException('Solo se registran pagos de comprobantes aceptados por SUNAT.');
    if (f.pagada) throw new BadRequestException('La factura ya está pagada. Márcala como pendiente para registrar otro pago.');
    await this.prisma.facturaAbono.create({ data: { facturaId: id, fecha: new Date(dto.fecha), monto: r2(dto.monto), nota: dto.nota?.trim() ?? '' } });
    const extra: Record<string, any> = {};
    if (dto.cerrar) {
      extra.pagada = true;
      if (f.sujetoDetraccion) {
        const { neto, detraccion } = this.cuentas(f);
        const cobrado = r2(f.abonos.reduce((s: number, a: any) => s + a.monto, 0) + dto.monto);
        extra.detraccionResponsable = dto.detraccionResponsable || responsableDetraccion(cobrado, neto, detraccion);
      }
    }
    await this.recalcularCobro(id, extra);
    return this.findOne(sedeId, id);
  }

  // Quitar un abono reabre la factura (vuelve a por cobrar con el saldo que corresponda).
  async quitarAbono(sedeId: string, id: string, abonoId: string) {
    const f = await this.findOne(sedeId, id);
    const a = await this.prisma.facturaAbono.findFirst({ where: { id: abonoId, facturaId: id } });
    if (!a) throw new NotFoundException('Pago no encontrado');
    await this.prisma.facturaAbono.delete({ where: { id: abonoId } });
    await this.recalcularCobro(id, { pagada: false, ...(f.detraccionNumero ? {} : { detraccionResponsable: '' }) });
    return this.findOne(sedeId, id);
  }

  // Registra (o quita) el depósito de la detracción y/o a quién le corresponde hacerlo.
  async registrarDetraccion(sedeId: string, id: string, dto: DetraccionDto) {
    const f = await this.findOne(sedeId, id);
    if (!f.sujetoDetraccion) throw new BadRequestException('Este comprobante no está sujeto a detracción.');
    const data: any = {};
    if (dto.responsable !== undefined) data.detraccionResponsable = dto.responsable;
    if (dto.numero !== undefined) {
      const numero = dto.numero.trim();
      if (numero) {
        if (!dto.fecha) throw new BadRequestException('Indica la fecha del depósito de la detracción.');
        if (!(Number(dto.monto) > 0)) throw new BadRequestException('Indica el monto depositado (mayor a 0).');
        Object.assign(data, { detraccionNumero: numero, detraccionFecha: new Date(dto.fecha), detraccionMonto: r2(Number(dto.monto)) });
      } else {
        Object.assign(data, { detraccionNumero: '', detraccionFecha: null, detraccionMonto: 0 });
      }
    }
    if (!Object.keys(data).length) throw new BadRequestException('No hay nada que actualizar.');
    await this.prisma.factura.update({ where: { id }, data });
    return this.findOne(sedeId, id);
  }
  async agregarComprobantePago(sedeId: string, id: string, dto: ComprobantePagoDto) {
    await this.findOne(sedeId, id);
    const archivo = Buffer.from(dto.base64, 'base64');
    if (!archivo.length) throw new BadRequestException('El archivo está vacío.');
    if (archivo.length > 10 * 1024 * 1024) throw new BadRequestException('El archivo supera 10 MB.');
    const tipo = dto.tipo === 'documento' ? 'documento' : 'pago';
    if (tipo === 'pago' && !MIME_PAGO.includes(dto.mime)) throw new BadRequestException('El comprobante de pago debe ser JPG, PNG o PDF.');
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      const g = await guardar('facturas/adjuntos', archivo, dto.mime);
      await this.prisma.facturaComprobantePago.create({ data: { facturaId: id, archivo: g.datos ?? Buffer.alloc(0), archivoClave: g.clave, nombre: dto.nombre || (tipo === 'documento' ? 'documento' : 'comprobante'), mime: dto.mime, tipo } });
    });
    return this.findOne(sedeId, id);
  }
  async descargarComprobantePago(sedeId: string, id: string, cid: string) {
    await this.findOne(sedeId, id);
    const c = await this.prisma.facturaComprobantePago.findFirst({ where: { id: cid, facturaId: id } });
    if (!c) throw new NotFoundException('Comprobante no encontrado');
    const archivo = (await this.almacen.leer(c.archivoClave, c.archivo)) ?? Buffer.alloc(0);
    return { nombre: c.nombre, mime: c.mime, base64: archivo.toString('base64') };
  }
  async quitarComprobantePago(sedeId: string, id: string, cid: string) {
    await this.findOne(sedeId, id);
    const c = await this.prisma.facturaComprobantePago.findFirst({ where: { id: cid, facturaId: id }, select: { archivoClave: true } });
    await this.prisma.facturaComprobantePago.deleteMany({ where: { id: cid, facturaId: id } });
    await this.almacen.borrar([c?.archivoClave]);
    return this.findOne(sedeId, id);
  }
}
