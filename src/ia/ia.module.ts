import { Module, Injectable, Inject, Optional, Controller, Get, Post, Patch, Param, Body, Query, ForbiddenException, NotFoundException, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { alerta } from '../common/alertas';
import { crearProveedorIa, ErrorIa, type ProveedorIa } from './gemini.proveedor';
import { DOCUMENTOS_IA, TIPOS_DOCUMENTO_IA, type CamposIa, type TipoDocumentoIa } from './documentos';

// Lectura de documentos con IA (piloto): la IA propone campos para un formulario y la persona los
// revisa y guarda. Si la IA no está configurada o falla, la pantalla sigue funcionando a mano.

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
    const porTipo = TIPOS_DOCUMENTO_IA.map((tipo) => {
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
