import { Module, Injectable, NotFoundException, Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsNotEmpty, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { AlmacenService, type Guardar } from '../almacen/almacen.module';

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
  return base;
}

// Archivo adjunto de un documento: va al almacenamiento si está configurado; si no, a la base.
async function adjuntoDoc(guardar: Guardar, dto: DocumentoDto | RenovarDocumentoDto) {
  if (!dto.archivoBase64) return {};
  const archivoMime = dto.archivoMime ?? 'application/pdf';
  const g = await guardar('conductores/documentos', Buffer.from(dto.archivoBase64, 'base64'), archivoMime);
  return { archivo: g.datos, archivoClave: g.clave, archivoNombre: dto.archivoNombre ?? 'documento.pdf', archivoMime };
}

class FotoDto {
  @IsString() @IsNotEmpty() fotoBase64: string;
  @IsString() @IsOptional() fotoMime?: string;
}

// La foto no viaja en las respuestas (se repetía en cada carga de la lista): solo se indica si
// existe y la imagen se descarga aparte con GET :id/foto. fotoMime se guarda y se borra siempre
// junto con la foto, así que basta para saber si hay una sin leer los bytes. Tampoco viaja la
// clave de la foto en el almacenamiento de archivos.
const SIN_FOTO = { foto: true, fotoClave: true } as const;
function mapFoto(row: any) {
  if (!row) return row;
  const { foto: _f, fotoClave: _c, fotoMime, ...rest } = row;
  return { ...rest, tieneFoto: !!fotoMime };
}

@Injectable()
class ConductoresService {
  constructor(private prisma: PrismaService, private almacen: AlmacenService) {}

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
    const c = await this.prisma.conductor.findFirst({ where: { id, sedeId }, select: { foto: true, fotoClave: true, fotoMime: true } });
    if (!c) throw new NotFoundException('Conductor no encontrado');
    const foto = await this.almacen.leer(c.fotoClave, c.foto);
    if (!foto) throw new NotFoundException('Este conductor no tiene foto');
    return { mime: c.fotoMime || 'image/jpeg', base64: foto.toString('base64') };
  }
  async create(sedeId: string, dto: CreateConductorDto) {
    const { documentos, ...rest } = dto;
    return this.almacen.conArchivos(sedeId, async (guardar) => {
      // Uno a uno: si falla una subida, las anteriores se borran antes de responder.
      const docs: Prisma.DocumentoConductorCreateWithoutConductorInput[] = [];
      for (const d of documentos ?? []) docs.push({ tipo: d.tipo, numero: d.numero ?? '', vencimiento: new Date(d.vencimiento), ...(await adjuntoDoc(guardar, d)) });
      const c = await this.prisma.conductor.create({
        data: { ...rest, sedeId, categoria: rest.categoria ?? '', telefono: rest.telefono ?? '', documentos: { create: docs } },
        include: { documentos: { select: DOC_SELECT } },
        omit: SIN_FOTO,
      });
      return mapFoto(c);
    });
  }
  async update(sedeId: string, id: string, dto: UpdateConductorDto) {
    await this.findOne(sedeId, id);
    const { documentos, ...rest } = dto;
    const c = await this.prisma.conductor.update({ where: { id }, data: rest, include: { documentos: { select: DOC_SELECT } }, omit: SIN_FOTO });
    return mapFoto(c);
  }
  async setFoto(sedeId: string, id: string, dto: FotoDto) {
    const anterior = await this.claveFoto(sedeId, id);
    const fotoMime = dto.fotoMime ?? 'image/jpeg';
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      const g = await guardar('conductores/fotos', Buffer.from(dto.fotoBase64, 'base64'), fotoMime);
      await this.prisma.conductor.update({ where: { id }, data: { foto: g.datos, fotoClave: g.clave, fotoMime } });
    });
    await this.almacen.borrar([anterior]); // la foto reemplazada ya no la usa nadie
    return this.findOne(sedeId, id);
  }
  async removeFoto(sedeId: string, id: string) {
    const anterior = await this.claveFoto(sedeId, id);
    await this.prisma.conductor.update({ where: { id }, data: { foto: null, fotoClave: null, fotoMime: null } });
    await this.almacen.borrar([anterior]);
    return this.findOne(sedeId, id);
  }
  // Comprueba que el conductor sea de la sede y devuelve la clave de su foto en el almacenamiento.
  private async claveFoto(sedeId: string, id: string) {
    const c = await this.prisma.conductor.findFirst({ where: { id, sedeId }, select: { fotoClave: true } });
    if (!c) throw new NotFoundException('Conductor no encontrado');
    return c.fotoClave;
  }
  async remove(sedeId: string, id: string) {
    const c = await this.prisma.conductor.findFirst({ where: { id, sedeId }, select: { fotoClave: true, documentos: { select: { archivoClave: true } } } });
    if (!c) throw new NotFoundException('Conductor no encontrado');
    const borrado = mapFoto(await this.prisma.conductor.delete({ where: { id }, omit: SIN_FOTO }));
    // La base borra sus documentos en cascada; los archivos en el almacenamiento se borran aquí.
    await this.almacen.borrar([c.fotoClave, ...c.documentos.map((d) => d.archivoClave)]);
    return borrado;
  }

  // --- Documentos ---
  async addDoc(sedeId: string, id: string, dto: DocumentoDto) {
    await this.findOne(sedeId, id);
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      await this.prisma.documentoConductor.create({ data: { conductorId: id, tipo: dto.tipo, numero: dto.numero ?? '', vencimiento: new Date(dto.vencimiento), ...(await adjuntoDoc(guardar, dto)) } });
    });
    return this.findOne(sedeId, id);
  }
  async renovarDoc(sedeId: string, id: string, docId: string, dto: RenovarDocumentoDto) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { id, sedeId } }, select: { archivoClave: true } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      await this.prisma.documentoConductor.update({ where: { id: docId }, data: { ...mapDoc(dto), ...(await adjuntoDoc(guardar, dto)) } });
    });
    if (dto.archivoBase64) await this.almacen.borrar([doc.archivoClave]); // el archivo anterior quedó reemplazado
    return this.findOne(sedeId, id);
  }
  async removeDoc(sedeId: string, id: string, docId: string) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { id, sedeId } }, select: { archivoClave: true } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoConductor.delete({ where: { id: docId } });
    await this.almacen.borrar([doc.archivoClave]);
    return this.findOne(sedeId, id);
  }
  async archivo(sedeId: string, docId: string) {
    const doc = await this.prisma.documentoConductor.findFirst({ where: { id: docId, conductor: { sedeId } } });
    const archivo = doc && (await this.almacen.leer(doc.archivoClave, doc.archivo));
    if (!doc || !archivo) throw new NotFoundException('Este documento no tiene archivo adjunto');
    return { nombre: doc.archivoNombre ?? 'documento.pdf', mime: doc.archivoMime ?? 'application/pdf', base64: archivo.toString('base64') };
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
