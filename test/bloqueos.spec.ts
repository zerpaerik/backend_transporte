import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { tablaBloqueos } from './utils';

const ocupado = () => new ConflictException('ocupado');

describe('Bloqueos en la base de datos (doble envío entre instancias)', () => {
  it('una clave tomada no se puede volver a tomar hasta soltarla', async () => {
    const { servicio } = tablaBloqueos();
    assert.equal(await servicio.tomar('emision:f1', 'A', 60_000), true);
    assert.equal(await servicio.tomar('emision:f1', 'B', 60_000), false);
    assert.equal(await servicio.tomar('emision:f2', 'B', 60_000), true, 'otra clave sí');
    await servicio.soltar('emision:f1', 'A');
    assert.equal(await servicio.tomar('emision:f1', 'B', 60_000), true);
  });

  it('un bloqueo vencido (el proceso se cayó) se puede tomar', async () => {
    const { servicio } = tablaBloqueos();
    const t0 = new Date('2026-12-05T10:00:00Z');
    await servicio.tomar('gre:v1', 'A', 60_000, t0);
    assert.equal(await servicio.tomar('gre:v1', 'B', 60_000, new Date(t0.getTime() + 59_000)), false);
    assert.equal(await servicio.tomar('gre:v1', 'B', 60_000, new Date(t0.getTime() + 61_000)), true);
  });

  it('solo el dueño suelta el bloqueo', async () => {
    const { servicio, filas } = tablaBloqueos();
    await servicio.tomar('emision:f1', 'A', 60_000);
    await servicio.soltar('emision:f1', 'otro-token');
    assert.equal(filas.has('emision:f1'), true);
  });

  it('conBloqueo: ejecuta, suelta al terminar y rechaza al segundo mientras corre', async () => {
    const { servicio, filas } = tablaBloqueos();
    let liberar!: () => void;
    const primero = servicio.conBloqueo('emision:f1', 60_000, () => new Promise<string>((ok) => { liberar = () => ok('listo'); }), ocupado);
    await new Promise((r) => setImmediate(r));
    await assert.rejects(servicio.conBloqueo('emision:f1', 60_000, async () => 'no', ocupado), (e: any) => e.getStatus() === 409);
    liberar();
    assert.equal(await primero, 'listo');
    assert.equal(filas.size, 0, 'se soltó al terminar');
  });

  it('conBloqueo: si la operación falla, el error sale igual y el bloqueo se suelta', async () => {
    const { servicio, filas } = tablaBloqueos();
    await assert.rejects(servicio.conBloqueo('emision:f1', 60_000, async () => { throw new Error('MiFact caído'); }, ocupado), /MiFact caído/);
    assert.equal(filas.size, 0);
  });

  it('un error de la base que no es "clave repetida" no se oculta', async () => {
    const { servicio, bloqueo } = tablaBloqueos();
    bloqueo.create = async () => { throw new Error('conexión perdida'); };
    await assert.rejects(servicio.tomar('x', 'A', 1000), /conexión perdida/);
  });
});
