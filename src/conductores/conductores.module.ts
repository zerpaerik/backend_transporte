import { Module, Injectable, NotFoundException, Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsNotEmpty, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';

class DocumentoDto {
  @IsString() @IsNotEmpty() tipo: string;
  @IsString() @IsOptional() numero?: string;
  @IsDateString() vencimiento: string;
  @IsString() @IsOptional() archivoBase64?: string;
  @IsString() @IsOptional() archivoNombre?: string;
  @IsString() @IsOptional() archivoMime?: string;
}
class RenovarDocumentoDto extends PartialType(DocumentoDto) {}

class CreateConductorDto {
  @IsString() @IsNotEmpty() nombre: string;
  @IsString() @IsNotEmpty() licencia: string;
  @IsString() @IsOptional() dni?: string;
  @IsString() @IsOptional() categoria?: string;
  @IsString() @IsOptional() telefono?: string;
  @IsNumber() @Min(0) @IsOptional() descuentoMensual?: number;
  @IsArray() @ValidateNested({ each: true }) @Type(() => DocumentoDto) @IsOptional() documentos?: DocumentoDto[];
}
class UpdateConductorDto extends PartialType(CreateConductorDto) {}

// Campos que se devuelven de cada documento (SIN el binario del archivo).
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
class ConductoresService {
  constructor(private prisma: PrismaService) {}

  async findAll(sedeId: string) {
    const cs = await this.prisma.conductor.findMany({ where: { sedeId }, orderBy: { createdAt: 'desc' }, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    return cs.map(mapFoto);
  }
  async findOne(sedeId: string, id: string) {
    const c = await this.prisma.conductor.findFirst({ where: { id, sedeId }, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    if (!c) throw new NotFoundException('Conductor no encontrado');
    return mapFoto(c);
  }
  async foto(sedeId: string, id: string) {
    const c = await this.prisma.conductor.findFirst({ where: { id, sedeId }, select: { foto: true, fotoMime: true } });
    if (!c) throw new NotFoundException('Conductor no encontrado');
    if (!c.foto) throw new NotFoundException('Este conductor no tiene foto');
    return { mime: c.fotoMime || 'image/jpeg', base64: Buffer.from(c.foto).toString('base64') };
  }
  async create(sedeId: string, dto: CreateConductorDto) {
    const { documentos, ...rest } = dto;
    const c = await this.prisma.conductor.create({
      data: { ...rest, sedeId, categoria: rest.categoria ?? '', telefono: rest.telefono ?? '', documentos: { create: (documentos ?? []).map((d) => ({ tipo: d.tipo, numero: d.numero ?? '', vencimiento: new Date(d.vencimiento), ...(d.archivoBase64 ? { archivo: Buffer.from(d.archivoBase64, 'base64'), archivoNombre: d.archivoNombre ?? 'documento.pdf', archivoMime: d.archivoMime ?? 'application/pdf' } : {}) })) } },
      include: { documentos: { select: DOC_SELECT } },
      omit: SIN_FOTO,
    });
    return mapFoto(c);
  }
  async update(sedeId: string, id: string, dto: UpdateConductorDto) {
    await this.findOne(sedeId, id);
    const { documentos, ...rest } = dto;
    const c = await this.prisma.conductor.update({ where: { id }, data: rest, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    return mapFoto(c);
  }
  async setFoto(sedeId: string, id: string, dto: FotoDto) {
    await this.findOne(sedeId, id);
    await this.prisma.conductor.update({ where: { id }, data: { foto: Buffer.from(dto.fotoBase64, 'base64'), fotoMime: dto.fotoMime ?? 'image/jpeg' } });
    return this.findOne(sedeId, id);
  }
  async removeFoto(sedeId: string, id: string) {
    await this.findOne(sedeId, id);
    await this.prisma.conductor.update({ where: { id }, data: { foto: null, fotoMime: null } });
    return this.findOne(sedeId, id);
  }
  async remove(sedeId: string, id: string) { await this.findOne(sedeId, id); return mapFoto(await this.prisma.conductor.delete({ where: { id }, omit: SIN_FOTO })); }

  // --- Documentos ---
  async addDoc(sedeId: string, id: string, dto: DocumentoDto) {
    await this.findOne(sedeId, id);
    await this.prisma.documentoConductor.create({ data: { conductorId: id, tipo: dto.tipo, numero: dto.numero ?? '', vencimiento: new Date(dto.vencimiento), ...(dto.archivoBase64 ? { archivo: Buffer.from(dto.archivoBase64, 'base64'), archivoNombre: dto.archivoNombre ?? 'documento.pdf', archivoMime: dto.archivoMime ?? 'application/pdf' } : {}) } });
    return this.findOne(sedeId, id);
  }
  async renovarDoc(sedeId: string, id: string, docId: string, dto: RenovarDocumentoDto) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { id, sedeId } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoConductor.update({ where: { id: docId }, data: mapDoc(dto) });
    return this.findOne(sedeId, id);
  }
  async removeDoc(sedeId: string, id: string, docId: string) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { id, sedeId } } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoConductor.delete({ where: { id: docId } });
    return this.findOne(sedeId, id);
  }
  async archivo(sedeId: string, docId: string) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { sedeId } } });
    if (!doc || !doc.archivo) throw new NotFoundException('Este documento no tiene archivo adjunto');
    return { nombre: doc.archivoNombre ?? 'documento.pdf', mime: doc.archivoMime ?? 'application/pdf', base64: Buffer.from(doc.archivo).toString('base64') };
  }
}

@Controller('conductores')
class ConductoresController {
  constructor(private readonly service: ConductoresService) {}
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get() findAll(@CurrentUser() u: JwtUser) { return this.service.findAll(u.sedeId); }
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id') findOne(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.findOne(u.sedeId, id); }
  @Post() create(@CurrentUser() u: JwtUser, @Body() dto: CreateConductorDto) { return this.service.create(u.sedeId, dto); }
  @Patch(':id') update(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: UpdateConductorDto) { return this.service.update(u.sedeId, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.remove(u.sedeId, id); }

  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id/foto') foto(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.foto(u.sedeId, id); }
  @Patch(':id/foto') setFoto(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: FotoDto) { return this.service.setFoto(u.sedeId, id, dto); }
  @Delete(':id/foto') removeFoto(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.removeFoto(u.sedeId, id); }

  @Post(':id/documentos') addDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: DocumentoDto) { return this.service.addDoc(u.sedeId, id, dto); }
  @Patch(':id/documentos/:docId') renovarDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('docId') docId: string, @Body() dto: RenovarDocumentoDto) { return this.service.renovarDoc(u.sedeId, id, docId, dto); }
  @Delete(':id/documentos/:docId') removeDoc(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('docId') docId: string) { return this.service.removeDoc(u.sedeId, id, docId); }
  @Roles('Administrador', 'Operador', 'Mecánico', 'Conductor') @Get(':id/documentos/:docId/archivo') archivo(@CurrentUser() u: JwtUser, @Param('docId') docId: string) { return this.service.archivo(u.sedeId, docId); }
}

@Module({ controllers: [ConductoresController], providers: [ConductoresService] })
export class ConductoresModule {}
