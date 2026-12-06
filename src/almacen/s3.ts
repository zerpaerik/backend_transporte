import { createHash, createHmac } from 'node:crypto';

// Cliente mínimo de almacenamiento de objetos compatible con S3 (Cloudflare R2, AWS S3, MinIO…):
// guardar, leer y borrar un objeto por su clave. Las peticiones se firman con AWS Signature V4
// usando solo node:crypto, para no sumar el SDK de AWS por tres operaciones.

export interface ConfigS3 {
  endpoint: string; // p. ej. https://<cuenta>.r2.cloudflarestorage.com
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string; // R2 usa "auto"
}

/** Lo que el sistema necesita del almacenamiento (permite probar sin red). */
export interface ClienteAlmacen {
  guardar(clave: string, datos: Uint8Array<ArrayBuffer>, mime: string): Promise<void>;
  leer(clave: string): Promise<Buffer>;
  borrar(clave: string): Promise<void>;
}

export class ErrorAlmacen extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = 'ErrorAlmacen';
  }
}

const sha256 = (datos: string | Uint8Array) => createHash('sha256').update(datos).digest('hex');
const hmac = (llave: string | Buffer, texto: string) => createHmac('sha256', llave).update(texto).digest();

/** Codifica una ruta como lo exige SigV4 (RFC 3986): cada tramo por separado, conservando las "/". */
export function codificarRuta(ruta: string): string {
  return ruta
    .split('/')
    .map((tramo) => encodeURIComponent(tramo).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    .join('/');
}

export interface PeticionFirmable {
  metodo: string;
  host: string;
  ruta: string; // ya codificada con codificarRuta
  encabezados: Record<string, string>; // se firman todos, además de host, x-amz-date y x-amz-content-sha256
  hashCuerpo: string; // SHA-256 (hex) del cuerpo; el de "" si no hay cuerpo
  fecha: Date;
}

/**
 * Encabezados de una petición firmada con AWS Signature V4 para S3 (sin query string), con su
 * Authorization. Devuelve también "host": fetch lo pone solo, así que quien llama lo descarta.
 */
export function firmarS3(p: PeticionFirmable, credenciales: Pick<ConfigS3, 'accessKeyId' | 'secretAccessKey' | 'region'>): Record<string, string> {
  const amzFecha = p.fecha.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20130524T000000Z
  const dia = amzFecha.slice(0, 8);
  const encabezados: Record<string, string> = {};
  for (const [nombre, valor] of Object.entries(p.encabezados)) encabezados[nombre.toLowerCase()] = String(valor).trim().replace(/\s+/g, ' ');
  Object.assign(encabezados, { host: p.host, 'x-amz-content-sha256': p.hashCuerpo, 'x-amz-date': amzFecha });

  const nombres = Object.keys(encabezados).sort();
  const firmados = nombres.join(';');
  const canonica = [p.metodo, p.ruta, '', nombres.map((n) => `${n}:${encabezados[n]}\n`).join(''), firmados, p.hashCuerpo].join('\n');
  const alcance = `${dia}/${credenciales.region}/s3/aws4_request`;
  const aFirmar = ['AWS4-HMAC-SHA256', amzFecha, alcance, sha256(canonica)].join('\n');

  let llave = hmac(`AWS4${credenciales.secretAccessKey}`, dia);
  for (const parte of [credenciales.region, 's3', 'aws4_request']) llave = hmac(llave, parte);
  const firma = createHmac('sha256', llave).update(aFirmar).digest('hex');

  return {
    ...encabezados,
    authorization: `AWS4-HMAC-SHA256 Credential=${credenciales.accessKeyId}/${alcance}, SignedHeaders=${firmados}, Signature=${firma}`,
  };
}

// Código de error del XML que devuelve S3 (<Code>AccessDenied</Code>), para el mensaje.
const codigoError = (xml: string) => /<Code>([^<]{1,100})<\/Code>/.exec(xml)?.[1] ?? '';

export class ClienteS3 implements ClienteAlmacen {
  private readonly base: URL;

  constructor(
    private readonly config: ConfigS3,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 60_000,
  ) {
    this.base = new URL(config.endpoint);
  }

  async guardar(clave: string, datos: Uint8Array<ArrayBuffer>, mime: string): Promise<void> {
    await this.pedir('PUT', clave, datos, mime);
  }

  async leer(clave: string): Promise<Buffer> {
    return this.pedir('GET', clave);
  }

  async borrar(clave: string): Promise<void> {
    await this.pedir('DELETE', clave);
  }

  private async pedir(metodo: 'PUT' | 'GET' | 'DELETE', clave: string, cuerpo?: Uint8Array<ArrayBuffer>, mime?: string): Promise<Buffer> {
    const ruta = `${this.base.pathname.replace(/\/+$/, '')}/${codificarRuta(this.config.bucket)}/${codificarRuta(clave)}`;
    const { host: _host, ...encabezados } = firmarS3(
      { metodo, host: this.base.host, ruta, encabezados: mime ? { 'content-type': mime } : {}, hashCuerpo: sha256(cuerpo ?? ''), fecha: new Date() },
      this.config,
    );

    // El tiempo límite cubre también la lectura del cuerpo (un archivo grande llega por partes).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.base.origin}${ruta}`, {
        method: metodo,
        headers: encabezados,
        body: cuerpo,
        signal: ctrl.signal,
      });
      const respuesta = Buffer.from(await res.arrayBuffer());
      // Borrar algo que ya no existe no es un error: el resultado es el mismo.
      if (res.ok || (metodo === 'DELETE' && res.status === 404)) return respuesta;
      const codigo = codigoError(respuesta.toString('utf8'));
      if (res.status === 404) throw new ErrorAlmacen(`El objeto "${clave}" no existe en el almacenamiento.`, 404);
      throw new ErrorAlmacen(`El almacenamiento respondió HTTP ${res.status}${codigo ? ` (${codigo})` : ''} al ${metodo} de "${clave}".`, res.status);
    } catch (e: any) {
      if (e instanceof ErrorAlmacen) throw e;
      throw new ErrorAlmacen(e?.name === 'AbortError' ? 'El almacenamiento no respondió a tiempo.' : `No se pudo contactar al almacenamiento: ${e?.message || 'error de red'}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

// Variables de entorno del almacenamiento (ver .env.example). La región es opcional: R2 usa "auto".
const VARIABLES = {
  endpoint: 'ALMACEN_ENDPOINT',
  bucket: 'ALMACEN_BUCKET',
  accessKeyId: 'ALMACEN_ACCESS_KEY_ID',
  secretAccessKey: 'ALMACEN_SECRET_ACCESS_KEY',
} as const;

/**
 * Configuración del almacenamiento a partir del entorno. Sin ninguna variable queda apagado (los
 * archivos siguen en la base); con algunas pero no todas también, y se informa qué falta.
 */
export function configAlmacen(env: NodeJS.ProcessEnv = process.env): { config: ConfigS3 | null; problema: string } {
  const valores = Object.fromEntries(Object.entries(VARIABLES).map(([campo, variable]) => [campo, (env[variable] || '').trim()])) as Record<keyof typeof VARIABLES, string>;
  const faltan = Object.entries(VARIABLES).filter(([campo]) => !valores[campo as keyof typeof VARIABLES]).map(([, variable]) => variable);
  if (faltan.length === Object.keys(VARIABLES).length) return { config: null, problema: '' };
  if (faltan.length) return { config: null, problema: `Faltan ${faltan.join(', ')}.` };
  let url: URL;
  try { url = new URL(valores.endpoint); } catch { return { config: null, problema: 'ALMACEN_ENDPOINT no es una URL válida.' }; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    return { config: null, problema: 'ALMACEN_ENDPOINT debe usar https://.' };
  }
  return { config: { ...valores, endpoint: valores.endpoint.replace(/\/+$/, ''), region: (env.ALMACEN_REGION || '').trim() || 'auto' }, problema: '' };
}
