import { Module } from '@nestjs/common';
import { FacturacionElectronicaModule } from '../facturacion-electronica/facturacion-electronica.module';
import { GuiasService } from './guias.service';
import { GuiasController } from './guias.controller';

@Module({ imports: [FacturacionElectronicaModule], controllers: [GuiasController], providers: [GuiasService] })
export class GuiasModule {}
