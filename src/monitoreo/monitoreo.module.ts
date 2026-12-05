import { Module, Injectable, Controller, Post, Body, HttpCode } from '@nestjs/common';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles, CurrentUser, JwtUser } from '../common/decorators';
import { alerta } from '../common/alertas';

// Errores de JavaScript del navegador: el frontend los envía aquí para que queden como alerta en
// los logs (de otro modo se pierden, porque no pasan por el servidor).
class ErrorClienteDto {
  @IsString() @IsNotEmpty() @MaxLength(500) mensaje: string;
  @IsString() @IsOptional() @MaxLength(4000) detalle?: string; // pila del error
  @IsString() @IsOptional() @MaxLength(300) ruta?: string; // pantalla donde ocurrió
}

// Tope por usuario para que un error que se repite en bucle no llene los logs.
export const MAX_ERRORES_POR_MINUTO = 10;

@Injectable()
export class MonitoreoService {
  private readonly conteo = new Map<string, { desde: number; n: number }>();

  registrarErrorCliente(u: JwtUser, dto: ErrorClienteDto, ahora = Date.now()): boolean {
    const c = this.conteo.get(u.id);
    if (!c || ahora - c.desde >= 60_000) this.conteo.set(u.id, { desde: ahora, n: 1 });
    else if (++c.n > MAX_ERRORES_POR_MINUTO) return false;
    alerta('FRONTEND', dto.mensaje, { ruta: dto.ruta, sede: u.sedeCodigo, rol: u.rol, usuario: u.id, detalle: dto.detalle });
    return true;
  }
}

@Roles('Administrador', 'Operador', 'Mecánico', 'Conductor', 'Contable')
@Controller('monitoreo')
class MonitoreoController {
  constructor(private readonly service: MonitoreoService) {}
  @Post('errores') @HttpCode(204) registrar(@CurrentUser() u: JwtUser, @Body() dto: ErrorClienteDto) { this.service.registrarErrorCliente(u, dto); }
}

@Module({ controllers: [MonitoreoController], providers: [MonitoreoService] })
export class MonitoreoModule {}
