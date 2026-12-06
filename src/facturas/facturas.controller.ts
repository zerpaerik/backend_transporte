import { Controller, Get, Post, Patch, Delete, Param, Body, Query } from '@nestjs/common';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { rangoDe } from '../common/rango-fechas';
import { CreateFacturaDto, UpdateFacturaDto, AnularDto, CorreoDto, PagoDto, AbonoDto, DetraccionDto, ComprobantePagoDto } from './facturas.dto';
import { FacturasService } from './facturas.service';
import { EmisionService } from './emision.service';

@Controller('facturas')
export class FacturasController {
  constructor(private readonly service: FacturasService, private readonly emision: EmisionService) {}
  // Consulta y cobranza: mismos roles que Cobranzas y Detracciones en el menú. El Contable solo
  // consulta los comprobantes y registra su cobro; no los crea, edita, emite ni anula.
  @Roles('Administrador', 'Operador', 'Contable') @Get() findAll(@CurrentUser() u: JwtUser, @Query('desde') desde?: string, @Query('hasta') hasta?: string) { return this.service.findAll(u.sedeId, rangoDe(desde, hasta)); }
  // Antes de ':id' para que Nest no lo tome como un id.
  @Roles('Administrador') @Get('revisar-numeracion') revisarNumeracion(@CurrentUser() u: JwtUser) { return this.emision.revisarNumeracion(u.sedeId); }
  @Roles('Administrador', 'Operador', 'Contable') @Get(':id') findOne(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.findOne(u.sedeId, id); }
  @Post() create(@CurrentUser() u: JwtUser, @Body() dto: CreateFacturaDto) { return this.service.create(u.sedeId, dto); }
  @Patch(':id') update(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: UpdateFacturaDto) { return this.service.update(u.sedeId, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.remove(u.sedeId, id); }
  // --- Facturación electrónica ---
  @Post(':id/emitir') emitir(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.emision.emitir(u.sedeId, id); }
  @Post(':id/estado') estado(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.emision.estado(u.sedeId, id); }
  @Get(':id/pdf') pdf(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.emision.pdf(u.sedeId, id); }
  @Get(':id/xml') xml(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.emision.xml(u.sedeId, id); }
  @Post(':id/anular') anular(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: AnularDto) { return this.emision.anular(u.sedeId, id, dto.motivo || ''); }
  @Post(':id/correo') correo(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: CorreoDto) { return this.emision.correo(u.sedeId, id, dto.correo); }
  // --- Cobranzas ---
  @Roles('Administrador', 'Operador', 'Contable') @Patch(':id/pago') pago(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: PagoDto) { return this.service.registrarPago(u.sedeId, id, dto); }
  @Roles('Administrador', 'Operador', 'Contable') @Post(':id/abonos') abono(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: AbonoDto) { return this.service.agregarAbono(u.sedeId, id, dto); }
  @Roles('Administrador', 'Operador', 'Contable') @Delete(':id/abonos/:aid') quitarAbono(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('aid') aid: string) { return this.service.quitarAbono(u.sedeId, id, aid); }
  @Roles('Administrador', 'Operador', 'Contable') @Patch(':id/detraccion') detraccion(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: DetraccionDto) { return this.service.registrarDetraccion(u.sedeId, id, dto); }
  @Roles('Administrador', 'Operador', 'Contable') @Post(':id/comprobantes-pago') subirComprobante(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ComprobantePagoDto) { return this.service.agregarComprobantePago(u.sedeId, id, dto); }
  @Roles('Administrador', 'Operador', 'Contable') @Get(':id/comprobantes-pago/:cid') bajarComprobante(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('cid') cid: string) { return this.service.descargarComprobantePago(u.sedeId, id, cid); }
  @Roles('Administrador', 'Operador', 'Contable') @Delete(':id/comprobantes-pago/:cid') quitarComprobante(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('cid') cid: string) { return this.service.quitarComprobantePago(u.sedeId, id, cid); }
}
