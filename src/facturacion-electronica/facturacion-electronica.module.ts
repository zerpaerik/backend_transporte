import { Module } from '@nestjs/common';
import { MifactConfigService } from './mifact-config.service';
import { MifactClient } from './mifact.client';
import { CorrelativosService } from './correlativos.service';
import { MifactMapper } from './mifact.mapper';
import { GreClient } from './gre.client';
import { GreMapper } from './gre.mapper';
import { ValorReferencialService } from './valor-referencial.service';
import { EmisorService } from './emisor.service';
import { EmisorController } from './emisor.controller';
import { TarifasController } from './tarifas.controller';

@Module({
  controllers: [EmisorController, TarifasController],
  providers: [EmisorService, MifactConfigService, MifactClient, CorrelativosService, MifactMapper, GreClient, GreMapper, ValorReferencialService],
  exports: [MifactConfigService, MifactClient, CorrelativosService, MifactMapper, GreClient, GreMapper, ValorReferencialService],
})
export class FacturacionElectronicaModule {}
