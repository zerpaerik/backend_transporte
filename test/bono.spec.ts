import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capturarLogs, proveedor } from './utils';
import { ComisionesService } from '../src/comisiones/comisiones.module';
import { ViajesService } from '../src/viajes/viajes.module';
import { PlanillasModule } from '../src/planillas/planillas.module';

capturarLogs();

// Tarifario de bonos por destino (S/ por viaje según el tipo de carga).
const TARIFARIO = [
  { destino: 'CERCADO DE LIMA', gral: 120, imo: 150, reefer: 140 },
  { destino: 'ATE', gral: 100, imo: 130, reefer: 115 },
];
const comisiones = () => new ComisionesService({ comision: { findMany: async () => TARIFARIO } } as any);

describe('Bono del conductor según el tarifario', () => {
  it('usa la tarifa general, IMO o reefer según el tipo de carga', async () => {
    const c = comisiones();
    assert.equal(await c.montoPara('s1', 'ATE', 'GENERAL'), 100);
    assert.equal(await c.montoPara('s1', 'ATE', 'GRAL'), 100);
    assert.equal(await c.montoPara('s1', 'ATE', 'IMO'), 130);
    assert.equal(await c.montoPara('s1', 'ATE', 'imo clase 3'), 130);
    assert.equal(await c.montoPara('s1', 'ATE', 'REEFER'), 115);
    assert.equal(await c.montoPara('s1', 'ATE', 'Reefer 40'), 115);
  });

  it('sin tipo de carga o con uno desconocido usa la tarifa general', async () => {
    const c = comisiones();
    assert.equal(await c.montoPara('s1', 'ATE', ''), 100);
    assert.equal(await c.montoPara('s1', 'ATE', 'CARGA SUELTA'), 100);
  });

  it('reconoce el destino sin importar mayúsculas, tildes ni espacios a los lados', async () => {
    const c = comisiones();
    assert.equal(await c.montoPara('s1', ' cercado de lima ', 'GENERAL'), 120);
    assert.equal(await c.montoPara('s1', 'Cércado de Lima', 'IMO'), 150);
    assert.equal(await c.montoPara('s1', 'Até', 'REEFER'), 115);
  });

  it('sin destino o con un destino fuera del tarifario el bono es 0', async () => {
    const c = comisiones();
    assert.equal(await c.montoPara('s1', '', 'GENERAL'), 0);
    assert.equal(await c.montoPara('s1', 'LIMA CERCADO', 'GENERAL'), 0);
  });
});

describe('Bono al registrar y editar el viaje', () => {
  function servicio(viaje: Record<string, unknown>) {
    const escritos: any[] = [];
    const prisma = {
      viaje: {
        findFirst: async (a: any) => (a.orderBy ? null : viaje), // con orderBy: cálculo del siguiente código
        create: async (a: any) => { escritos.push(a.data); return { id: 'nuevo', ...a.data }; },
        update: async (a: any) => { escritos.push(a.data); return { ...viaje, ...a.data }; },
      },
      cliente: { findFirst: async () => null, findMany: async () => [{ id: 'cl-acme', nombre: 'ACME S.A.C.' }] },
      conductor: { findMany: async () => [{ id: 'c-juan', nombre: 'JUAN PEREZ' }, { id: 'c-luis', nombre: 'LUIS ROJAS' }] },
    };
    return { svc: new ViajesService(prisma as any, comisiones(), {} as any), escritos };
  }
  const base = { id: 'v1', destino: '', tipoCarga: 'GENERAL', comisionPagada: false, comisionChofer: 0 };

  it('al registrar el viaje se guardan los ids del conductor y del cliente registrados', async () => {
    const { svc, escritos } = servicio(base);
    await svc.create('s1', { placaTracto: 'AAA-111', cliente: 'acme s.a.c.', operacion: 'IMPO', conductor: ' juan  perez' } as any);
    assert.equal(escritos[0].conductorId, 'c-juan');
    assert.equal(escritos[0].clienteId, 'cl-acme');
    await svc.create('s1', { placaTracto: 'AAA-111', cliente: 'POR ASIGNAR', operacion: 'IMPO', conductor: 'EXTERNO TERCERO' } as any);
    assert.equal(escritos[1].conductorId, '', 'conductor externo: sin id');
    assert.equal(escritos[1].clienteId, '');
  });

  it('al cambiar el conductor o el cliente se actualiza su id; si no cambian, no se tocan', async () => {
    const { svc, escritos } = servicio({ ...base, conductor: 'JUAN PEREZ', conductorId: 'c-juan' });
    await svc.update('s1', 'v1', { conductor: 'LUIS ROJAS' });
    assert.equal(escritos[0].conductorId, 'c-luis');
    await svc.update('s1', 'v1', { observacion: 'x' });
    assert.equal('conductorId' in escritos[1] || 'clienteId' in escritos[1], false);
  });

  it('al registrar el viaje se calcula su bono', async () => {
    const { svc, escritos } = servicio(base);
    await svc.create('s1', { placaTracto: 'AAA-111', cliente: 'CLIENTE', operacion: 'IMPO', destino: 'ATE', tipoCarga: 'REEFER' } as any);
    assert.equal(escritos[0].comisionChofer, 115);
    assert.equal(escritos[0].codigo, 'OP-0001');
  });

  it('al completar el destino de un viaje programado se calcula el bono', async () => {
    const { svc, escritos } = servicio(base);
    await svc.update('s1', 'v1', { destino: 'ATE' });
    assert.equal(escritos[0].comisionChofer, 100);
  });

  it('al cambiar el tipo de carga se recalcula con el destino guardado', async () => {
    const { svc, escritos } = servicio({ ...base, destino: 'ATE', comisionChofer: 100 });
    await svc.update('s1', 'v1', { tipoCarga: 'IMO' });
    assert.equal(escritos[0].comisionChofer, 130);
  });

  it('un bono ya pagado no se recalcula', async () => {
    const { svc, escritos } = servicio({ ...base, destino: 'ATE', comisionChofer: 100, comisionPagada: true });
    await svc.update('s1', 'v1', { destino: 'CERCADO DE LIMA' });
    assert.equal('comisionChofer' in escritos[0], false);
  });

  it('si no cambia el destino ni el tipo de carga, el bono no se toca', async () => {
    const { svc, escritos } = servicio({ ...base, destino: 'ATE', comisionChofer: 100 });
    await svc.update('s1', 'v1', { observacion: 'Llegó temprano' });
    assert.equal('comisionChofer' in escritos[0], false);
  });
});

describe('Bono al traer los viajes a la planilla', () => {
  const Planillas = proveedor(PlanillasModule, 'PlanillasService');
  function servicio() {
    const escritos: any[] = [];
    const prisma = { viaje: { update: async (a: any) => { escritos.push(a); return a; } } };
    return { svc: new Planillas(prisma, comisiones()), escritos };
  }

  it('un viaje con bono 0 se completa con el tarifario y se guarda en el viaje', async () => {
    const { svc, escritos } = servicio();
    const monto = await svc['bonoDe']('s1', { id: 'v1', destino: 'ATE', tipoCarga: 'GENERAL', comisionChofer: 0 });
    assert.equal(monto, 100);
    assert.deepEqual(escritos, [{ where: { id: 'v1' }, data: { comisionChofer: 100 } }]);
  });

  it('un viaje que ya tiene bono lo conserva', async () => {
    const { svc, escritos } = servicio();
    assert.equal(await svc['bonoDe']('s1', { id: 'v1', destino: 'ATE', tipoCarga: 'IMO', comisionChofer: 80 }), 80);
    assert.equal(escritos.length, 0);
  });

  it('sin tarifa para el destino el bono queda en 0 y no se escribe nada', async () => {
    const { svc, escritos } = servicio();
    assert.equal(await svc['bonoDe']('s1', { id: 'v1', destino: 'SIN TARIFA', tipoCarga: 'GENERAL', comisionChofer: 0 }), 0);
    assert.equal(escritos.length, 0);
  });
});
