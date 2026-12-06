import { Controller, Get, Post, Patch, Delete, Body } from '@nestjs/common';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { UpdateEmisorDto, TokenDto, UrlDto, ProbarTokenDto, SetCorrelativoDto } from './facturacion-electronica.dto';
import { EmisorService } from './emisor.service';

@Roles('Administrador')
@Controller('emisor')
export class EmisorController {
  constructor(private readonly service: EmisorService) {}
  @Get() get(@CurrentUser() u: JwtUser) { return this.service.get(u.sedeId); }
  @Patch() update(@CurrentUser() u: JwtUser, @Body() dto: UpdateEmisorDto) { return this.service.update(u.sedeId, dto); }
  @Patch('correlativo') setCorrelativo(@CurrentUser() u: JwtUser, @Body() dto: SetCorrelativoDto) { return this.service.setCorrelativo(u.sedeId, dto.tipoDoc, dto.desde); }
  // Token de producción de MiFact de la empresa en sesión.
  @Patch('token') setToken(@CurrentUser() u: JwtUser, @Body() dto: TokenDto) { return this.service.setToken(u.sedeId, dto.token); }
  @Delete('token') quitarToken(@CurrentUser() u: JwtUser) { return this.service.quitarToken(u.sedeId); }
  // URL de producción del servicio de MiFact de la empresa en sesión (vacía = la del servidor).
  @Patch('url') setUrl(@CurrentUser() u: JwtUser, @Body() dto: UrlDto) { return this.service.setUrl(u.sedeId, dto.url); }
  @Delete('url') quitarUrl(@CurrentUser() u: JwtUser) { return this.service.quitarUrl(u.sedeId); }
  @Post('token/probar') probarToken(@CurrentUser() u: JwtUser, @Body() dto: ProbarTokenDto) { return this.service.probarToken(u.sedeId, dto.token); }
}
