import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { AlmacenModule } from './almacen/almacen.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { AppController } from './app.controller';
import { UsuariosModule } from './usuarios/usuarios.module';
import { VehiculosModule } from './vehiculos/vehiculos.module';
import { ConductoresModule } from './conductores/conductores.module';
import { OrdenesModule } from './ordenes/ordenes.module';
import { RepuestosModule } from './repuestos/repuestos.module';
import { NeumaticosModule } from './neumaticos/neumaticos.module';
import { ViajesModule } from './viajes/viajes.module';
import { FacturasModule } from './facturas/facturas.module';
import { FacturacionElectronicaModule } from './facturacion-electronica/facturacion-electronica.module';
import { GuiasModule } from './guias/guias.module';
import { CuentasBancariasModule } from './cuentas-bancarias/cuentas-bancarias.module';
import { EmpleadosModule } from './empleados/empleados.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { SedesModule } from './sedes/sedes.module';
import { TiposOperacionModule } from './tipos-operacion/tipos-operacion.module';
import { ClientesModule } from './clientes/clientes.module';
import { PuertosModule } from './puertos/puertos.module';
import { ComisionesModule } from './comisiones/comisiones.module';
import { PlanillasModule } from './planillas/planillas.module';
import { CombustibleModule } from './combustible/combustible.module';
import { ArchivosModule } from './archivos/archivos.module';
import { PeajesModule } from './peajes/peajes.module';
import { ProveedoresModule } from './proveedores/proveedores.module';
import { AgendaModule } from './agenda/agenda.module';
import { DevolucionesModule } from './devoluciones/devoluciones.module';
import { CotizacionesModule } from './cotizaciones/cotizaciones.module';
import { DetraccionesModule } from './detracciones/detracciones.module';
import { MonitoreoModule } from './monitoreo/monitoreo.module';
import { IaModule } from './ia/ia.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AlmacenModule,
    AuthModule,
    UsuariosModule,
    VehiculosModule,
    ConductoresModule,
    OrdenesModule,
    RepuestosModule,
    NeumaticosModule,
    ViajesModule,
    FacturasModule,
    FacturacionElectronicaModule,
    GuiasModule,
    CuentasBancariasModule,
    EmpleadosModule,
    DashboardModule,
    SedesModule,
    TiposOperacionModule,
    ClientesModule,
    PuertosModule,
    ComisionesModule,
    PlanillasModule,
    DevolucionesModule,
    CotizacionesModule,
    DetraccionesModule,
    CombustibleModule,
    ArchivosModule,
    PeajesModule,
    ProveedoresModule,
    AgendaModule,
    MonitoreoModule,
    IaModule,
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
