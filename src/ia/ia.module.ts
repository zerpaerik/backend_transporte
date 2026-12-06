import { Module, Injectable, Inject, Optional, Controller, Get, Post, Patch, Param, Body, Query, ForbiddenException, NotFoundException, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { alerta } from '../common/alertas';
import { crearProveedorIa, ErrorIa, type ProveedorIa } from './gemini.proveedor';
import { DOCUMENTOS_IA, TIPOS_DOCUMENTO_IA, type CamposIa, type TipoDocumentoIa } from './documentos';
import {
  INSTRUCCIONES_RECHAZO, ROLES_RECHAZO, TIPO_RECHAZO, claveRechazo, esquemaRechazo, normalizarExplicacion,
  rechazoDe, resumenFactura, resumenGuia, textoRechazo, type DocumentoRechazo, type ExplicacionRechazo,
} from './rechazos';
import {
  INSTRUCCIONES_COTIZACION, MAX_MENSAJE, OPERACIONES_BASE, ROLES_COTIZACION, TIPO_COTIZACION, correosDelMensaje,
  esquemaCotizacion, normalizarCotizacion, rucsDelMensaje, textoCotizacion, type PropuestaCotizacion,
} from './cotizacion';
import { ESQUEMA_PREGUNTA, INSTRUCCIONES_PREGUNTA, MAX_PREGUNTA, TIPO_PREGUNTA, normalizarPregunta, type Interpretacion } from './preguntas';
import { NOTAS_GRE } from '../guias/notas-gre';

// IA en los formularios: lee documentos y propone campos que la persona revisa y guarda, explica
// rechazos de SUNAT o MiFact, ordena en servicios el pedido de un cliente para cotizarlo e interpreta
// preguntas del dashboard. Si la IA no está configurada o falla, todo sigue funcionando a mano.

export const PROVEEDOR_IA = 'PROVEEDOR_IA';
const MIMES_IA = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export const MAX_BYTES_IA = 10 * 1024 * 1024;
export const MAX_LECTURAS_POR_HORA = 30; // por usuario: cuida la cuota gratuita ante un uso en bucle

class LeerDocumentoDto {
  @IsIn(TIPOS_DOCUMENTO_IA) tipo: TipoDocumentoIa;
  @IsIn(MIMES_IA, { message: 'La IA lee archivos PDF, JPG, PNG o WEBP.' }) mime: string;
  @IsString() @IsNotEmpty() base64: string;
  @IsString() @IsOptional() @MaxLength(64) entidadId?: string; // factura, conductor o vehículo
}

class ExplicarRechazoDto {
  @IsIn(['factura', 'guia']) documento: DocumentoRechazo;
  @IsString() @IsNotEmpty() @MaxLength(64) id: string; // el texto del rechazo se toma de la base, no del navegador
}

class RedactarCotizacionDto {
  @IsString() @IsNotEmpty({ message: 'Pega el mensaje del cliente.' })
  @MaxLength(MAX_MENSAJE, { message: `El mensaje es muy largo: pega solo el pedido (hasta ${MAX_MENSAJE} caracteres).` }) mensaje: string;
  @IsString() @IsOptional() @MaxLength(64) cotizacionId?: string; // al editar una cotización existente
}

class PreguntaDto {
  @IsString() @IsNotEmpty({ message: 'Escribe tu pregunta.' })
  @MaxLength(MAX_PREGUNTA, { message: `La pregunta es muy larga (hasta ${MAX_PREGUNTA} caracteres).` }) pregunta: string;
}

class ResultadoDto {
  @IsIn(['aceptada', 'descartada']) estado: 'aceptada' | 'descartada';
  @IsObject() @IsOptional() aplicados?: Record<string, unknown>; // lo que la IA llenó en el formulario
  @IsObject() @IsOptional() final?: Record<string, unknown>; // lo que se guardó en esos campos
}

const hoyPeru = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });

// Solo valores simples y cortos (el detalle va a la base de datos).
function limpiarCampos(o?: Record<string, unknown>): CamposIa {
  const out: CamposIa = {};
  for (const [k, v] of Object.entries(o ?? {}).slice(0, 20)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k.slice(0, 40)] = v;
    else if (typeof v === 'string') out[k.slice(0, 40)] = v.slice(0, 200);
  }
  return out;
}

// Un campo no se corrigió si quedó igual (sin importar mayúsculas, espacios ni "1133" vs 1133.00).
export function mismoValor(a: unknown, b: unknown): boolean {
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : NaN);
  const na = num(a), nb = num(b);
  if (!isNaN(na) && !isNaN(nb)) return Math.abs(na - nb) < 0.005;
  const txt = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return txt(a) === txt(b);
}

const AVISOS: Record<string, string> = {
  apagada: 'La lectura con IA no está configurada. Completa los datos a mano.',
  cuota: 'La IA alcanzó su límite de uso por ahora. Completa los datos a mano o inténtalo más tarde.',
  rechazo: 'La IA no pudo procesar este archivo. Completa los datos a mano.',
  otro: 'La IA no está disponible en este momento. Completa los datos a mano.',
  vacio: 'La IA no encontró datos legibles en el documento. Complétalos a mano.',
};

const AVISOS_RECHAZO: Record<string, string> = {
  apagada: 'La explicación con IA no está configurada. Revisa el mensaje de SUNAT o MiFact.',
  cuota: 'La IA alcanzó su límite de uso por ahora. Inténtalo más tarde o revisa el mensaje con el contador.',
  otro: 'La IA no está disponible en este momento. Revisa el mensaje de SUNAT o MiFact.',
  vacio: 'La IA no pudo explicar este mensaje. Revísalo con el contador.',
};

const AVISOS_COTIZACION: Record<string, string> = {
  apagada: 'La redacción con IA no está configurada. Completa la cotización a mano.',
  cuota: 'La IA alcanzó su límite de uso por ahora. Completa la cotización a mano o inténtalo más tarde.',
  otro: 'La IA no está disponible en este momento. Completa la cotización a mano.',
  vacio: 'La IA no encontró en el mensaje un pedido de transporte. Completa la cotización a mano.',
};

const AVISOS_PREGUNTA: Record<string, string> = {
  apagada: 'Las preguntas con IA no están configuradas.',
  cuota: 'La IA alcanzó su límite de uso por ahora. Inténtalo más tarde.',
  otro: 'La IA no está disponible en este momento. Inténtalo más tarde.',
  otra: 'Por ahora puedo responder cuánto nos deben (en total o por cliente), cuánto se facturó, cuántos viajes se hicieron, el gasto en combustible y qué documentos vencen.',
};

// Cliente del catálogo reconocido en el mensaje por su RUC o su correo (sin IA).
export type ClienteDelMensaje = { nombre: string; ruc: string; direccion: string } | null;

// Tipos que se miden: los documentos que lee la IA, las explicaciones de rechazos, las cotizaciones y
// las preguntas del dashboard.
const TIPOS_IA = [...TIPOS_DOCUMENTO_IA, TIPO_RECHAZO, TIPO_COTIZACION, TIPO_PREGUNTA];

// Solo lo necesario para explicar un rechazo (sin XML, CDR ni archivos).
const SELECT_FACTURA = {
  id: true, tipo: true, serie: true, tipoDocCodigo: true, fecha: true, ruc: true, direccion: true, moneda: true,
  tipoCambio: true, gravado: true, igv: true, total: true, formaPago: true, fechaVencimiento: true,
  sujetoDetraccion: true, porcDetraccion: true, codDetraccion: true, ctaDetraccion: true, montoDetraccion: true,
  valorReferencial: true, ubigeoOrigen: true, ubigeoDestino: true, origen: true, destino: true, detalleViaje: true,
  guia: true, guiaTransportista: true, docRefSerie: true, docRefCorrelativo: true, codTipNc: true,
  estadoDocumento: true, sunatDescripcion: true, sunatResponsecode: true, _count: { select: { items: true } },
} as const;
const SELECT_GUIA = {
  id: true, serie: true, tipoGur: true, fechaEmision: true, fechaTraslado: true, partidaDir: true, partidaUbigeo: true,
  llegadaDir: true, llegadaUbigeo: true, remitenteRuc: true, remitenteRazon: true, destinatarioRuc: true,
  destinatarioRazon: true, conductorNombre: true, conductorDni: true, conductorLicencia: true, placaTracto: true,
  tucTracto: true, placaCarreta: true, tucCarreta: true, pesoBruto: true, unidad: true, docRefTipo: true,
  docRefNumero: true, pagadorFlete: true, terceroRuc: true, itemsJson: true, estadoDocumento: true, sunatDescripcion: true,
} as const;

@Injectable()
export class IaService {
  private readonly usos = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PROVEEDOR_IA) private readonly proveedor: ProveedorIa | null,
  ) {}

  estado() {
    return { habilitada: !!this.proveedor, proveedor: this.proveedor?.nombre ?? '', modelo: this.proveedor?.modelo ?? '' };
  }

  private controlarUso(usuarioId: string, ahora: number) {
    const recientes = (this.usos.get(usuarioId) ?? []).filter((t) => ahora - t < 3_600_000);
    if (recientes.length >= MAX_LECTURAS_POR_HORA) {
      throw new HttpException('Llegaste al límite de lecturas con IA por hora. Completa los datos a mano.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recientes.push(ahora);
    this.usos.set(usuarioId, recientes);
  }

  /** Lee el documento y devuelve los campos propuestos. Un fallo de la IA no es error: trae un aviso. */
  async leer(u: JwtUser, dto: LeerDocumentoDto, ahora = Date.now()): Promise<{ id: string; campos: CamposIa; aviso: string }> {
    const def = DOCUMENTOS_IA[dto.tipo];
    if (!def.roles.includes(u.rol)) throw new ForbiddenException('No tienes permisos para este módulo.');
    if (Math.floor((dto.base64.length * 3) / 4) > MAX_BYTES_IA) throw new BadRequestException('El archivo supera 10 MB: la IA no puede leerlo.');
    if (!this.proveedor) return { id: '', campos: {}, aviso: AVISOS.apagada };
    this.controlarUso(u.id, ahora);

    const inicio = Date.now();
    let datos: Record<string, unknown>;
    let modelo: string;
    try {
      ({ datos, modelo } = await this.proveedor.leer({ instrucciones: def.instrucciones, esquema: def.esquema, archivo: { mime: dto.mime, base64: dto.base64 } }));
    } catch (e) {
      const err = e instanceof ErrorIa ? e : new ErrorIa((e as Error)?.message || 'Error inesperado de la IA.', 'servicio');
      alerta('IA_ERROR', err.message, { motivo: err.motivo, status: err.status || undefined, tipo: dto.tipo, sede: u.sedeCodigo });
      return { id: '', campos: {}, aviso: AVISOS[err.motivo] ?? AVISOS.otro };
    }

    const campos = def.normalizar(datos, hoyPeru());
    const registro = await this.prisma.iaSugerencia.create({
      data: {
        sedeId: u.sedeId, usuarioId: u.id, tipo: dto.tipo, entidadId: dto.entidadId ?? '',
        proveedor: this.proveedor.nombre, modelo, propuesta: campos, duracionMs: Date.now() - inicio,
      },
    });
    return { id: registro.id, campos, aviso: Object.keys(campos).length ? '' : AVISOS.vacio };
  }

  /**
   * Explica en lenguaje sencillo el rechazo u observación de un comprobante o guía y qué dato corregir.
   * La misma explicación se reutiliza mientras el mensaje no cambie (no gasta cuota de nuevo). Lo que
   * la persona responda a "¿Te sirvió?" se registra como aceptada (sí) o descartada (no).
   */
  async explicarRechazo(u: JwtUser, dto: ExplicarRechazoDto, ahora = Date.now()): Promise<{ id: string; explicacion: ExplicacionRechazo | null; aviso: string }> {
    if (!ROLES_RECHAZO.includes(u.rol)) throw new ForbiddenException('No tienes permisos para este módulo.');
    const doc = dto.documento === 'factura'
      ? await this.prisma.factura.findFirst({ where: { id: dto.id, sedeId: u.sedeId }, select: SELECT_FACTURA })
      : await this.prisma.guiaTransportista.findFirst({ where: { id: dto.id, sedeId: u.sedeId }, select: SELECT_GUIA });
    if (!doc) throw new NotFoundException(dto.documento === 'factura' ? 'Comprobante no encontrado' : 'Guía no encontrada');
    const rechazo = rechazoDe(doc, dto.documento === 'guia' ? NOTAS_GRE : []);
    if (!rechazo) throw new BadRequestException('Este documento no tiene un rechazo ni observaciones de SUNAT o MiFact que explicar.');
    if (!this.proveedor) return { id: '', explicacion: null, aviso: AVISOS_RECHAZO.apagada };

    const clave = claveRechazo(rechazo);
    const previa = await this.prisma.iaSugerencia.findFirst({
      where: { sedeId: u.sedeId, tipo: TIPO_RECHAZO, entidadId: doc.id }, orderBy: { createdAt: 'desc' },
    });
    const guardada = previa?.propuesta as (ExplicacionRechazo & { clave?: string }) | null | undefined;
    if (previa && guardada?.clave === clave) {
      const { resumen, causa, campo, pasos } = guardada;
      return { id: previa.id, explicacion: { resumen, causa, campo, pasos }, aviso: '' };
    }
    this.controlarUso(u.id, ahora);

    const inicio = Date.now();
    let datos: Record<string, unknown>;
    let modelo: string;
    try {
      const resumen = dto.documento === 'factura' ? resumenFactura(doc, hoyPeru()) : resumenGuia(doc, hoyPeru());
      ({ datos, modelo } = await this.proveedor.leer({
        instrucciones: INSTRUCCIONES_RECHAZO, esquema: esquemaRechazo(dto.documento), texto: textoRechazo(dto.documento, rechazo, resumen),
      }));
    } catch (e) {
      const err = e instanceof ErrorIa ? e : new ErrorIa((e as Error)?.message || 'Error inesperado de la IA.', 'servicio');
      alerta('IA_ERROR', err.message, { motivo: err.motivo, status: err.status || undefined, tipo: TIPO_RECHAZO, sede: u.sedeCodigo });
      return { id: '', explicacion: null, aviso: AVISOS_RECHAZO[err.motivo] ?? AVISOS_RECHAZO.otro };
    }

    const explicacion = normalizarExplicacion(datos, dto.documento);
    if (!explicacion.resumen) return { id: '', explicacion: null, aviso: AVISOS_RECHAZO.vacio };
    const registro = await this.prisma.iaSugerencia.create({
      data: {
        sedeId: u.sedeId, usuarioId: u.id, tipo: TIPO_RECHAZO, entidadId: doc.id,
        proveedor: this.proveedor.nombre, modelo, propuesta: { ...explicacion, clave }, duracionMs: Date.now() - inicio,
      },
    });
    return { id: registro.id, explicacion, aviso: '' };
  }

  /**
   * Ordena en servicios el pedido que el cliente mandó por correo o WhatsApp. A la IA solo va el mensaje
   * con los datos personales ocultos y la lista de operaciones de la empresa; nunca propone precios.
   * El cliente se reconoce aparte, en el catálogo, por el RUC o el correo escritos en el mensaje.
   */
  async redactarCotizacion(
    u: JwtUser, dto: RedactarCotizacionDto, ahora = Date.now(),
  ): Promise<{ id: string; propuesta: PropuestaCotizacion | null; cliente: ClienteDelMensaje; aviso: string }> {
    if (!ROLES_COTIZACION.includes(u.rol)) throw new ForbiddenException('No tienes permisos para este módulo.');
    const mensaje = dto.mensaje.trim();
    if (!mensaje) throw new BadRequestException('Pega el mensaje del cliente.');
    const cliente = await this.clienteDelMensaje(u.sedeId, mensaje);
    if (!this.proveedor) return { id: '', propuesta: null, cliente, aviso: AVISOS_COTIZACION.apagada };
    this.controlarUso(u.id, ahora);

    const tipos = await this.prisma.tipoOperacion.findMany({ where: { sedeId: u.sedeId, activo: true }, select: { nombre: true }, orderBy: { nombre: 'asc' } });
    const operaciones = tipos.length ? [...new Set(tipos.map((t) => t.nombre.trim()).filter(Boolean))] : OPERACIONES_BASE;
    const inicio = Date.now();
    let datos: Record<string, unknown>;
    let modelo: string;
    try {
      ({ datos, modelo } = await this.proveedor.leer({ instrucciones: INSTRUCCIONES_COTIZACION, esquema: esquemaCotizacion(operaciones), texto: textoCotizacion(mensaje) }));
    } catch (e) {
      const err = e instanceof ErrorIa ? e : new ErrorIa((e as Error)?.message || 'Error inesperado de la IA.', 'servicio');
      alerta('IA_ERROR', err.message, { motivo: err.motivo, status: err.status || undefined, tipo: TIPO_COTIZACION, sede: u.sedeCodigo });
      return { id: '', propuesta: null, cliente, aviso: AVISOS_COTIZACION[err.motivo] ?? AVISOS_COTIZACION.otro };
    }

    const propuesta = normalizarCotizacion(datos, operaciones);
    if (!propuesta.servicios.length) return { id: '', propuesta: null, cliente, aviso: AVISOS_COTIZACION.vacio };
    // Se guarda lo que propuso la IA (no el mensaje del cliente).
    const registro = await this.prisma.iaSugerencia.create({
      data: {
        sedeId: u.sedeId, usuarioId: u.id, tipo: TIPO_COTIZACION, entidadId: dto.cotizacionId ?? '',
        proveedor: this.proveedor.nombre, modelo, propuesta, duracionMs: Date.now() - inicio,
      },
    });
    return { id: registro.id, propuesta, cliente, aviso: '' };
  }

  /**
   * Interpreta una pregunta del dashboard: a la IA va solo la pregunta y vuelve una consulta del catálogo
   * con sus parámetros (cliente, placa, periodo). La respuesta la calcula el sistema con las reglas de
   * cada pantalla, nunca la IA. Si la pregunta no es del catálogo, se dice qué se puede preguntar.
   * Lo que la persona responda a "¿Te sirvió?" se registra como aceptada (sí) o descartada (no).
   */
  async interpretarPregunta(u: JwtUser, dto: PreguntaDto, ahora = Date.now()): Promise<{ id: string; interpretacion: Interpretacion | null; aviso: string }> {
    const pregunta = dto.pregunta.replace(/\s+/g, ' ').trim();
    if (!pregunta) throw new BadRequestException('Escribe tu pregunta.');
    if (!this.proveedor) return { id: '', interpretacion: null, aviso: AVISOS_PREGUNTA.apagada };
    this.controlarUso(u.id, ahora);

    const inicio = Date.now();
    let datos: Record<string, unknown>;
    let modelo: string;
    try {
      ({ datos, modelo } = await this.proveedor.leer({ instrucciones: INSTRUCCIONES_PREGUNTA, esquema: ESQUEMA_PREGUNTA, texto: `Pregunta: ${pregunta}` }));
    } catch (e) {
      const err = e instanceof ErrorIa ? e : new ErrorIa((e as Error)?.message || 'Error inesperado de la IA.', 'servicio');
      alerta('IA_ERROR', err.message, { motivo: err.motivo, status: err.status || undefined, tipo: TIPO_PREGUNTA, sede: u.sedeCodigo });
      return { id: '', interpretacion: null, aviso: AVISOS_PREGUNTA[err.motivo] ?? AVISOS_PREGUNTA.otro };
    }

    const interpretacion = normalizarPregunta(datos, hoyPeru());
    const fuera = interpretacion.consulta === 'otra';
    // Se guarda la pregunta con su interpretación: muestra qué se pregunta y qué falta en el catálogo.
    // Una pregunta fuera del catálogo queda como descartada (no hubo respuesta que evaluar).
    const registro = await this.prisma.iaSugerencia.create({
      data: {
        sedeId: u.sedeId, usuarioId: u.id, tipo: TIPO_PREGUNTA, entidadId: '', proveedor: this.proveedor.nombre, modelo,
        propuesta: { pregunta, ...interpretacion }, duracionMs: Date.now() - inicio,
        ...(fuera ? { estado: 'descartada', resueltaEn: new Date() } : {}),
      },
    });
    return fuera ? { id: '', interpretacion: null, aviso: AVISOS_PREGUNTA.otra } : { id: registro.id, interpretacion, aviso: '' };
  }

  private async clienteDelMensaje(sedeId: string, mensaje: string): Promise<ClienteDelMensaje> {
    const rucs = rucsDelMensaje(mensaje);
    const correos = correosDelMensaje(mensaje);
    if (!rucs.length && !correos.length) return null;
    const clientes = await this.prisma.cliente.findMany({
      where: { sedeId, activo: true, OR: [...(rucs.length ? [{ ruc: { in: rucs } }] : []), ...(correos.length ? [{ email: { not: '' } }] : [])] },
      select: { nombre: true, ruc: true, email: true, direccion: true },
      orderBy: { nombre: 'asc' },
    });
    const c = clientes.find((x) => rucs.includes(x.ruc)) ?? clientes.find((x) => correos.includes(x.email.trim().toLowerCase()));
    return c ? { nombre: c.nombre, ruc: c.ruc, direccion: c.direccion } : null;
  }

  /** Lo que la persona hizo con la propuesta: cuántos campos llenados por la IA terminó cambiando. */
  async registrarResultado(u: JwtUser, id: string, dto: ResultadoDto) {
    const s = await this.prisma.iaSugerencia.findFirst({ where: { id, sedeId: u.sedeId } });
    if (!s) throw new NotFoundException('Lectura con IA no encontrada');
    if (s.estado !== 'propuesta') return { ok: true, camposAplicados: s.camposAplicados, camposCorregidos: s.camposCorregidos };
    const aplicados = limpiarCampos(dto.aplicados);
    const final = limpiarCampos(dto.final);
    const claves = Object.keys(aplicados);
    const corregidos = dto.estado === 'aceptada' ? claves.filter((k) => !mismoValor(aplicados[k], final[k])).length : null;
    await this.prisma.iaSugerencia.update({
      where: { id },
      data: { estado: dto.estado, aplicados, final, camposAplicados: claves.length, camposCorregidos: corregidos, resueltaEn: new Date() },
    });
    return { ok: true, camposAplicados: claves.length, camposCorregidos: corregidos };
  }

  /** Criterio del piloto: se corrige menos de 1 de cada 10 campos que llena la IA. */
  async metricas(sedeId: string, dias = 14) {
    const desde = new Date(Date.now() - dias * 86_400_000);
    const filas = await this.prisma.iaSugerencia.findMany({
      where: { sedeId, createdAt: { gte: desde } },
      select: { tipo: true, estado: true, camposAplicados: true, camposCorregidos: true },
    });
    const porTipo = TIPOS_IA.map((tipo) => {
      const xs = filas.filter((f) => f.tipo === tipo);
      const aceptadas = xs.filter((f) => f.estado === 'aceptada');
      const aplicados = aceptadas.reduce((s, f) => s + f.camposAplicados, 0);
      const corregidos = aceptadas.reduce((s, f) => s + (f.camposCorregidos ?? 0), 0);
      const porcentaje = aplicados ? Math.round((corregidos / aplicados) * 1000) / 10 : null;
      return {
        tipo, lecturas: xs.length, aceptadas: aceptadas.length,
        descartadas: xs.filter((f) => f.estado === 'descartada').length,
        sinResolver: xs.filter((f) => f.estado === 'propuesta').length,
        camposAplicados: aplicados, camposCorregidos: corregidos,
        porcentajeCorregido: porcentaje, cumpleMeta: porcentaje !== null && porcentaje < 10,
      };
    });
    return { dias, meta: 'menos de 1 de cada 10 campos corregidos', porTipo };
  }
}

@Roles('Administrador', 'Operador', 'Mecánico', 'Contable')
@Controller('ia')
class IaController {
  constructor(private readonly service: IaService) {}
  @Get('estado') estado() { return this.service.estado(); }
  @Post('leer-documento') leer(@CurrentUser() u: JwtUser, @Body() dto: LeerDocumentoDto) { return this.service.leer(u, dto); }
  @Post('explicar-rechazo') explicarRechazo(@CurrentUser() u: JwtUser, @Body() dto: ExplicarRechazoDto) { return this.service.explicarRechazo(u, dto); }
  @Post('pregunta') pregunta(@CurrentUser() u: JwtUser, @Body() dto: PreguntaDto) { return this.service.interpretarPregunta(u, dto); }
  @Post('redactar-cotizacion') redactarCotizacion(@CurrentUser() u: JwtUser, @Body() dto: RedactarCotizacionDto) { return this.service.redactarCotizacion(u, dto); }
  @Patch('sugerencias/:id') resultado(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ResultadoDto) { return this.service.registrarResultado(u, id, dto); }
  @Roles('Administrador') @Get('metricas') metricas(@CurrentUser() u: JwtUser, @Query('dias') dias?: string) {
    const n = Math.min(365, Math.max(1, parseInt(dias || '14', 10) || 14));
    return this.service.metricas(u.sedeId, n);
  }
}

@Module({
  controllers: [IaController],
  providers: [IaService, { provide: PROVEEDOR_IA, useFactory: () => crearProveedorIa() }],
})
export class IaModule {}
