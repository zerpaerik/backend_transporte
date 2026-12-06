import { Module, Injectable, NotFoundException, Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { IsIn, IsInt, IsOptional, IsString, Min, IsNotEmpty, IsDateString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { AlmacenService, type Guardar } from '../almacen/almacen.module';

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
  return base;
}

// Archivo adjunto de un documento: va al almacenamiento si está configurado; si no, a la base.
async function adjuntoDoc(guardar: Guardar, dto: DocumentoDto | RenovarDocumentoDto) {
  if (!dto.archivoBase64) return {};
  const archivoMime = dto.archivoMime ?? 'application/pdf';
  const g = await guardar('vehiculos/documentos', Buffer.from(dto.archivoBase64, 'base64'), archivoMime);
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
class VehiculosService {
  constructor(private prisma: PrismaService, private almacen: AlmacenService) {}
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
  async remove(sedeId: string, id: string) {
    const v = await this.prisma.vehiculo.findFirst({ where: { id, sedeId }, select: { fotoClave: true, documentos: { select: { archivoClave: true } } } });
    if (!v) throw new NotFoundException('Vehículo no encontrado');
    const borrado = mapFoto(await this.prisma.vehiculo.delete({ where: { id }, omit: SIN_FOTO }));
    // La base borra sus documentos en cascada; los archivos en el almacenamiento se borran aquí.
    await this.almacen.borrar([v.fotoClave, ...v.documentos.map((d) => d.archivoClave)]);
    return borrado;
  }
  async foto(sedeId: string, id: string) {
    const v = await this.prisma.vehiculo.findFirst({ where: { id, sedeId }, select: { foto: true, fotoClave: true, fotoMime: true } });
    if (!v) throw new NotFoundException('Vehículo no encontrado');
    const foto = await this.almacen.leer(v.fotoClave, v.foto);
    if (!foto) throw new NotFoundException('Este vehículo no tiene foto');
    return { mime: v.fotoMime || 'image/jpeg', base64: foto.toString('base64') };
  }
  async setFoto(sedeId: string, id: string, dto: FotoDto) {
    const anterior = await this.claveFoto(sedeId, id);
    const fotoMime = dto.fotoMime ?? 'image/jpeg';
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      const g = await guardar('vehiculos/fotos', Buffer.from(dto.fotoBase64, 'base64'), fotoMime);
      await this.prisma.vehiculo.update({ where: { id }, data: { foto: g.datos, fotoClave: g.clave, fotoMime } });
    });
    await this.almacen.borrar([anterior]); // la foto reemplazada ya no la usa nadie
    return this.findOne(sedeId, id);
  }
  async removeFoto(sedeId: string, id: string) {
    const anterior = await this.claveFoto(sedeId, id);
    await this.prisma.vehiculo.update({ where: { id }, data: { foto: null, fotoClave: null, fotoMime: null } });
    await this.almacen.borrar([anterior]);
    return this.findOne(sedeId, id);
  }
  // Comprueba que el vehículo sea de la sede y devuelve la clave de su foto en el almacenamiento.
  private async claveFoto(sedeId: string, id: string) {
    const v = await this.prisma.vehiculo.findFirst({ where: { id, sedeId }, select: { fotoClave: true } });
    if (!v) throw new NotFoundException('Vehículo no encontrado');
    return v.fotoClave;
  }

  // --- Documentos ---
  async addDoc(sedeId: string, id: string, dto: DocumentoDto) {
    await this.findOne(sedeId, id);
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      await this.prisma.documentoVehiculo.create({ data: { vehiculoId: id, tipo: dto.tipo, numero: dto.numero ?? '', vencimiento: new Date(dto.vencimiento), ...(await adjuntoDoc(guardar, dto)) } });
    });
    return this.findOne(sedeId, id);
  }
  async renovarDoc(sedeId: string, id: string, docId: string, dto: RenovarDocumentoDto) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { id, sedeId } }, select: { archivoClave: true } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.almacen.conArchivos(sedeId, async (guardar) => {
      await this.prisma.documentoVehiculo.update({ where: { id: docId }, data: { ...mapDoc(dto), ...(await adjuntoDoc(guardar, dto)) } });
    });
    if (dto.archivoBase64) await this.almacen.borrar([doc.archivoClave]); // el archivo anterior quedó reemplazado
    return this.findOne(sedeId, id);
  }
  async removeDoc(sedeId: string, id: string, docId: string) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { id, sedeId } }, select: { archivoClave: true } });
    if (!doc) throw new NotFoundException('Documento no encontrado');
    await this.prisma.documentoVehiculo.delete({ where: { id: docId } });
    await this.almacen.borrar([doc.archivoClave]);
    return this.findOne(sedeId, id);
  }
  async archivo(sedeId: string, docId: string) {
    const doc = await this.prisma.documentoVehiculo.findFirst({ where: { id: docId, vehiculo: { sedeId } } });
    const archivo = doc && (await this.almacen.leer(doc.archivoClave, doc.archivo));
    if (!doc || !archivo) throw new NotFoundException('Este documento no tiene archivo adjunto');
    return { nombre: doc.archivoNombre ?? 'documento.pdf', mime: doc.archivoMime ?? 'application/pdf', base64: archivo.toString('base64') };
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
