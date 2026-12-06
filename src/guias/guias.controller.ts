import { Controller, Get, Post, Param, Body } from '@nestjs/common';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { GuiaInputDto, AnularGuiaDto } from './guias.dto';
import { GuiasService } from './guias.service';

// GRE del transportista: los mismos roles que en el menú (y Operaciones, desde donde también se emite).
@Roles('Administrador', 'Operador')
@Controller('gre')
export class GuiasController {
  constructor(private readonly service: GuiasService) {}
  @Get() listarTodas(@CurrentUser() u: JwtUser) { return this.service.listarTodas(u.sedeId); }
  @Get('viaje/:viajeId') listar(@CurrentUser() u: JwtUser, @Param('viajeId') viajeId: string) { return this.service.listar(u.sedeId, viajeId); }
  @Get('viaje/:viajeId/datos') datos(@CurrentUser() u: JwtUser, @Param('viajeId') viajeId: string) { return this.service.datos(u.sedeId, viajeId); }
  @Post('viaje/:viajeId/preview') preview(@CurrentUser() u: JwtUser, @Param('viajeId') viajeId: string, @Body() dto: GuiaInputDto) { return this.service.preview(u.sedeId, viajeId, dto); }
  @Post('viaje/:viajeId/emitir') emitir(@CurrentUser() u: JwtUser, @Param('viajeId') viajeId: string, @Body() dto: GuiaInputDto) { return this.service.emitir(u.sedeId, viajeId, dto); }
  @Post(':id/estado') estado(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.estado(u.sedeId, id); }
  @Get(':id/pdf') pdf(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.service.pdf(u.sedeId, id); }
  @Post(':id/anular') anular(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: AnularGuiaDto) { return this.service.anular(u.sedeId, id, dto.motivo || ''); }
}
