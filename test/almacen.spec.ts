import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { capturarLogs, proveedor } from './utils';
import { ClienteS3, codificarRuta, configAlmacen, ErrorAlmacen, firmarS3, type ClienteAlmacen } from '../src/almacen/s3';
import { AlmacenService } from '../src/almacen/almacen.module';
import { ArchivosModule } from '../src/archivos/archivos.module';
import { ConductoresModule } from '../src/conductores/conductores.module';

const logs = capturarLogs();
const sha256 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

// Credenciales de ejemplo de la documentación de AWS (no son reales).
const AWS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' };
const firmaDe = (encabezados: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(encabezados.authorization)?.[1];

describe('Firma AWS Signature V4 (ejemplos oficiales de S3)', () => {
  it('GET de un objeto con Range', () => {
    const e = firmarS3({
      metodo: 'GET', host: 'examplebucket.s3.amazonaws.com', ruta: '/test.txt', encabezados: { Range: 'bytes=0-9' },
      hashCuerpo: sha256(''), fecha: new Date('2013-05-24T00:00:00Z'),
    }, AWS);
    assert.equal(e.authorization,
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, '
      + 'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    assert.equal(e['x-amz-date'], '20130524T000000Z');
  });

  it('PUT de un objeto cuyo nombre lleva un carácter que se codifica ($)', () => {
    const cuerpo = 'Welcome to Amazon S3.';
    assert.equal(sha256(cuerpo), '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
    const e = firmarS3({
      metodo: 'PUT', host: 'examplebucket.s3.amazonaws.com', ruta: codificarRuta('/test$file.text'),
      encabezados: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      hashCuerpo: sha256(cuerpo), fecha: new Date('2013-05-24T00:00:00Z'),
    }, AWS);
    assert.equal(firmaDe(e), '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('codifica cada tramo de la ruta según RFC 3986 y conserva las "/"', () => {
    assert.equal(codificarRuta('sede 1/citas/a(1)!.pdf'), 'sede%201/citas/a%281%29%21.pdf');
    assert.equal(codificarRuta('ñandú/x*y'), '%C3%B1and%C3%BA/x%2Ay');
  });
});

describe('Configuración del almacenamiento (ALMACEN_*)', () => {
  const completa = {
    ALMACEN_ENDPOINT: 'https://cuenta.r2.cloudflarestorage.com/', ALMACEN_BUCKET: 'transporte',
    ALMACEN_ACCESS_KEY_ID: 'id', ALMACEN_SECRET_ACCESS_KEY: 'secreto',
  };

  it('sin variables queda apagado y no hay nada que avisar', () => {
    assert.deepEqual(configAlmacen({}), { config: null, problema: '' });
  });
  it('con todas, se enciende; la región es "auto" (R2) salvo que se indique', () => {
    assert.deepEqual(configAlmacen(completa).config, {
      endpoint: 'https://cuenta.r2.cloudflarestorage.com', bucket: 'transporte', accessKeyId: 'id', secretAccessKey: 'secreto', region: 'auto',
    });
    assert.equal(configAlmacen({ ...completa, ALMACEN_REGION: 'us-east-1' }).config?.region, 'us-east-1');
  });
  it('a medias queda apagado y dice qué falta', () => {
    const r = configAlmacen({ ALMACEN_ENDPOINT: completa.ALMACEN_ENDPOINT, ALMACEN_BUCKET: 'transporte' });
    assert.equal(r.config, null);
    assert.equal(r.problema, 'Faltan ALMACEN_ACCESS_KEY_ID, ALMACEN_SECRET_ACCESS_KEY.');
  });
  it('exige https (http solo en la propia máquina, para probar)', () => {
    assert.match(configAlmacen({ ...completa, ALMACEN_ENDPOINT: 'http://r2.ejemplo.com' }).problema, /https/);
    assert.match(configAlmacen({ ...completa, ALMACEN_ENDPOINT: 'no es url' }).problema, /URL válida/);
    assert.ok(configAlmacen({ ...completa, ALMACEN_ENDPOINT: 'http://localhost:9000' }).config);
  });
});

describe('Cliente S3', () => {
  const CONFIG = { endpoint: 'https://cuenta.r2.cloudflarestorage.com', bucket: 'transporte', accessKeyId: 'id', secretAccessKey: 'secreto', region: 'auto' };
  function fetchFalso(respuestas: Response[]) {
    const llamadas: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      llamadas.push({ url, init });
      return respuestas.shift()!;
    }) as unknown as typeof fetch;
    return { f, llamadas };
  }

  it('sube con PUT a <endpoint>/<bucket>/<clave>, firmado y con el hash del contenido', async () => {
    const { f, llamadas } = fetchFalso([new Response(null, { status: 200 })]);
    const datos = Buffer.from('%PDF-1.7 cita');
    await new ClienteS3(CONFIG, f).guardar('sede1/citas/abc', datos, 'application/pdf');
    const { url, init } = llamadas[0];
    const h = init.headers as Record<string, string>;
    assert.equal(url, 'https://cuenta.r2.cloudflarestorage.com/transporte/sede1/citas/abc');
    assert.equal(init.method, 'PUT');
    assert.equal(h['x-amz-content-sha256'], sha256(datos));
    assert.equal(h['content-type'], 'application/pdf');
    assert.equal(h.host, undefined, 'el Host lo pone fetch');
    assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    assert.deepEqual(Buffer.from(init.body as Uint8Array), datos);
  });

  it('lee el contenido con GET', async () => {
    const { f, llamadas } = fetchFalso([new Response(Buffer.from('hola'), { status: 200 })]);
    assert.equal((await new ClienteS3(CONFIG, f).leer('k')).toString(), 'hola');
    assert.equal(llamadas[0].init.method, 'GET');
    assert.equal((llamadas[0].init.headers as any)['x-amz-content-sha256'], sha256(''));
  });

  it('un objeto que no existe es 404 al leer, pero borrarlo no es un error', async () => {
    const { f } = fetchFalso([new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }), new Response(null, { status: 404 })]);
    const cliente = new ClienteS3(CONFIG, f);
    await assert.rejects(cliente.leer('k'), (e: any) => e instanceof ErrorAlmacen && e.status === 404);
    await cliente.borrar('k');
  });

  it('informa el código de error de S3 y los fallos de red', async () => {
    const { f } = fetchFalso([new Response('<Error><Code>AccessDenied</Code><Message>x</Message></Error>', { status: 403 })]);
    await assert.rejects(new ClienteS3(CONFIG, f).guardar('k', Buffer.from('x'), 'text/plain'), /HTTP 403 \(AccessDenied\)/);
    const caido = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await assert.rejects(new ClienteS3(CONFIG, caido).leer('k'), /No se pudo contactar al almacenamiento: fetch failed/);
  });

  it('corta si el almacenamiento no responde a tiempo', async () => {
    const lento = ((_u: string, init: RequestInit) => new Promise((_ok, falla) => {
      init.signal!.addEventListener('abort', () => falla(Object.assign(new Error('abortado'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    await assert.rejects(new ClienteS3(CONFIG, lento, 20).leer('k'), /no respondió a tiempo/);
  });
});

// Almacenamiento en memoria: guarda lo que se sube y puede fallar a pedido.
function almacenEnMemoria() {
  const objetos = new Map<string, { datos: Buffer; mime: string }>();
  const fallar = { guardar: 0, leer: false, borrar: false }; // guardar: falla a partir de la n-ésima subida
  let subidas = 0;
  const cliente: ClienteAlmacen = {
    async guardar(clave, datos, mime) {
      subidas++;
      if (fallar.guardar && subidas >= fallar.guardar) throw new ErrorAlmacen('HTTP 500', 500);
      objetos.set(clave, { datos: Buffer.from(datos), mime });
    },
    async leer(clave) {
      if (fallar.leer) throw new ErrorAlmacen('HTTP 503', 503);
      const o = objetos.get(clave);
      if (!o) throw new ErrorAlmacen('no existe', 404);
      return o.datos;
    },
    async borrar(clave) {
      if (fallar.borrar) throw new ErrorAlmacen('HTTP 500', 500);
      objetos.delete(clave);
    },
  };
  return { cliente, objetos, fallar, servicio: new AlmacenService(cliente) };
}

describe('AlmacenService', () => {
  beforeEach(() => logs.lineas.splice(0));

  it('apagado: los bytes van a la base y se leen de la base, como siempre', async () => {
    const almacen = new AlmacenService(null);
    assert.equal(almacen.activo, false);
    const g = await almacen.conArchivos('s1', (guardar) => guardar('citas', Buffer.from('pdf'), 'application/pdf'));
    assert.deepEqual(g, { datos: Buffer.from('pdf'), clave: null });
    assert.equal((await almacen.leer(null, Buffer.from('pdf')))?.toString(), 'pdf');
    assert.equal(await almacen.leer(null, null), null);
  });

  it('encendido: sube con una clave por sede y tipo, y la base no guarda los bytes', async () => {
    const { servicio, objetos } = almacenEnMemoria();
    const g = await servicio.conArchivos('s1', (guardar) => guardar('citas', Buffer.from('pdf'), 'application/pdf'));
    assert.equal(g.datos, null);
    assert.match(g.clave!, /^s1\/citas\/[0-9a-f-]{36}$/);
    assert.equal(objetos.get(g.clave!)?.mime, 'application/pdf');
    assert.equal((await servicio.leer(g.clave, null))?.toString(), 'pdf');
  });

  it('durante la transición lee de la base lo que todavía no tiene clave', async () => {
    const { servicio } = almacenEnMemoria();
    assert.equal((await servicio.leer(null, Buffer.from('antiguo')))?.toString(), 'antiguo');
  });

  it('si falla la escritura en la base, borra lo que ya había subido', async () => {
    const { servicio, objetos } = almacenEnMemoria();
    await assert.rejects(servicio.conArchivos('s1', async (guardar) => {
      await guardar('a', Buffer.from('1'), 'text/plain');
      await guardar('a', Buffer.from('2'), 'text/plain');
      throw new Error('falló la base');
    }), /falló la base/);
    assert.equal(objetos.size, 0);
  });

  it('si falla una subida responde 503, deshace las anteriores y deja alerta', async () => {
    const { servicio, objetos, fallar } = almacenEnMemoria();
    fallar.guardar = 2;
    await assert.rejects(servicio.conArchivos('s1', async (guardar) => {
      await guardar('a', Buffer.from('1'), 'text/plain');
      await guardar('a', Buffer.from('2'), 'text/plain');
    }), ServiceUnavailableException);
    assert.equal(objetos.size, 0);
    assert.match(logs.alertas()[0], /^\[ALERTA\] ALMACEN · No se pudo subir un archivo/);
  });

  it('un archivo que falta en el almacenamiento es 404; uno que no se puede leer, 503', async () => {
    const { servicio, fallar } = almacenEnMemoria();
    await assert.rejects(servicio.leer('s1/citas/no-existe', null), NotFoundException);
    fallar.leer = true;
    await assert.rejects(servicio.leer('s1/citas/x', null), ServiceUnavailableException);
    assert.equal(logs.alertas().length, 2);
  });

  it('con clave pero sin configuración (variables quitadas) avisa en vez de devolver vacío', async () => {
    await assert.rejects(new AlmacenService(null).leer('s1/citas/x', Buffer.alloc(0)), ServiceUnavailableException);
    assert.match(logs.alertas()[0], /no tiene su configuración/);
  });

  it('borrar nunca falla: ignora las claves vacías y deja alerta si el almacenamiento no responde', async () => {
    const { servicio, objetos, fallar } = almacenEnMemoria();
    const g = await servicio.conArchivos('s1', (guardar) => guardar('a', Buffer.from('1'), 'text/plain'));
    await servicio.borrar([null, undefined, g.clave]);
    assert.equal(objetos.size, 0);
    fallar.borrar = true;
    await servicio.borrar(['s1/a/x']);
    assert.match(logs.alertas()[0], /No se pudo borrar/);
  });
});

// Base en memoria con lo que usa el servicio de la carpeta de archivos.
function baseArchivos() {
  const carpetas = [
    { id: 'raiz', sedeId: 's1', nombre: 'CONTABILIDAD', parentId: null as string | null },
    { id: 'hija', sedeId: 's1', nombre: 'COMPRAS', parentId: 'raiz' },
    { id: 'nieta', sedeId: 's1', nombre: '01 Enero', parentId: 'hija' },
    { id: 'otra', sedeId: 's1', nombre: 'BANCOS', parentId: null },
  ];
  const archivos: any[] = [];
  let n = 0;
  const coincide = (fila: any, where: any) => Object.entries(where).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object' && 'in' in v) return v.in.includes(fila[k]);
    if (v && typeof v === 'object' && 'not' in v) return fila[k] !== v.not;
    return fila[k] === v;
  });
  const elegir = (fila: any, select?: any) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, fila[k]])) : fila);
  const prisma = {
    carpeta: {
      findFirst: async ({ where }: any) => carpetas.find((c) => coincide(c, where)) ?? null,
      findMany: async ({ where, select }: any) => carpetas.filter((c) => coincide(c, where)).map((c) => elegir(c, select)),
      delete: async ({ where }: any) => {
        // Cascada como en PostgreSQL: subcarpetas y sus archivos.
        const quitar = new Set([where.id]);
        for (let cambio = true; cambio;) {
          cambio = false;
          for (const c of carpetas) if (c.parentId && quitar.has(c.parentId) && !quitar.has(c.id)) { quitar.add(c.id); cambio = true; }
        }
        for (let i = carpetas.length - 1; i >= 0; i--) if (quitar.has(carpetas[i].id)) carpetas.splice(i, 1);
        for (let i = archivos.length - 1; i >= 0; i--) if (quitar.has(archivos[i].carpetaId)) archivos.splice(i, 1);
      },
    },
    archivo: {
      findMany: async ({ where, select }: any) => archivos.filter((a) => coincide(a, where)).map((a) => elegir(a, select)),
      findFirst: async ({ where, select }: any) => { const a = archivos.find((x) => coincide(x, where)); return a ? elegir(a, select) : null; },
      create: async ({ data, select }: any) => { const a = { id: `a${++n}`, createdAt: new Date(), dataClave: null, ...data }; archivos.push(a); return elegir(a, select); },
      delete: async ({ where }: any) => { archivos.splice(archivos.findIndex((a) => a.id === where.id), 1); },
    },
  };
  return { prisma, carpetas, archivos };
}

describe('Carpeta de archivos con el almacenamiento encendido', () => {
  const Archivos = proveedor(ArchivosModule, 'ArchivosService');
  const subir = (svc: any, carpetaId: string, nombre: string, texto: string) =>
    svc.subir('s1', { carpetaId, nombre, mime: 'text/plain', base64: Buffer.from(texto).toString('base64') });

  it('sube al almacenamiento, deja vacía la columna de la base y descarga igual que antes', async () => {
    const { prisma, archivos } = baseArchivos();
    const { servicio, objetos } = almacenEnMemoria();
    const svc = new Archivos(prisma, servicio);
    const a = await subir(svc, 'raiz', 'factura.txt', 'contenido');
    assert.deepEqual(Object.keys(a).sort(), ['carpetaId', 'createdAt', 'id', 'mime', 'nombre', 'size'], 'la respuesta no cambia');
    assert.equal(a.size, 9);
    assert.equal(archivos[0].data.length, 0);
    assert.ok(objetos.has(archivos[0].dataClave));
    assert.deepEqual(await svc.descargar('s1', a.id), { nombre: 'factura.txt', mime: 'text/plain', base64: Buffer.from('contenido').toString('base64') });
  });

  it('los archivos guardados antes en la base se siguen descargando', async () => {
    const { prisma, archivos } = baseArchivos();
    archivos.push({ id: 'viejo', sedeId: 's1', carpetaId: 'raiz', nombre: 'viejo.txt', mime: 'text/plain', size: 5, data: Buffer.from('viejo'), dataClave: null });
    const svc = new Archivos(prisma, almacenEnMemoria().servicio);
    assert.equal((await svc.descargar('s1', 'viejo')).base64, Buffer.from('viejo').toString('base64'));
  });

  it('borrar un archivo o una carpeta (con todas sus subcarpetas) borra también sus objetos', async () => {
    const { prisma } = baseArchivos();
    const { servicio, objetos } = almacenEnMemoria();
    const svc = new Archivos(prisma, servicio);
    const suelto = await subir(svc, 'otra', 'a.txt', 'a');
    await subir(svc, 'raiz', 'b.txt', 'b');
    await subir(svc, 'nieta', 'c.txt', 'c');
    assert.equal(objetos.size, 3);
    await svc.borrarArchivo('s1', suelto.id);
    assert.equal(objetos.size, 2);
    await svc.borrarCarpeta('s1', 'raiz');
    assert.equal(objetos.size, 0);
  });

  it('con el almacenamiento apagado todo sigue en la base', async () => {
    logs.lineas.splice(0);
    const { prisma, archivos } = baseArchivos();
    const svc = new Archivos(prisma, new AlmacenService(null));
    const a = await subir(svc, 'raiz', 'x.txt', 'xyz');
    assert.equal(archivos[0].data.toString(), 'xyz');
    assert.equal(archivos[0].dataClave, null);
    assert.equal((await svc.descargar('s1', a.id)).base64, Buffer.from('xyz').toString('base64'));
    await svc.borrarCarpeta('s1', 'raiz');
    assert.deepEqual(logs.alertas().filter((l) => l.includes('ALMACEN')), []);
  });
});

describe('Foto y documentos del conductor con el almacenamiento encendido', () => {
  const Conductores = proveedor(ConductoresModule, 'ConductoresService');
  function baseConductores() {
    const fila: any = { id: 'c1', sedeId: 's1', nombre: 'Ana', foto: Buffer.from('foto-vieja'), fotoMime: 'image/jpeg', fotoClave: null, documentos: [] };
    const prisma = {
      conductor: {
        findFirst: async ({ where, select }: any) => (where.id === fila.id && where.sedeId === fila.sedeId
          ? (select ? Object.fromEntries(Object.keys(select).map((k) => [k, k === 'documentos' ? fila.documentos.map((d: any) => ({ archivoClave: d.archivoClave })) : fila[k]])) : { ...fila })
          : null),
        update: async ({ data }: any) => Object.assign(fila, data),
        delete: async () => ({ ...fila }),
        create: async () => { throw new Error('la base rechazó el conductor'); },
      },
    };
    return { prisma, fila };
  }

  it('reemplazar la foto sube la nueva, vacía la columna y borra la anterior del almacenamiento', async () => {
    const { prisma, fila } = baseConductores();
    const { servicio, objetos } = almacenEnMemoria();
    const svc = new Conductores(prisma, servicio);
    // Primera foto en el almacenamiento: la anterior estaba en la base.
    await svc.setFoto('s1', 'c1', { fotoBase64: Buffer.from('foto-1').toString('base64'), fotoMime: 'image/png' });
    const primera = fila.fotoClave;
    assert.equal(fila.foto, null);
    assert.match(primera, /^s1\/conductores\/fotos\//);
    assert.deepEqual(await svc.foto('s1', 'c1'), { mime: 'image/png', base64: Buffer.from('foto-1').toString('base64') });
    // Segunda foto: la primera ya no se usa.
    await svc.setFoto('s1', 'c1', { fotoBase64: Buffer.from('foto-2').toString('base64') });
    assert.deepEqual([...objetos.keys()], [fila.fotoClave]);
    assert.notEqual(fila.fotoClave, primera);
    // Quitarla la borra del almacenamiento.
    await svc.removeFoto('s1', 'c1');
    assert.equal(objetos.size, 0);
    assert.deepEqual([fila.foto, fila.fotoClave, fila.fotoMime], [null, null, null]);
  });

  it('al eliminar el conductor se borran su foto y los archivos de sus documentos', async () => {
    const { prisma, fila } = baseConductores();
    const { servicio, objetos } = almacenEnMemoria();
    objetos.set('s1/conductores/fotos/f', { datos: Buffer.from('f'), mime: 'image/jpeg' });
    objetos.set('s1/conductores/documentos/d', { datos: Buffer.from('d'), mime: 'application/pdf' });
    Object.assign(fila, { fotoClave: 's1/conductores/fotos/f', documentos: [{ archivoClave: 's1/conductores/documentos/d' }, { archivoClave: null }] });
    const borrado = await new Conductores(prisma, servicio).remove('s1', 'c1');
    assert.equal(objetos.size, 0);
    assert.equal('fotoClave' in borrado, false, 'la clave no viaja en la respuesta');
  });

  it('si la base rechaza el conductor nuevo, no quedan sus documentos en el almacenamiento', async () => {
    const { prisma } = baseConductores();
    const { servicio, objetos } = almacenEnMemoria();
    const doc = (n: string) => ({ tipo: 'Licencia', vencimiento: '2027-01-01', archivoBase64: Buffer.from(n).toString('base64') });
    await assert.rejects(new Conductores(prisma, servicio).create('s1', { nombre: 'B', licencia: 'Q1', documentos: [doc('1'), doc('2')] }), /rechazó/);
    assert.equal(objetos.size, 0);
  });
});
