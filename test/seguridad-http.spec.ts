import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMetadataStorage } from 'class-validator';
import { capturarLogs } from './utils';
import { AppModule } from '../src/app.module';
import { esRutaConArchivos } from '../src/common/http-security';

capturarLogs();

// class-transformer guarda el tipo de los arreglos anidados (@Type) en su almacenamiento interno.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { defaultMetadataStorage } = require('class-transformer/cjs/storage');

function tieneBase64(cls: any, vistos = new Set<any>()): boolean {
  if (typeof cls !== 'function' || vistos.has(cls)) return false;
  vistos.add(cls);
  const props = [...new Set(getMetadataStorage().getTargetValidationMetadatas(cls, '', true, false).map((m) => m.propertyName))];
  return props.some((p) => /base64/i.test(p) || tieneBase64(defaultMetadataStorage.findTypeMetadata(cls, p)?.typeFunction?.(), vistos));
}

describe('Límite de tamaño de las peticiones', () => {
  it('todo endpoint que recibe archivos en base64 acepta 25 MB (si se agrega uno, hay que sumarlo en http-security.ts)', () => {
    const METODO: Record<number, string> = { 0: 'GET', 1: 'POST', 2: 'PUT', 3: 'DELETE', 4: 'PATCH' };
    const modulos = (Reflect.getMetadata('imports', AppModule) as any[]).filter((m) => typeof m === 'function');
    const conArchivos: string[] = [];
    const sinCubrir: string[] = [];
    for (const m of modulos) {
      for (const ctrl of Reflect.getMetadata('controllers', m) || []) {
        const base = Reflect.getMetadata('path', ctrl);
        for (const nombre of Object.getOwnPropertyNames(ctrl.prototype)) {
          const h = ctrl.prototype[nombre];
          if (nombre === 'constructor' || typeof h !== 'function') continue;
          const sub = Reflect.getMetadata('path', h);
          if (sub === undefined) continue;
          const tipos: any[] = Reflect.getMetadata('design:paramtypes', ctrl.prototype, nombre) || [];
          if (!tipos.some((t) => tieneBase64(t))) continue;
          const ruta = `/api/${base}/${sub}`.replace(/:[^/]+/g, 'x').replace(/\/{2,}/g, '/').replace(/\/$/, '');
          conArchivos.push(`${METODO[Reflect.getMetadata('method', h)]} ${ruta}`);
          if (!esRutaConArchivos(ruta)) sinCubrir.push(ruta);
        }
      }
    }
    assert.ok(conArchivos.length >= 12, `se esperaban al menos 12 endpoints con archivos y hay ${conArchivos.length}`);
    assert.ok(conArchivos.includes('POST /api/ia/leer-documento'));
    assert.deepEqual(sinCubrir, []);
  });

  it('el resto de rutas queda con el límite general', () => {
    for (const ruta of ['/api/auth/login', '/api/viajes', '/api/facturas', '/api/ia/estado', '/api/ia/sugerencias/x', '/api/vehiculos']) {
      assert.equal(esRutaConArchivos(ruta), false, ruta);
    }
  });
});
