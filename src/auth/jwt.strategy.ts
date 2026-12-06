import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtUser } from '../common/decorators';
import { jwtSecret } from './jwt-secret';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret(),
    });
  }

  async validate(payload: any): Promise<JwtUser> {
    return {
      id: payload.sub, email: payload.email, nombre: payload.nombre, rol: payload.rol,
      sedeId: payload.sedeId, sedeCodigo: payload.sedeCodigo, sedeNombre: payload.sedeNombre,
    };
  }
}
