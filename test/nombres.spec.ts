import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { claveNombre, idUnicoPorNombre } from '../src/common/nombres';

describe('Enlace por nombre a conductores y clientes', () => {
  const conductores = [
    { id: 'juan', nombre: 'JUAN PEREZ' },
    { id: 'luis-a', nombre: 'LUIS ROJAS' },
    { id: 'luis-b', nombre: 'Luis Rojas' },
  ];

  it('compara sin mayúsculas ni espacios de más', () => {
    assert.equal(claveNombre('  juan   perez '), 'JUAN PEREZ');
    assert.equal(idUnicoPorNombre(conductores, '  juan   perez '), 'juan');
  });

  it('nombre repetido en la sede: no adivina (queda vacío)', () => {
    assert.equal(idUnicoPorNombre(conductores, 'LUIS ROJAS'), '');
  });

  it('externo, vacío o desconocido: vacío', () => {
    assert.equal(idUnicoPorNombre(conductores, 'EXTERNO TERCERO'), '');
    assert.equal(idUnicoPorNombre(conductores, ''), '');
    assert.equal(idUnicoPorNombre(conductores, undefined), '');
  });
});
