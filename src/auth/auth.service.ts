import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { JwtUser } from '../common/decorators';
import { LoginAttemptsService } from './login-attempts.service';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private intentos: LoginAttemptsService,
  ) {}

  async login(dto: LoginDto) {
    // Cuenta bloqueada por intentos fallidos: se rechaza antes de revisar la contraseña.
    this.intentos.verificar(dto.email);

    const sede = await this.prisma.sede.findFirst({ where: { OR: [{ id: dto.sedeId }, { codigo: dto.sedeId }], activa: true } });
    if (!sede) throw new UnauthorizedException('Sede inválida o inactiva.');

    const user = await this.prisma.usuario.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user) {
      this.intentos.registrarFallo(dto.email);
      throw new UnauthorizedException('Correo o contraseña incorrectos.');
    }
    if (!user.activo) throw new UnauthorizedException('El usuario está inactivo.');

    const ok = await bcrypt.compare(dto.password, user.password);
    if (!ok) {
      this.intentos.registrarFallo(dto.email);
      throw new UnauthorizedException('Correo o contraseña incorrectos.');
    }
    this.intentos.limpiar(dto.email);

    const payload = {
      sub: user.id, email: user.email, nombre: user.nombre, rol: user.rol,
      sedeId: sede.id, sedeCodigo: sede.codigo, sedeNombre: sede.nombre,
    };
    const access_token = await this.jwt.signAsync(payload);

    return {
      access_token,
      user: {
        id: user.id, nombre: user.nombre, email: user.email, rol: user.rol, activo: user.activo,
        sede: { id: sede.id, codigo: sede.codigo, nombre: sede.nombre, ruc: sede.ruc },
      },
    };
  }

  // Re-emite el token para otra sede sin volver a pedir credenciales (cambio de sede en caliente).
  async cambiarSede(current: JwtUser, sedeId: string) {
    const sede = await this.prisma.sede.findFirst({ where: { OR: [{ id: sedeId }, { codigo: sedeId }], activa: true } });
    if (!sede) throw new UnauthorizedException('Sede inválida o inactiva.');

    const user = await this.prisma.usuario.findUnique({ where: { id: current.id } });
    if (!user || !user.activo) throw new UnauthorizedException('El usuario está inactivo.');

    const payload = {
      sub: user.id, email: user.email, nombre: user.nombre, rol: user.rol,
      sedeId: sede.id, sedeCodigo: sede.codigo, sedeNombre: sede.nombre,
    };
    const access_token = await this.jwt.signAsync(payload);

    return {
      access_token,
      user: {
        id: user.id, nombre: user.nombre, email: user.email, rol: user.rol, activo: user.activo,
        sede: { id: sede.id, codigo: sede.codigo, nombre: sede.nombre, ruc: sede.ruc },
      },
    };
  }
}
