import { Module, Injectable, NotFoundException, Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { IsIn, IsInt, IsOptional, IsString, Min, IsNotEmpty, IsDateString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';

class CreateVehiculoDto {
  @IsString() @IsNotEmpty() placa: string;
  @IsIn(['Tracto', 'Carreta']) tipo: string;
  @IsString() @IsNotEmpty() marca: string;
  @IsString() @IsOptional() modelo?: string;
  @IsInt() anio: number;
  @IsInt() @Min(0) @IsOptional() kilometraje?: number;
  @IsIn(['Operativo', 'En taller', 'Inactivo']) @IsOptional() estado?: string;
  @IsString() @IsOptional() constanciaTuc?: string; // certificado/TUC para la GRE
}
class UpdateVehiculoDto extends PartialType(CreateVehiculoDto) {}

class DocumentoDto {
  @IsString() @IsNotEmpty() tipo: string;
  @IsString() @IsOptional() numero?: string;
  @IsDateString() vencimiento: string;
  @IsString() @IsOptional() archivoBase64?: string;
  @IsString() @IsOptional() archivoNombre?: string;
  @IsString() @IsOptional() archivoMime?: string;
}
class RenovarDocumentoDto extends PartialType(DocumentoDto) {}

const DOC_SELECT = { id: true, tipo: true, numero: true, vencimiento: true, archivoNombre: true, archivoMime: true };

function mapDoc(dto: DocumentoDto | RenovarDocumentoDto) {
  const base: any = {};
  if (dto.tipo !== undefined) base.tipo = dto.tipo;
  if (dto.numero !== undefined) base.numero = dto.numero;
  if (dto.vencimiento) base.vencimiento = new Date(dto.vencimiento);
  if (dto.archivoBase64) {
    base.archivo = Buffer.from(dto.archivoBase64, 'base64');
    base.archivoNombre = dto.archivoNombre ?? 'documento.pdf';
    base.archivoMime = dto.archivoMime ?? 'application/pdf';
  }
  return base;
}

class FotoDto {
  @IsString() @IsNotEmpty() fotoBase64: string;
  @IsString() @IsOptional() fotoMime?: string;
}

// La foto no viaja en las respuestas (se repetía en cada carga de la lista): solo se indica si
// existe y la imagen se descarga aparte con GET :id/foto. fotoMime se guarda y se borra siempre
// junto con la foto, así que basta para saber si hay una sin leer los bytes.
const SIN_FOTO = { foto: true } as const;
function mapFoto(row: any) {
  if (!row) return row;
  const { foto: _f, fotoMime, ...rest } = row;
  return { ...rest, tieneFoto: !!fotoMime };
}

@Injectable()
class VehiculosService {
  constructor(private prisma: PrismaService) {}
  async findAll(sedeId: string) {
    const vs = await this.prisma.vehiculo.findMany({ where: { sedeId }, orderBy: { createdAt: 'desc' }, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    return vs.map(mapFoto);
  }
  async findOne(sedeId: string, id: string) {
    const v = await this.prisma.vehiculo.findFirst({ where: { id, sedeId }, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    if (!v) throw new NotFoundException('Vehículo no encontrado');
    return mapFoto(v);
  }
  async create(sedeId: string, dto: CreateVehiculoDto) { return mapFoto(await this.prisma.vehiculo.create({ data: { ...dto, sedeId } as any, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO })); }
  async update(sedeId: string, id: string, dto: UpdateVehiculoDto) { await this.findOne(sedeId, id); return mapFoto(await this.prisma.vehiculo.update({ where: { id }, data: dto, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO })); }
  async remove(sedeId: string, id: string) { await this.findOne(sedeId, id); return mapFoto(await this.prisma.vehiculo.delete({ where: { id }, omit: SIN_FOTO })); }
  async foto(sedeId: string, id: string) {
    const v = await this.prisma.vehiculo.findFirst({ where: { id, sedeId }, select: { foto: true, fotoMime: true } });
    if (!v) throw new NotFoundException('Vehículo no encontrado');
    if (!v.foto) throw new NotFoundException('Este vehículo no tiene foto');
    return { mime: v.fotoMime || 'image/jpeg', base64: Buffer.from(v.foto).toString('base64') };
  }
  async setFoto(sedeId: string, id: string, dto: FotoDto) {
    await this.findOne(sedeId, id);
    await this.prisma.vehiculo.update({ where: { id }, data: { foto: Buffer.from(dto.fotoBase64, 'base64'), fotoMime: dto.fotoMime ?? 'image/jpeg' } });
    return this.findOne(sedeId, id);
  }
  async removeFoto(sedeId: string, id: string) {
    await this.findOne(sedeId, id);
    await this.prisma.vehiculo.update({ where: { id }, data: { foto: null, fotoMime: null } });
    return this.findOne(sedeId, id);
  }

  // --- Documentos ---
  async addDoc(sedeId: string, id: string, dto: DocumentoDto) {
    await this.findOne(sedeId, id);
    await this.prisma.documentoVehiculo.create({ data: { vehiculoId: id, tipo: dto.tipo, numero: dto.numero ?? '', vencimiento: new Date(dto.vencimiento), ...(dto.archivoBase64 ? { archivo: Buffer.from(dto.archivoBase64, 'base64'), archivoNombre: dto.archivoNombre ?? 'documento.pdf', archivoMime: dto.archivoMime ?? 'application/pdf' } : {}) } });
    return this.findOne(sedeId, id);
  }
  async renovarDoc(sedeId: string, id: string, docId: string, dto: RenovarDocumentoDto) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { id, sedeId } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoVehiculo.update({ where: { id: docId }, data: mapDoc(dto) });
    return this.findOne(sedeId, id);
  }
  async removeDoc(sedeId: string, id: string, docId: string) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { id, sedeId } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoVehiculo.delete({ where: { id: docId } });
    return this.findOne(sedeId, id);
  }
  async archivo(sedeId: string, docId: string) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { sedeId } } });
    if (!doc || !doc.archivo) throw new NotFoundException('Este documento no tiene archivo adjunto');
    return { nombre: doc.archivoNombre ?? 'documento.pdf', mime: doc.archivoMime ?? 'application/pdf', base64: Buffer.from(doc.archivo).toString('base64') };
  }
}

@Controller('vehiculos')
class VehiculosController {
  constructor(private readonly service: VehiculosService) {}
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get() findAll(@CurrentUser() u: JwtUser) { return this.service.findAll(u.sedeId); }
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id') findOne(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.findOne(u.sedeId, id); }
  @Post() create(@CurrentUser() u: JwtUser, @Body() dto: CreateVehiculoDto) { return this.service.create(u.sedeId, dto); }
  @Patch(':id') update(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: UpdateVehiculoDto) { return this.service.update(u.sedeId, id, dto); }
  @Roles('Administrador') @Delete(':id') remove(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.remove(u.sedeId, id); }

  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id/foto') foto(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.foto(u.sedeId, id); }
  @Patch(':id/foto') setFoto(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: FotoDto) { return this.service.setFoto(u.sedeId, id, dto); }
  @Delete(':id/foto') removeFoto(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.removeFoto(u.sedeId, id); }

  @Post(':id/documentos') addDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: DocumentoDto) { return this.service.addDoc(u.sedeId, id, dto); }
  @Patch(':id/documentos/:docId') renovarDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('docId') docId: string, @Body() dto: RenovarDocumentoDto) { return this.service.renovarDoc(u.sedeId, id, docId, dto); }
  @Delete(':id/documentos/:docId') removeDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('docId') docId: string) { return this.service.removeDoc(u.sedeId, id, docId); }
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id/documentos/:docId/archivo') archivo(@CurrentUser() u: JwtUser, @Param('docId') docId: string) { return this.service.archivo(u.sedeId, docId); }
}

@Module({ controllers: [VehiculosController], providers: [VehiculosService] })
export class VehiculosModule {}
