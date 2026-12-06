import { Module, Injectable, NotFoundException, Controller, Get, Post, Patch, Delete, Param, Body, Query } from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { IsDateString, IsIn, IsOptional, IsString, IsNotEmpty, IsNumber, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { idUnicoPorNombre } from '../common/nombres';
import { rangoDe, filtroDia, filtroMomento } from '../common/rango-fechas';
import { ComisionesModule, ComisionesService } from '../comisiones/comisiones.module';
import { AlmacenService } from '../almacen/almacen.module';

export class CreateViajeDto {
  @IsString() @IsNotEmpty({ message: 'La placa del tracto es obligatoria (agrega tractos en Flota).' }) placaTracto: string;
  @IsString() @IsOptional() carreta?: string;
  @IsString() @IsOptional() conductor?: string;
  @IsString() @IsNotEmpty({ message: 'El cliente es obligatorio.' }) cliente: string;
  @IsString() @IsOptional() clienteFactura?: string;
  @IsNumber() @Min(0) @IsOptional() tarifa?: number;
  @IsIn(['PEN', 'USD']) @IsOptional() moneda?: string; // moneda de la tarifa
  @IsString() @IsNotEmpty({ message: 'El tipo de operación es obligatorio.' }) operacion: string;
  // El contenedor es opcional: en importación se programa el viaje y se registra al recogerlo (editando).
  @IsString() @IsOptional() contenedor?: string;
  @IsString() @IsOptional() tamanio?: string;
  @IsString() @IsOptional() tipoCarga?: string;
  @IsString() @IsOptional() horaCita?: string;
  @IsDateString() @IsOptional() fechaViaje?: string;
  @IsDateString() @IsOptional() memo?: string;
  @IsString() @IsOptional() observacion?: string;
  @IsDateString() @IsOptional() fechaCliente?: string;
  @IsString() @IsOptional() horaCliente?: string;
  @IsString() @IsOptional() origen?: string;
  @IsString() @IsOptional() destino?: string;
  @IsString() @IsOptional() devolucion?: string;
  @IsString() @IsOptional() ubicacion?: string;
  @IsDateString() @IsOptional() fechaLimite?: string;
  @IsString() @IsOptional() estado?: string;
  @IsString() @IsOptional() nOrden?: string;
  @IsString() @IsOptional() greRemitente?: string;
  @IsString() @IsOptional() greTransporte?: string;
  @IsString() @IsOptional() factura?: string;
}
class UpdateViajeDto extends PartialType(CreateViajeDto) {}

function toData(dto: Partial<CreateViajeDto>) {
  const { fechaLimite, fechaCliente, fechaViaje, memo, ...rest } = dto;
  const data: any = { ...rest };
  if (fechaLimite !== undefined) data.fechaLimite = fechaLimite ? new Date(fechaLimite) : null;
  if (fechaCliente !== undefined) data.fechaCliente = fechaCliente ? new Date(fechaCliente) : null;
  if (fechaViaje !== undefined) data.fechaViaje = fechaViaje ? new Date(fechaViaje) : null;
  if (memo !== undefined) data.memo = memo ? new Date(memo) : null;
  return data;
}

// Adjunto único legado de la cita (reemplazado por citaArchivos): es binario y no se usa en las
// pantallas, así que no viaja en las respuestas de viajes.
const SIN_ADJUNTO_LEGADO = { citaArchivo: true } as const;

@Injectable()
export class ViajesService {
  constructor(private prisma: PrismaService, private comisiones: ComisionesService, private almacen: AlmacenService) {}

  // Un conductor solo ve sus propios viajes (se relacionan por su nombre). Con periodo, cuenta la
  // fecha del viaje o, si no se ingresó, el día en que se registró.
  findAll(sedeId: string, soloConductor?: string, periodo?: { desde?: string; hasta?: string } | null) {
    return this.prisma.viaje.findMany({
      where: {
        sedeId,
        ...(soloConductor ? { conductor: soloConductor } : {}),
        ...(periodo ? { OR: [{ fechaViaje: filtroDia(periodo) }, { fechaViaje: null, createdAt: filtroMomento(periodo) }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      omit: SIN_ADJUNTO_LEGADO,
    });
  }
  async findOne(sedeId: string, id: string) {
    const v = await this.prisma.viaje.findFirst({ where: { id, sedeId }, omit: SIN_ADJUNTO_LEGADO });
    if (!v) throw new NotFoundException('Viaje no encontrado');
    return v;
  }
  async findByCodigo(sedeId: string, codigo: string) {
    const v = await this.prisma.viaje.findFirst({ where: { sedeId, codigo: codigo.trim().toUpperCase() }, omit: SIN_ADJUNTO_LEGADO });
    if (!v) throw new NotFoundException('No existe un viaje con ese código');
    return v;
  }

  private async nextCodigo(sedeId: string) {
    const last = await this.prisma.viaje.findFirst({ where: { sedeId, codigo: { startsWith: 'OP-' } }, orderBy: { codigo: 'desc' } });
    const n = last?.codigo ? (parseInt(last.codigo.replace('OP-', ''), 10) || 0) + 1 : 1;
    return 'OP-' + String(n).padStart(4, '0');
  }

  // Id del conductor o cliente registrado con ese nombre (vacío si es externo o el nombre es ambiguo).
  // La planilla busca los viajes del conductor por este id, no por cómo se escribió su nombre.
  private async conductorIdDe(sedeId: string, nombre?: string) {
    if (!nombre?.trim()) return '';
    return idUnicoPorNombre(await this.prisma.conductor.findMany({ where: { sedeId }, select: { id: true, nombre: true } }), nombre);
  }
  private async clienteIdDe(sedeId: string, nombre?: string) {
    if (!nombre?.trim()) return '';
    return idUnicoPorNombre(await this.prisma.cliente.findMany({ where: { sedeId }, select: { id: true, nombre: true } }), nombre);
  }

  async create(sedeId: string, dto: CreateViajeDto) {
    const codigo = await this.nextCodigo(sedeId);
    const cli = await this.prisma.cliente.findFirst({ where: { sedeId, nombre: dto.cliente } });
    const comisionChofer = await this.comisiones.montoPara(sedeId, dto.destino ?? '', dto.tipoCarga ?? '');
    const [conductorId, clienteId] = await Promise.all([this.conductorIdDe(sedeId, dto.conductor), this.clienteIdDe(sedeId, dto.cliente)]);
    return this.prisma.viaje.create({
      data: { ...toData(dto), sedeId, codigo, conductorId, clienteId, clienteRuc: cli?.ruc ?? '', clienteDireccion: cli?.direccion ?? '', comisionChofer, contenedor: dto.contenedor ?? '', origen: dto.origen ?? '', destino: dto.destino ?? '', devolucion: dto.devolucion ?? '' },
      omit: SIN_ADJUNTO_LEGADO,
    });
  }
  // Si cambia el destino o el tipo de carga se recalcula el bono del conductor (antes solo se
  // calculaba al crear: un viaje programado sin destino, o corregido después, quedaba con bono 0 y
  // la planilla no lo jalaba). Un bono ya pagado no se toca.
  async update(sedeId: string, id: string, dto: UpdateViajeDto) {
    const v = await this.findOne(sedeId, id);
    const data: any = toData(dto);
    if (dto.conductor !== undefined) data.conductorId = await this.conductorIdDe(sedeId, dto.conductor);
    if (dto.cliente !== undefined) data.clienteId = await this.clienteIdDe(sedeId, dto.cliente);
    if ((dto.destino !== undefined || dto.tipoCarga !== undefined) && !v.comisionPagada) {
      data.comisionChofer = await this.comisiones.montoPara(sedeId, dto.destino ?? v.destino, dto.tipoCarga ?? v.tipoCarga);
    }
    return this.prisma.viaje.update({ where: { id }, data, omit: SIN_ADJUNTO_LEGADO });
  }
  async remove(sedeId: string, id: string) {
    await this.findOne(sedeId, id);
    const adjuntos = await this.prisma.citaArchivo.findMany({ where: { viajeId: id, archivoClave: { not: null } }, select: { archivoClave: true } });
    const borrado = await this.prisma.viaje.delete({ where: { id }, omit: SIN_ADJUNTO_LEGADO });
    await this.almacen.borrar(adjuntos.map((a) => a.archivoClave)); // la cascada de la base no llega al almacenamiento
    return borrado;
  }
}

// Operaciones: los mismos roles que en el menú.
@Roles('Administrador', 'Operador')
@Controller('viajes')
class ViajesController {
  constructor(private readonly service: ViajesService) {}
  @Get() findAll(@CurrentUser() u: JwtUser, @Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.service.findAll(u.sedeId, u.rol === 'Conductor' ? u.nombre : undefined, rangoDe(desde, hasta));
  }
  @Get('codigo/:codigo') byCodigo(@CurrentUser() u: JwtUser, @Param('codigo') codigo: string) { return this.service.findByCodigo(u.sedeId, codigo); }
  @Get(':id') findOne(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.findOne(u.sedeId, id); }
  @Post() create(@CurrentUser() u: JwtUser, @Body() dto: CreateViajeDto) { return this.service.create(u.sedeId, dto); }
  @Patch(':id') update(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: UpdateViajeDto) { return this.service.update(u.sedeId, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.remove(u.sedeId, id); }
}

@Module({ imports: [ComisionesModule], controllers: [ViajesController], providers: [ViajesService], exports: [ViajesService] })
export class ViajesModule {}
