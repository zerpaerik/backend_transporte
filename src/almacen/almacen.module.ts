import { Global, Inject, Injectable, Logger, Module, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { alerta } from '../common/alertas';
import { ClienteS3, configAlmacen, ErrorAlmacen, type ClienteAlmacen } from './s3';

// Archivos (fotos, documentos, citas, comprobantes y la carpeta de archivos) en un almacenamiento
// de objetos compatible con S3, como Cloudflare R2. Queda apagado mientras no se configuren las
// variables ALMACEN_*: entonces los bytes se guardan en la base, como siempre.
// Encendido, cada archivo nuevo se sube con una clave propia y la base guarda solo esa clave. Los
// archivos anteriores se siguen leyendo de la base hasta moverlos con `npm run mover-archivos`, así
// que encenderlo no exige migrar nada antes.

export const CLIENTE_ALMACEN = 'CLIENTE_ALMACEN';

export interface Guardado {
  /** Bytes para la columna de la base: null cuando el archivo quedó en el almacenamiento. */
  datos: Uint8Array<ArrayBuffer> | null;
  /** Clave del objeto en el almacenamiento, o null si el archivo va en la base. */
  clave: string | null;
}
export type Guardar = (tipo: string, datos: Uint8Array<ArrayBuffer>, mime: string) => Promise<Guardado>;

@Injectable()
export class AlmacenService {
  constructor(@Inject(CLIENTE_ALMACEN) private readonly cliente: ClienteAlmacen | null) {}

  get activo(): boolean {
    return !!this.cliente;
  }

  /**
   * Sube los archivos de una operación y hace el cambio en la base como una sola unidad: si algo
   * falla (otra subida o la escritura en la base), borra lo que ya se había subido para no dejar
   * objetos sueltos. `guardar` decide dónde va cada archivo; `tipo` agrupa las claves (p. ej. "citas").
   */
  async conArchivos<T>(sedeId: string, trabajo: (guardar: Guardar) => Promise<T>): Promise<T> {
    const subidos: string[] = [];
    const guardar: Guardar = async (tipo, datos, mime) => {
      if (!this.cliente) return { datos, clave: null };
      const clave = `${sedeId || 'sin-sede'}/${tipo}/${randomUUID()}`;
      try {
        await this.cliente.guardar(clave, datos, mime);
      } catch (e) {
        alerta('ALMACEN', 'No se pudo subir un archivo', { clave, detalle: (e as Error).message });
        throw new ServiceUnavailableException('No se pudo guardar el archivo. Inténtalo de nuevo en unos minutos.');
      }
      subidos.push(clave);
      return { datos: null, clave };
    };
    try {
      return await trabajo(guardar);
    } catch (e) {
      await this.borrar(subidos);
      throw e;
    }
  }

  /** Contenido de un archivo: del almacenamiento si tiene clave; si no, de la base (anteriores, o almacenamiento apagado). */
  async leer(clave: string | null | undefined, datos: Uint8Array | null | undefined): Promise<Buffer | null> {
    if (!clave) return datos ? Buffer.from(datos) : null;
    if (!this.cliente) {
      alerta('ALMACEN', 'Hay archivos en el almacenamiento pero el servidor no tiene su configuración (ALMACEN_*)', { clave });
      throw new ServiceUnavailableException('No se pudo abrir el archivo: el almacenamiento de archivos no está disponible.');
    }
    try {
      return await this.cliente.leer(clave);
    } catch (e) {
      const falta = e instanceof ErrorAlmacen && e.status === 404;
      alerta('ALMACEN', falta ? 'Falta un archivo en el almacenamiento' : 'No se pudo leer un archivo', { clave, detalle: (e as Error).message });
      if (falta) throw new NotFoundException('El archivo ya no está disponible.');
      throw new ServiceUnavailableException('No se pudo abrir el archivo. Inténtalo de nuevo en unos minutos.');
    }
  }

  /**
   * Borra objetos que ya no usa nadie (después de borrar o reemplazar su registro en la base).
   * Nunca falla: si el almacenamiento no responde queda una alerta, y un objeto suelto no afecta al sistema.
   */
  async borrar(claves: (string | null | undefined)[]): Promise<void> {
    const pendientes = claves.filter((c): c is string => !!c);
    if (!pendientes.length) return;
    if (!this.cliente) {
      alerta('ALMACEN', `Quedaron ${pendientes.length} archivo(s) sin borrar del almacenamiento: no está configurado`, { claves: pendientes.join(', ') });
      return;
    }
    for (const clave of pendientes) {
      try {
        await this.cliente.borrar(clave);
      } catch (e) {
        alerta('ALMACEN', 'No se pudo borrar un archivo del almacenamiento', { clave, detalle: (e as Error).message });
      }
    }
  }
}

/** Cliente según el entorno, o null (almacenamiento apagado). Una configuración a medias se avisa al arrancar. */
export function crearClienteAlmacen(env: NodeJS.ProcessEnv = process.env): ClienteAlmacen | null {
  const { config, problema } = configAlmacen(env);
  if (problema) alerta('ALMACEN', `Almacenamiento de archivos apagado: ${problema} Los archivos se guardan en la base.`);
  if (!config) return null;
  new Logger('Almacen').log(`Archivos nuevos en el almacenamiento: ${new URL(config.endpoint).host}/${config.bucket}`);
  return new ClienteS3(config);
}

@Global()
@Module({
  providers: [AlmacenService, { provide: CLIENTE_ALMACEN, useFactory: () => crearClienteAlmacen() }],
  exports: [AlmacenService],
})
export class AlmacenModule {}
