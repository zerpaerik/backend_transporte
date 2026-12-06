import { Module } from '@nestjs/common';
import { FacturacionElectronicaModule } from '../facturacion-electronica/facturacion-electronica.module';
import { FacturasService } from './facturas.service';
import { EmisionService } from './emision.service';
import { FacturasController } from './facturas.controller';

@Module({ imports: [FacturacionElectronicaModule], controllers: [FacturasController], providers: [FacturasService, EmisionService] })
export class FacturasModule {}
