import { Controller, Get, Post, Body } from '@nestjs/common';
import { ValorReferencialService } from './valor-referencial.service';
import { ValorRefDto } from './facturacion-electronica.dto';

@Controller('facturacion/tarifas')
export class TarifasController {
  constructor(private readonly vr: ValorReferencialService) {}
  @Get('meta') meta() { return this.vr.meta(); }
  @Post('valor-referencial') calcular(@Body() dto: ValorRefDto) { return this.vr.calcular(dto as any); }
}
